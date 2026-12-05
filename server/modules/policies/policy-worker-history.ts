import { TRPCError } from "@trpc/server";
import { and, desc, eq, gte, inArray, isNull, lt, lte, or } from "drizzle-orm";
import {
  auditLogs,
  branches,
  departments,
  jobTitles,
  locations,
  shiftAssignments,
  supervisorAssignments,
  users,
  workerPolicyHours,
} from "../../../drizzle/schema";
import {
  addCalendarDays,
  isCalendarDate,
} from "../../../shared/weekly-schedule";
import { getDb } from "../../shared/db";
import { requirePermission } from "../../shared/rbac";
import { getScopedWorkerIdsInRange } from "../../shared/worker-scope";
import { assertScheduleWorkerRead } from "../schedules/worker-scope";
import { requirePolicyRead, type PolicyActor } from "./policy-access";
import { isPolicySchemaMissing } from "./policy-storage";
import { loadPolicyState } from "./policies.service";
import { reconstructWorkerDuty } from "../../../shared/worker-duty";

const MAX_ITEMS = 200;
const MAX_AUDITS = 1000;
const MAX_ASSIGNMENTS = 4000;
const dayKey = (value: Date | string) =>
  value instanceof Date ? value.toISOString().slice(0, 10) : value.slice(0, 10);
type JsonObject = Record<string, unknown>;
type Reference = {
  key:
    | "supervisorId"
    | "costCenterId"
    | "locationId"
    | "departmentId"
    | "jobTitleId";
  id: number;
};
export type WorkerHistoryPeriod = {
  startTime: string | null;
  endTime: string | null;
  breakMinutes: number | null;
  plannedMinutes: number | null;
  status: string | null;
  shiftCode: string | null;
  supervisorName: string | null;
  costCenterName: string | null;
  locationName: string | null;
  departmentName: string | null;
  jobTitleName: string | null;
};
export type WorkerHistoryValue = {
  requiredMinutes?: number;
  hoursIncludeBreak?:boolean;
  breakMinutes?:number|null;
  enteredMinutes?:number;
  enteredHours?:number;
  weeklyRestDay?: number | null;
  periods?: WorkerHistoryPeriod[];
};
function hoursValue(row:{requiredMinutes:number;weeklyRestDay:number|null;hoursIncludeBreak?:boolean;breakMinutes?:number|null}):WorkerHistoryValue{
  const metadata=row.hoursIncludeBreak!==undefined&&row.breakMinutes!==undefined?reconstructWorkerDuty(row):null;
  return {requiredMinutes:row.requiredMinutes,weeklyRestDay:row.weeklyRestDay,...(metadata?{hoursIncludeBreak:metadata.hoursIncludeBreak,breakMinutes:metadata.breakMinutes,enteredMinutes:metadata.enteredMinutes,enteredHours:metadata.enteredHours}:{})};
}
export type WorkerPolicyHistoryItem = {
  id: string;
  kind: "hours" | "rest_day" | "schedule";
  date: string;
  changedAt: Date;
  action: string;
  reason: string | null;
  actor: { id: number; name: string | null };
  before: WorkerHistoryValue | null;
  after: WorkerHistoryValue | null;
};
type PendingItem = Omit<WorkerPolicyHistoryItem, "before" | "after"> & {
  before: WorkerHistoryValue | JsonObject[] | null;
  after: WorkerHistoryValue | JsonObject[] | null;
};
export type WorkerPolicyHistoryInput = {
  workerId: number;
  fromDate: string;
  toDate: string;
};

/** Audit JSON was historically stored both as a JSON value and as a serialized JSON string. */
function unpack(value: unknown): unknown {
  let result = value;
  for (let depth = 0; depth < 3 && typeof result === "string"; depth++) {
    try {
      result = JSON.parse(result);
    } catch {
      return null;
    }
  }
  return result;
}
function object(value: unknown): JsonObject | null {
  const row = unpack(value);
  return row && typeof row === "object" && !Array.isArray(row)
    ? (row as JsonObject)
    : null;
}
function objects(value: unknown): JsonObject[] {
  const rows = unpack(value);
  return Array.isArray(rows)
    ? rows.map(object).filter((row): row is JsonObject => !!row)
    : [];
}
function snapshotDate(value: unknown) {
  return value instanceof Date
    ? dayKey(value)
    : typeof value === "string"
      ? value.slice(0, 10)
      : null;
}
function integer(value: unknown) {
  return typeof value === "number" && Number.isInteger(value) ? value : null;
}
function clock(value: unknown) {
  return typeof value === "string" && /^\d{2}:\d{2}(?::\d{2})?$/.test(value)
    ? value.slice(0, 5)
    : null;
}
function references(period: JsonObject): Reference[] {
  return (
    [
      "supervisorId",
      "costCenterId",
      "locationId",
      "departmentId",
      "jobTitleId",
    ] as const
  ).flatMap((key) => {
    const id = integer(period[key]);
    return id !== null && id > 0 ? [{ key, id }] : [];
  });
}

/** Read-only projection of effective hours and actual schedule audit records. */
export async function listWorkerPolicyHistory(
  actor: PolicyActor,
  input: WorkerPolicyHistoryInput,
) {
  requirePolicyRead(actor);
  requirePermission(actor, "workers:read");
  requirePermission(actor, "schedule:read");
  if (
    !Number.isInteger(input.workerId) ||
    input.workerId < 1 ||
    !isCalendarDate(input.fromDate) ||
    !isCalendarDate(input.toDate) ||
    input.toDate < input.fromDate ||
    input.toDate > addCalendarDays(input.fromDate, 366)
  )
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "اختر عاملًا ومدة صحيحة لا تزيد على سنة",
    });
  const base = {
    ready: false,
    baseline: null as {
      effectiveFrom: string;
      requiredMinutes: number;
      weeklyRestDay: number | null;
      hoursIncludeBreak?:boolean;breakMinutes?:number|null;enteredMinutes?:number;enteredHours?:number;
    } | null,
    items: [] as WorkerPolicyHistoryItem[],
    truncated: false,
    limit: MAX_ITEMS,
  };
  const db = await getDb();
  if (!db) return base;
  const scopedIds = await getScopedWorkerIdsInRange(
    actor,
    input.fromDate,
    input.toDate,
  );
  if (
    actor.role === "supervisor" &&
    scopedIds &&
    !scopedIds.includes(input.workerId)
  )
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "العامل خارج نطاق صلاحيات حسابك خلال المدة المطلوبة",
    });
  await assertScheduleWorkerRead(
    actor,
    input.workerId,
    input.fromDate,
    input.toDate,
  );
  // A home-center grant permits the unified timetable; a destination-only grant
  // permits only dates that independently satisfy the existing schedule scope.
  const destinationOnly =
    actor.role !== "admin" &&
    actor.role !== "supervisor" &&
    !!actor.accessScope &&
    scopedIds !== undefined &&
    !scopedIds.includes(input.workerId);
  if (!(await loadPolicyState(actor)).ready) return base;
  try {
    const [previous, hours, assignments, links] = await Promise.all([
      db
        .select()
        .from(workerPolicyHours)
        .where(
          and(
            eq(workerPolicyHours.workerId, input.workerId),
            lt(workerPolicyHours.effectiveFrom, input.fromDate),
          ),
        )
        .orderBy(
          desc(workerPolicyHours.effectiveFrom),
          desc(workerPolicyHours.id),
        )
        .limit(1),
      db
        .select()
        .from(workerPolicyHours)
        .where(
          and(
            eq(workerPolicyHours.workerId, input.workerId),
            gte(workerPolicyHours.effectiveFrom, input.fromDate),
            lte(workerPolicyHours.effectiveFrom, input.toDate),
          ),
        )
        .orderBy(
          desc(workerPolicyHours.effectiveFrom),
          desc(workerPolicyHours.id),
        )
        .limit(MAX_ITEMS + 1),
      db
        .select()
        .from(shiftAssignments)
        .where(
          and(
            eq(shiftAssignments.workerId, input.workerId),
            gte(
              shiftAssignments.workDate,
              new Date(`${input.fromDate}T00:00:00Z`),
            ),
            lte(
              shiftAssignments.workDate,
              new Date(`${input.toDate}T00:00:00Z`),
            ),
          ),
        )
        .orderBy(desc(shiftAssignments.id))
        .limit(MAX_ASSIGNMENTS + 1),
      actor.role === "supervisor"
        ? db
            .select({
              effectiveFrom: supervisorAssignments.effectiveFrom,
              effectiveTo: supervisorAssignments.effectiveTo,
            })
            .from(supervisorAssignments)
            .where(
              and(
                eq(supervisorAssignments.workerId, input.workerId),
                eq(supervisorAssignments.supervisorId, actor.id),
                lte(
                  supervisorAssignments.effectiveFrom,
                  new Date(`${input.toDate}T00:00:00Z`),
                ),
                or(
                  isNull(supervisorAssignments.effectiveTo),
                  gte(
                    supervisorAssignments.effectiveTo,
                    new Date(`${input.fromDate}T00:00:00Z`),
                  ),
                ),
              ),
            )
        : [],
    ]);
    const readableDate = (date: string) =>
      actor.role === "supervisor"
        ? links.some(
            (link) =>
              dayKey(link.effectiveFrom) <= date &&
              (!link.effectiveTo || dayKey(link.effectiveTo) >= date),
          )
        : !destinationOnly ||
          assignments.some(
            (row) =>
              dayKey(row.workDate) === date &&
              ["planned", "confirmed", "completed"].includes(row.status) &&
              row.costCenterId !== null &&
              actor.accessScope!.costCenterIds.includes(row.costCenterId),
          );
    const selectedAssignments = assignments
      .slice(0, MAX_ASSIGNMENTS)
      .filter((row) => readableDate(dayKey(row.workDate)));
    const assignmentById = new Map(
      selectedAssignments.map((row) => [row.id, row]),
    );
    const assignmentIds = selectedAssignments.map((row) => row.id),
      periodIds = Array.from(
        new Set(selectedAssignments.map((row) => row.periodId)),
      );
    const logs = !assignmentIds.length
      ? []
      : await db
          .select()
          .from(auditLogs)
          .where(
            or(
              and(
                eq(auditLogs.entityType, "shift_assignment"),
                inArray(auditLogs.entityId, assignmentIds),
              ),
              and(
                eq(auditLogs.entityType, "weekly_schedule"),
                inArray(auditLogs.entityId, periodIds),
              ),
            ),
          )
          .orderBy(desc(auditLogs.createdAt), desc(auditLogs.id))
          .limit(MAX_AUDITS + 1);
    const pending: PendingItem[] = [];
    const datedHours = hours
      .slice()
      .sort(
        (a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom) || a.id - b.id,
      );
    let prior = previous[0];
    const shownHourIds = new Set(
      hours.slice(0, MAX_ITEMS).map((row) => row.id),
    );
    for (const row of datedHours) {
      if (shownHourIds.has(row.id) && readableDate(row.effectiveFrom))
        pending.push({
          id: `hours:${row.id}`,
          kind:
            prior &&
            prior.requiredMinutes === row.requiredMinutes &&
            prior.hoursIncludeBreak===row.hoursIncludeBreak&&prior.breakMinutes===row.breakMinutes&&
            prior.weeklyRestDay !== row.weeklyRestDay
              ? "rest_day"
              : "hours",
          date: row.effectiveFrom,
          changedAt: row.createdAt,
          action: "update",
          reason: row.reason,
          actor: { id: row.createdBy, name: null },
          before: prior ? hoursValue(prior) : null,
          after: hoursValue(row),
        });
      prior = row;
    }
    const inRange = (value: string | null): value is string =>
      !!value && value >= input.fromDate && value <= input.toDate;
    for (const log of logs.slice(0, MAX_AUDITS)) {
      const common = {
        changedAt: log.createdAt,
        action: log.action,
        reason: log.reason,
        actor: { id: log.performedBy, name: null },
      };
      if (log.entityType === "weekly_schedule") {
        const old = objects(log.oldValues),
          next = object(log.newValues);
        for (const cell of objects(next?.changes)) {
          const workDate = snapshotDate(cell.workDate);
          if (
            cell.workerId !== input.workerId ||
            !inRange(workDate) ||
            !readableDate(workDate) ||
            !Array.isArray(cell.intervals)
          )
            continue;
          // A weekly save can contain many workers. Only this worker/date is projected.
          const before = old.filter(
            (row) =>
              row.workerId === input.workerId &&
              snapshotDate(row.workDate) === workDate,
          );
          const after = objects(cell.intervals).map((period) => ({
            ...period,
            ...(integer(next?.supervisorId) !== null
              ? { supervisorId: next!.supervisorId }
              : {}),
          }));
          pending.push({
            ...common,
            id: `audit:${log.id}:${workDate}`,
            kind: "schedule",
            date: workDate,
            before,
            after,
          });
        }
      } else {
        const assignment = assignmentById.get(log.entityId);
        if (!assignment || !inRange(dayKey(assignment.workDate))) continue;
        const before = object(log.oldValues),
          after = object(log.newValues);
        // The current assignment identifies the record; never invent historical times from it.
        pending.push({
          ...common,
          id: `audit:${log.id}`,
          kind: "schedule",
          date: dayKey(assignment.workDate),
          before: before ? [before] : null,
          after: after ? [after] : null,
        });
      }
    }
    pending.sort(
      (a, b) =>
        b.changedAt.getTime() - a.changedAt.getTime() ||
        b.id.localeCompare(a.id),
    );
    const selected = pending.slice(0, MAX_ITEMS);
    const refs = selected.flatMap((item) =>
      [item.before, item.after].flatMap((value) =>
        Array.isArray(value) ? value.flatMap(references) : [],
      ),
    );
    const idsFor = (key: Reference["key"]) =>
      Array.from(
        new Set(refs.filter((ref) => ref.key === key).map((ref) => ref.id)),
      );
    const actorIds = Array.from(
      new Set([
        ...selected.map((row) => row.actor.id),
        ...idsFor("supervisorId"),
      ]),
    ).filter((id) => id > 0);
    const centerIds = idsFor("costCenterId"),
      locationIds = idsFor("locationId"),
      departmentIds = idsFor("departmentId"),
      jobIds = idsFor("jobTitleId");
    const [people, centers, places, sections, jobs] = await Promise.all([
      actorIds.length
        ? db
            .select({ id: users.id, name: users.name })
            .from(users)
            .where(inArray(users.id, actorIds))
        : [],
      centerIds.length
        ? db
            .select({ id: branches.id, name: branches.nameAr })
            .from(branches)
            .where(inArray(branches.id, centerIds))
        : [],
      locationIds.length
        ? db
            .select({ id: locations.id, name: locations.nameAr })
            .from(locations)
            .where(inArray(locations.id, locationIds))
        : [],
      departmentIds.length
        ? db
            .select({ id: departments.id, name: departments.nameAr })
            .from(departments)
            .where(inArray(departments.id, departmentIds))
        : [],
      jobIds.length
        ? db
            .select({ id: jobTitles.id, name: jobTitles.titleAr })
            .from(jobTitles)
            .where(inArray(jobTitles.id, jobIds))
        : [],
    ]);
    const names = (rows: { id: number; name: string | null }[]) =>
      new Map(rows.map((row) => [row.id, row.name]));
    const peopleById = names(people),
      centersById = names(centers),
      locationsById = names(places),
      departmentsById = names(sections),
      jobsById = names(jobs);
    const periodView = (row: JsonObject): WorkerHistoryPeriod => ({
      startTime: clock(row.startTime),
      endTime: clock(row.endTime),
      breakMinutes: integer(row.breakMinutes),
      plannedMinutes: integer(row.plannedMinutes),
      status: typeof row.status === "string" ? row.status : null,
      shiftCode: typeof row.shiftCode === "string" ? row.shiftCode : null,
      supervisorName: peopleById.get(integer(row.supervisorId) ?? 0) ?? null,
      costCenterName: centersById.get(integer(row.costCenterId) ?? 0) ?? null,
      locationName: locationsById.get(integer(row.locationId) ?? 0) ?? null,
      departmentName:
        departmentsById.get(integer(row.departmentId) ?? 0) ?? null,
      jobTitleName: jobsById.get(integer(row.jobTitleId) ?? 0) ?? null,
    });
    const valueView = (
      value: PendingItem["before"],
    ): WorkerHistoryValue | null =>
      Array.isArray(value) ? { periods: value.map(periodView) } : value;
    const baseline = previous[0]
      ? {
          effectiveFrom: previous[0].effectiveFrom,
          requiredMinutes: previous[0].requiredMinutes,
          weeklyRestDay: previous[0].weeklyRestDay,
          ...hoursValue(previous[0]),
        }
      : null;
    return {
      ...base,
      ready: true,
      baseline,
      items: selected.map((row) => ({
        ...row,
        actor: { ...row.actor, name: peopleById.get(row.actor.id) ?? null },
        before: valueView(row.before),
        after: valueView(row.after),
      })),
      truncated:
        hours.length > MAX_ITEMS ||
        assignments.length > MAX_ASSIGNMENTS ||
        logs.length > MAX_AUDITS ||
        pending.length > MAX_ITEMS,
    };
  } catch (error) {
    if (isPolicySchemaMissing(error)) return base;
    throw error;
  }
}
