import { TRPCError } from "@trpc/server";
import { and, eq, gte, lte, inArray, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import {
  auditLogs,
  branches,
  centerEarlyClosures as closures,
  schedulePeriods,
  shiftAssignments as shifts,
  workers,
  workPolicyOutbox,
} from "../../../drizzle/schema";
import { operationalDate } from "../../../shared/operational-day";
import { plannedClosureMinutes } from "../../../shared/early-closure";
import { addCalendarDays, sundayOf } from "../../../shared/weekly-schedule";
import {
  isCostCenterAllowed,
  requirePermission,
  type AuthorizedUser,
} from "../../shared/rbac";
import {
  isPolicySchemaMissing,
  policyContentHash,
  requirePolicyDb,
  type PolicyClient,
} from "../policies/policy-storage";
import { visibleDuring } from "../workers/inactivity";

type Actor = Pick<
  AuthorizedUser,
  "id" | "role" | "permissions" | "accessScope"
>;
type Change = {
  date: string;
  centerId: number;
  time: string | null;
  revision: number;
};
function authorize(actor: Actor) {
  requirePermission(actor, "schedule:read");
  requirePermission(actor, "schedule:update");
  if (!["supervisor", "hr_admin", "admin"].includes(actor.role))
    throw new TRPCError({ code: "FORBIDDEN" });
}

export async function readClosures(
  db: Pick<PolicyClient, "select">,
  from: string,
  to: string,
) {
  try {
    return await db
      .select()
      .from(closures)
      .where(and(gte(closures.workDate, from), lte(closures.workDate, to)));
  } catch (error) {
    if (isPolicySchemaMissing(error)) return null;
    throw error;
  }
}

async function roster(
  db: PolicyClient,
  from: string,
  to: string,
  centerId?: number,
  lock = false,
) {
  const q = db
    .select({
      workDate: shifts.workDate,
      centerId: branches.id,
      centerName: branches.nameAr,
      workerId: shifts.workerId,
      supervisorId: shifts.supervisorId,
      startTime: shifts.startTime,
      endTime: shifts.endTime,
      periodStatus: schedulePeriods.status,
      assigned: sql<number>`exists (select 1 from supervisor_assignments sa
      where sa.workerId = ${shifts.workerId} and sa.supervisorId = ${shifts.supervisorId}
      and sa.effectiveFrom <= ${shifts.workDate} and (sa.effectiveTo is null or sa.effectiveTo >= ${shifts.workDate}))`,
    })
    .from(shifts)
    .innerJoin(branches, eq(branches.id, shifts.costCenterId))
    .innerJoin(schedulePeriods, eq(schedulePeriods.id, shifts.periodId))
    .innerJoin(workers, eq(workers.id, shifts.workerId))
    .where(
      and(
        eq(branches.isActive, true),
        centerId ? eq(branches.id, centerId) : undefined,
        inArray(shifts.status, ["planned", "confirmed", "completed"]),
        inArray(schedulePeriods.status, ["draft", "published", "locked"]),
        gte(shifts.workDate, new Date(from)),
        lte(shifts.workDate, new Date(to)),
        visibleDuring(from, to),
      ),
    );
  return lock ? q.for("update") : q;
}
type Slot = Awaited<ReturnType<typeof roster>>[number];
const owns = (actor: Actor, r: Slot) =>
  actor.role !== "supervisor" || (r.supervisorId === actor.id && !!r.assigned);
const day = (r: Slot) => r.workDate.toISOString().slice(0, 10);
function allow(actor: Actor, slots: Slot[], centerId: number) {
  if (
    !isCostCenterAllowed(actor, centerId) ||
    !slots.some((r) => owns(actor, r))
  )
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "لا توجد فترة بإشرافك في هذا المركز واليوم",
    });
}

export async function closureWeek(actor: Actor, weekStart: string) {
  authorize(actor);
  const db = await requirePolicyDb(),
    to = addCalendarDays(weekStart, 6);
  const saved = await readClosures(db, weekStart, to);
  if (!saved) return { ready: false, days: [] };
  const slots = await roster(db, weekStart, to);
  const keys = new Map<string, Slot>();
  for (const r of slots)
    if (owns(actor, r) && isCostCenterAllowed(actor, r.centerId))
      keys.set(day(r) + "/" + r.centerId, r);
  const days = [...keys.values()].map((r) => {
    const date = day(r);
    const event = saved.find(
      (c) => c.workDate === date && c.centerId === r.centerId,
    );
    return {
      date,
      centerId: r.centerId,
      centerName: r.centerName,
      time: event?.closureTime?.slice(0, 5) ?? null,
      revision: event?.revision ?? 0,
      locked:
        slots.some(
          (s) =>
            day(s) === date &&
            s.centerId === r.centerId &&
            s.periodStatus === "locked",
        ) ||
        (actor.role === "supervisor" && date < sundayOf(operationalDate())),
    };
  });
  return { ready: true, days };
}

async function assess(
  actor: Actor,
  db: PolicyClient,
  input: Change,
  lock: boolean,
) {
  const { date, centerId, time } = input;
  const slots = await roster(db, date, date, centerId, lock);
  allow(actor, slots, centerId);
  if (
    slots.some((r) => r.periodStatus === "locked") ||
    (actor.role === "supervisor" && date < sundayOf(operationalDate()))
  )
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "الجدول مقفل أو خارج فترة تعديل المشرف",
    });
  const query = db
    .select()
    .from(closures)
    .where(and(eq(closures.workDate, date), eq(closures.centerId, centerId)));
  const [prior] = await (lock ? query.for("update") : query);
  if ((prior?.revision ?? 0) !== input.revision)
    throw new TRPCError({
      code: "CONFLICT",
      message: "تغيّر الإغلاق. حدّث الجدول قبل الحفظ.",
    });
  const affected = slots.filter((r) => plannedClosureMinutes(r, time) > 0);
  const changed = slots.filter(
    (r) =>
      plannedClosureMinutes(r, time) !==
      plannedClosureMinutes(r, prior?.closureTime),
  );
  // An unscoped supervisor must not change other supervisors' shifts just by
  // selecting the same destination. Explicit center grants cover shared teams.
  if (
    actor.role === "supervisor" &&
    !actor.accessScope &&
    [...changed, ...affected].some((r) => !owns(actor, r))
  )
    throw new TRPCError({
      code: "FORBIDDEN",
      message:
        "يشمل الإغلاق فترات مشرف آخر. يلزم تفويض المركز أو الشؤون الإدارية.",
    });
  const count = new Set(affected.map((r) => r.workerId)).size;
  const workers = [...new Set(changed.map((r) => r.workerId))].sort(
    (a, b) => a - b,
  );
  const fingerprint = policyContentHash({
    input,
    workers,
    slots: changed
      .map((r) => [r.workerId, r.startTime, r.endTime, r.supervisorId])
      .sort(),
  });
  return { count, workers, prior, fingerprint };
}

export async function previewClosure(actor: Actor, input: Change) {
  authorize(actor);
  const { count, fingerprint } = await assess(
    actor,
    await requirePolicyDb(),
    input,
    false,
  );
  return { count, fingerprint };
}

export async function saveClosure(
  actor: Actor,
  input: Change & { fingerprint: string },
) {
  authorize(actor);
  const { centerId, date, time, revision, fingerprint } = input;
  const db = await requirePolicyDb();
  return db.transaction(async (tx) => {
    // Serialize first writes as well as edits and cancellations.
    await tx
      .select({ id: branches.id })
      .from(branches)
      .where(eq(branches.id, centerId))
      .for("update");
    const check = await assess(
      actor,
      tx,
      { centerId, date, time, revision },
      true,
    );
    if (check.fingerprint !== fingerprint)
      throw new TRPCError({
        code: "CONFLICT",
        message: "تغيرت الفترات. راجع العدد مجددًا.",
      });
    if ((time && !check.count) || (!time && !check.prior?.closureTime))
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "لا توجد فترة تتأثر بهذا الوقت",
      });
    if ((check.prior?.closureTime?.slice(0, 5) ?? null) === time)
      return { count: check.count };
    const values = {
      workDate: date,
      centerId,
      closureTime: time,
      revision: revision + 1,
      updatedBy: actor.id,
      updatedAt: new Date(),
    };
    if (check.prior)
      await tx
        .update(closures)
        .set(values)
        .where(eq(closures.id, check.prior.id));
    else await tx.insert(closures).values(values);
    await tx
      .insert(auditLogs)
      .values({
        entityType: "center_early_closures",
        entityId: centerId,
        action: !time
          ? "delete"
          : check.prior?.closureTime
            ? "update"
            : "create",
        performedBy: actor.id,
        oldValues: check.prior ?? null,
        newValues: { ...values, affected: check.count },
      });
    if (check.workers.length && date <= operationalDate())
      await tx.insert(workPolicyOutbox).values(
        check.workers.map((workerId) => ({
          id: randomUUID(),
          workerId,
          workDate: date,
          action: "refresh_worker_balances",
          eventKey: policyContentHash({
            closure: centerId,
            date,
            revision: revision + 1,
            workerId,
          }),
          payload: { dates: [date], centerId, closureRevision: revision + 1 },
        })),
      );
    return { count: check.count };
  });
}
