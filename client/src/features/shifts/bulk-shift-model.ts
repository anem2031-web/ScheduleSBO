import { bulkTimes, type BulkTime } from "@shared/bulk-shift";
import { shiftDaySnapshot } from "@shared/shift-day-snapshot";
import { scheduleEditProblem } from "@shared/policy-scheduling";
import {
  activeSupervisorLink,
  intervalOverlapMinutes,
} from "@shared/weekly-schedule";
import {
  workerRestLabel,
  type BoardWorker,
  type BoardAssignment,
} from "@/components/schedules/weekly-board-model";
import { shiftTone } from "./shifts-format";

export type BulkSelection = { all: boolean; ids: Set<number> };
export function selected(selection: BulkSelection, id: number) {
  return selection.all !== selection.ids.has(id);
}
export function toggleSelected(selection: BulkSelection, id: number) {
  const ids = new Set(selection.ids);
  if (ids.has(id)) ids.delete(id);
  else ids.add(id);
  return { ...selection, ids };
}
export type BulkScope = {
  center: string;
  locationId: string;
  departmentId: string;
  period: string;
};
export type BulkSource = {
  workers: BoardWorker[];
  assignments: BoardAssignment[];
  published: boolean;
  override: boolean;
};

export function planBulk(
  source: BulkSource,
  dates: string[],
  time: BulkTime,
  scope: BulkScope,
  today: string,
  supervisorId?: number,
) {
  const byDay = new Map<string, BoardAssignment[]>();
  for (const p of source.assignments) {
    const key = p.workerId + ":" + p.workDate;
    const group = byDay.get(key) ?? [];
    group.push(p);
    byDay.set(key, group);
  }
  return source.workers.flatMap((worker) =>
    dates.map((workDate) => {
      const key = worker.id + ":" + workDate;
      const base = {
        key,
        workDate,
        name: worker.name,
        employeeId: worker.employeeId,
        workerId: worker.id,
      };
      const day = byDay.get(key) ?? [];
      if (
        worker.inactiveDates?.includes(workDate) ||
        workerRestLabel(worker, workDate) ||
        worker.weeklyPlan?.independent.includes(workDate)
      )
        return { ...base, skip: "off" as const };
      if (!day.length) return { ...base, skip: "empty" as const };
      const mine = day.filter(
        (p) =>
          (!supervisorId || p.supervisorId === supervisorId) &&
          (!scope.period || shiftTone(p.startTime) === scope.period) &&
          (!scope.center || p.costCenterId === Number(scope.center)) &&
          (!scope.locationId || p.locationId === Number(scope.locationId)) &&
          (!scope.departmentId ||
            p.departmentId === Number(scope.departmentId)),
      );
      if (!mine.length) return { ...base, skip: "scope" as const };
      if (mine.length !== 1 || day.some((p) => p.takeoverBackup))
        return { ...base, skip: "split" as const };
      const p = mine[0];
      if (
        !worker.supervisors.some(
          (s) =>
            s.id === p.supervisorId &&
            s.isActive &&
            activeSupervisorLink(s, workDate),
        ) ||
        (p.status === "completed" && !source.override) ||
        scheduleEditProblem({
          role: supervisorId ? "supervisor" : "admin",
          workDate,
          today,
          existing: true,
          draft: !source.published && p.status === "planned",
          selectedConfirmedPeriod: p.status === "confirmed",
          temporaryPunchEdit: source.override,
          reason: "تعديل جماعي",
        })
      )
        return { ...base, skip: "protected" as const };
      const requiredMinutes =
        worker.requiredMinutesByDate?.[workDate] ?? worker.requiredDailyMinutes;
      if (!requiredMinutes) return { ...base, skip: "card" as const };
      const duty = {
        requiredMinutes,
        includedBreak: worker.cardBreakMinutesByDate?.[workDate] ?? null,
      };
      const next = bulkTimes(
        time,
        p,
        day.filter((s) => s.id !== p.id),
        duty,
      );
      if (typeof next === "string") return { ...base, skip: next } as const;
      if (p.startTime === next.startTime && p.endTime === next.endTime)
        return { ...base, skip: "same" as const };
      if (
        intervalOverlapMinutes(
          next,
          worker.permissions.filter(
            (a) => a.workDate === workDate && a.mode !== "departure",
          ),
        )
      )
        return { ...base, skip: "overlap" as const };
      return {
        ...base,
        skip: null,
        owner: p.supervisorId,
        before: p.startTime + "–" + p.endTime,
        after: next.startTime + "–" + next.endTime,
        change: {
          workerId: worker.id,
          workDate,
          targetPeriodId: p.id,
          expectedPeriods: shiftDaySnapshot(day),
          copiedDuty: duty,
          intervals: [{ ...next, breakMinutes: p.breakMinutes ?? 0 }],
        },
      };
    }),
  );
}

export type BulkRow = ReturnType<typeof planBulk>[number];
export type EditRow = Extract<BulkRow, { skip: null }>;

/** Keep each worker's week together while respecting the weekly writer's 350-cell limit. */
export function bulkBatches(rows: EditRow[]) {
  const groups = new Map<number, EditRow[][]>();
  for (const row of rows) {
    const batches = groups.get(row.owner) ?? [];
    const last = batches.at(-1);
    if (!last || (last.length > 343 && last.at(-1)?.workerId !== row.workerId))
      batches.push([row]);
    else last.push(row);
    groups.set(row.owner, batches);
  }
  return [...groups.values()].flat();
}
