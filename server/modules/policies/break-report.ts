import { TRPCError } from "@trpc/server";
import {
  and,
  desc,
  eq,
  gte,
  inArray,
  lte,
  ne,
  sql,
  or,
  isNull,
} from "drizzle-orm";
import {
  branches,
  departments,
  locations,
  shiftAssignments as a,
  users,
  workers,
  workPolicyEvaluations as ev,
  workPolicyReviews as review,
  supervisorAssignments as links,
  workerScheduleSettings as settings,
} from "../../../drizzle/schema";
import {
  requirePolicyRead,
  canManagePolicies,
  type PolicyActor,
} from "./policy-access";
import { requirePolicyDb } from "./policy-storage";
import type { PolicyDayResult, PolicySimulationInput } from "./policy-engine";
import { hasPermission } from "../../shared/rbac";
import { getScopedWorkerIdsInRange } from "../../shared/worker-scope";

type Shift = Pick<
  typeof a.$inferSelect,
  "id" | "breakMinutes" | "startTime" | "endTime" | "supervisorId"
>;
type Review = Pick<
  typeof review.$inferSelect,
  "id" | "periodId" | "status" | "kind" | "minutes" | "resolution"
>;
type Status =
  | "waiting"
  | "missing"
  | "worked"
  | "unplanned"
  | "second"
  | "excess"
  | "matched"
  | "excluded"
  | "none";

export function breakEvidence(
  shift: Shift,
  input: Partial<PolicySimulationInput> | null,
  result: Partial<PolicyDayResult> | null,
  reviews: Review[],
) {
  const original = input?.periods?.find((p) => p.id === shift.id);
  const matched =
    original &&
    original.startTime.slice(0, 5) === shift.startTime.slice(0, 5) &&
    original.endTime.slice(0, 5) === shift.endTime.slice(0, 5) &&
    original.breakMinutes === shift.breakMinutes &&
    original.supervisorId === shift.supervisorId;
  const p = matched
    ? result?.periods?.find((p) => p.id === shift.id)
    : undefined;
  const issues = p
    ? (result?.issues?.filter((i) => i.periodId === p.id) ?? [])
    : [];
  const observed = p?.observedBreakMinutes ?? 0;
  const movements = p
    ? (input?.punches ?? [])
        .filter(
          (row) =>
            row.eventType.startsWith("break_") &&
            (p.eventIds?.includes(row.id) ||
              (p.source === "attendance" &&
                p.checkInUtc &&
                p.checkOutUtc &&
                Date.parse(row.eventTimeUtc) >= Date.parse(p.checkInUtc) &&
                Date.parse(row.eventTimeUtc) <= Date.parse(p.checkOutUtc))),
        )
        .map((row) => ({ type: row.eventType, at: row.eventTimeUtc }))
        .sort((x, y) => Date.parse(x.at) - Date.parse(y.at))
    : [];
  const available =
    !!p &&
    input?.biometricAvailable !== false &&
    input?.biometricComplete !== false;
  const verified =
    available &&
    p.actualMinutes != null &&
    !issues.some((i) => i.kind === "break_issue" || i.kind === "missing_punch");
  const cases = reviews.filter(
    (r) => available && issues.some((i) => i.kind === r.kind),
  );
  const status: Status = !p
    ? "waiting"
    : p.excluded || p.isTakeoverBackup
      ? "excluded"
      : !available
        ? "waiting"
        : issues.some(
              (i) => i.kind === "break_issue" || i.kind === "missing_punch",
            )
          ? "missing"
          : !verified
            ? "waiting"
            : p.breakWorkCandidateMinutes
              ? "worked"
              : issues.some((i) => i.kind === "break_unplanned")
                ? "unplanned"
                : issues.some((i) => i.kind === "break_second")
                  ? "second"
                  : p.countedBreakExcessMinutes
                    ? "excess"
                    : !p.expectedBreakMinutes
                      ? "none"
                      : observed
                        ? "matched"
                        : "missing";
  return {
    status,
    scheduled: p?.expectedBreakMinutes ?? shift.breakMinutes,
    observed: verified ? observed : null,
    paid: verified
      ? (p.paidBreakMinutes ?? 0) +
        cases.reduce(
          (n, r) =>
            n +
            (r.resolution === "excused" && r.status === "resolved"
              ? Number(r.minutes)
              : 0),
          0,
        )
      : null,
    excess: verified ? p.countedBreakExcessMinutes : 0,
    worked: verified ? (p.breakWorkCandidateMinutes ?? 0) : 0,
    movements,
    cases,
  };
}

type Snapshot = Pick<typeof ev.$inferSelect, "inputSnapshot" | "resultSnapshot" | "createdAt">;
const dayKey = (id: number, date: string) => id + "/" + date;

// Query only days in the authorized roster. Rank before reading JSON so a split
// shift or a day with many recalculations only transfers one snapshot.
async function latestSnapshots(
  db: Awaited<ReturnType<typeof requirePolicyDb>>,
  rows: { workerId: number; workDate: Date }[],
) {
  const days = new Map<string, { workerId: number; date: string }>();
  for (const { workerId, workDate } of rows) {
    const date = workDate.toISOString().slice(0, 10);
    days.set(dayKey(workerId, date), { workerId, date });
  }
  const snapshots = new Map<string, Snapshot>();
  const pairs = [...days.values()];
  for (let i = 0; i < pairs.length; i += 100) {
    const ranked = db.select({
      id: ev.id,
      position: sql<number>`row_number() over (partition by ${ev.workerId}, ${ev.workDate} order by ${ev.createdAt} desc, ${ev.id} desc)`.as("day_position"),
    }).from(ev).where(or(...pairs.slice(i, i + 100).map(({workerId, date}) =>
      and(eq(ev.workerId, workerId), eq(ev.workDate, date)),
    ))).as("ranked");
    const latest = await db.select({
      workerId: ev.workerId, workDate: ev.workDate, createdAt: ev.createdAt,
      inputSnapshot: ev.inputSnapshot, resultSnapshot: ev.resultSnapshot,
    }).from(ev).innerJoin(ranked, and(eq(ev.id, ranked.id), eq(ranked.position, 1)));
    for (const item of latest) snapshots.set(dayKey(item.workerId, item.workDate), item);
  }
  return snapshots;
}

export function logBreakFailure(stage: "shifts" | "evidence", error: unknown) {
  const cause = (error as {cause?: {code?: unknown}} | null)?.cause;
  const code = String(cause?.code ?? "");
  console.error("[break-report]", stage, /^[A-Z0-9_]{1,64}$/.test(code) ? code : "UNKNOWN");
}

// Project only the latest persisted evidence for a scheduled shift. Opening the
// page never runs the attendance engine, polls a device or creates reviews.
export async function listBreakReport(
  actor: PolicyActor,
  input: { fromDate: string; toDate: string; workerId?: number },
) {
  requirePolicyRead(actor);
  if (
    !hasPermission(actor, "attendance:read") &&
    !hasPermission(actor, "attendance:approve")
  )
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "عرض الاستراحات يتطلب صلاحية الحضور.",
    });
  const db = await requirePolicyDb();
  const ids =
    actor.role === "supervisor"
      ? undefined
      : await getScopedWorkerIdsInRange(actor, input.fromDate, input.toDate);
  const centers =
    actor.role === "admin" ? null : actor.accessScope?.costCenterIds;
  const supervisor = actor.role === "supervisor";
  const centerKeys = centers?.length
    ? (
        await db
          .select({
            id: branches.id,
            code: branches.code,
            label: branches.nameAr,
          })
          .from(branches)
          .where(inArray(branches.id, centers))
      ).flatMap((c) => [String(c.id), c.code, c.label])
    : [];
  const rows = await db
    .select({
      id: a.id,
      workerId: a.workerId,
      workDate: a.workDate,
      supervisorId: a.supervisorId,
      supervisor: users.name,
      name: workers.nameAr,
      nameEn: workers.nameEn,
      nameUr: workers.nameUr,
      employeeId: workers.employeeId,
      startTime: a.startTime,
      endTime: a.endTime,
      breakMinutes: a.breakMinutes,
      department: departments.nameAr,
      centerName: branches.nameAr,
      branch: settings.branch,
      location: locations.nameAr,
    })
    .from(a)
    .innerJoin(workers, eq(a.workerId, workers.id))
    .leftJoin(users, eq(a.supervisorId, users.id))
    .leftJoin(settings, eq(settings.workerId, a.workerId))
    .leftJoin(
      departments,
      eq(
        departments.id,
        sql`coalesce(${a.departmentId},${workers.departmentId})`,
      ),
    )
    .leftJoin(branches, eq(branches.id, a.costCenterId))
    .leftJoin(locations, eq(locations.id, a.locationId))
    .where(
      and(
        gte(a.workDate, new Date(input.fromDate + "T00:00:00Z")),
        lte(a.workDate, new Date(input.toDate + "T00:00:00Z")),
        inArray(a.status, ["planned", "confirmed", "completed"]),
        input.workerId ? eq(a.workerId, input.workerId) : undefined,
        ids ? inArray(a.workerId, ids) : undefined,
        supervisor ? eq(a.supervisorId, actor.id) : undefined,
        supervisor
          ? sql`exists(select 1 from ${links} where ${links.workerId}=${a.workerId} and ${links.supervisorId}=${actor.id} and ${links.effectiveFrom}<=${a.workDate} and (${links.effectiveTo} is null or ${links.effectiveTo}>=${a.workDate}))`
          : undefined,
        centers
          ? or(
              inArray(a.costCenterId, centers),
              and(isNull(a.costCenterId), inArray(settings.branch, centerKeys)),
            )
          : undefined,
      ),
    )
    .orderBy(desc(a.workDate), a.workerId, a.startTime, a.id)
    .limit(3001);
  const truncated = rows.length > 3000;
  if (truncated) rows.pop();
  const byPeriod = new Map<number, Review[]>();
  if (rows.length) {
    const reviews = await db
      .select({
        id: review.id,
        kind: review.kind,
        status: review.status,
        periodId: review.periodId,
        resolution: review.resolution,
        minutes: review.minutes,
      })
      .from(review)
      .where(
        and(
          gte(review.workDate, input.fromDate),
          lte(review.workDate, input.toDate),
          inArray(
            review.periodId,
            rows.map((r) => r.id),
          ),
          ne(review.status, "withdrawn"),
          inArray(review.kind, [
            "break_issue",
            "break_excess",
            "break_second",
            "break_unplanned",
          ]),
        ),
      );
    for (const row of reviews)
      if (row.periodId)
        byPeriod.set(row.periodId, [
          ...(byPeriod.get(row.periodId) ?? []),
          row,
        ]);
  }
  const snapshots = await latestSnapshots(db, rows).catch((error) => {
    logBreakFailure("evidence", error);
    return null;
  });
  return {
    canManage: canManagePolicies(actor),
    truncated,
    evidenceUnavailable: snapshots === null,
    items: rows.map(({ workDate, centerName, branch, ...row }) => {
      const date = workDate.toISOString().slice(0, 10);
      const saved = snapshots?.get(dayKey(row.workerId, date));
      return {
        ...row,
        center: centerName ?? branch,
        workDate: date,
        evaluated: saved?.createdAt ?? null,
        ...breakEvidence(
          row,
          (saved?.inputSnapshot ?? null) as Partial<PolicySimulationInput> | null,
          (saved?.resultSnapshot ?? null) as Partial<PolicyDayResult> | null,
          byPeriod.get(row.id) ?? [],
        ),
      };
    }),
  };
}
