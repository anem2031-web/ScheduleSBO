import { allowedIntervalBreak } from "@shared/paid-breaks";
import type { inferRouterOutputs } from "@trpc/server";
import type { AppRouter } from "../../../../server/routers";
import {
  intervalWorkMinutes,
  intervalOverlapMinutes,
  type DirectInterval,
} from "@shared/weekly-schedule";
import { directPeriod } from "./period-destination";
import { policyCalendarRest } from "@shared/policy-scheduling";
import {
  policyIntervalWorkMinutes,
  deriveMorningTakeover,
} from "@shared/work-policy";

type Board = inferRouterOutputs<AppRouter>["schedules"]["getWeeklyBoard"];
export type BoardWorker = Board["workers"][number];
export type BoardAssignment = Board["assignments"][number];
export type RosterDraft = {
  expectedPeriods?: import("@shared/shift-day-snapshot").ShiftDaySnapshot;
  copiedWeek?: boolean;
  copiedDuty?: { requiredMinutes: number; includedBreak: number | null };
  workerId: number;
  workDate: string;
  intervals: DirectInterval[];
};
export type RosterCellModel = {
  mine: DirectInterval[];
  others: BoardAssignment[];
  permissions: BoardWorker["permissions"];
  rest: string;
  total: number;
  changed: boolean;
  /** Cached daily contributions; saved net minutes stay authoritative. */
  planned: number;
  required: number | null;
  policyActive: boolean;
  editPolicyActive: boolean;
  allowRestWork: boolean;
  hasSavedMine: boolean;
  hasApprovedMine: boolean;
  backupMineIndexes: number[];
  backupOtherIds: number[];
};
export type RosterWorkerModel = {
  cells: Map<string, RosterCellModel>;
  planned: number;
  required: number | null;
};
export type RosterInput = {
  workers: BoardWorker[];
  assignments: BoardAssignment[];
  dates: string[];
  drafts: Record<string, RosterDraft>;
  ownerId: number | undefined;
};
type CellSource = {
  weekly?:BoardWorker["weeklyPlan"];
  independent:boolean;
  original: BoardAssignment[];
  permissions: BoardWorker["permissions"];
  rest: string;
  dailyMinutes: number | null;
  policyActive: boolean;
  editPolicyActive: boolean;
  allowedBreakMinutes: number;
  breakSlots: number[];
  allowRestWork: boolean;
  signature: string;
};
type RosterIndex = Map<number, Map<string, CellSource>>;
export type RosterSnapshot = {
  input: RosterInput;
  index: RosterIndex;
  model: Map<number, RosterWorkerModel>;
  signatures: Map<string, string>;
  stats: {
    indexedAssignments: number;
    recalculatedCells: number;
    rebuiltWorkers: number;
  };
};
export const rosterCellKey = (workerId: number, date: string) =>
  `${workerId}:${date}`;

export function workerRestLabel(worker: BoardWorker, date: string) {
  const entry = worker.calendar.find((item) => item.date === date);
  if (entry?.code === "WORKDAY_OVERRIDE") return "";
  return (
    entry?.label ??
    (new Date(`${date}T00:00:00Z`).getUTCDay() ===
    workerUsualRestDay(worker, date)
      ? "راحة أسبوعية"
      : "")
  );
}
export function workerUsualRestDay(worker: BoardWorker, date: string) {
  return Object.hasOwn(worker.weeklyRestDaysByDate ?? {}, date)
    ? worker.weeklyRestDaysByDate[date]
    : worker.weeklyRestDay;
}

/** Reindex source data only for page/refetch changes, never for a local draft edit. */
function indexRosterPage({
  workers,
  assignments,
  dates,
}: RosterInput): RosterIndex {
  const byCell = new Map<string, BoardAssignment[]>();
  for (const assignment of assignments) {
    const key = rosterCellKey(assignment.workerId, assignment.workDate);
    const bucket = byCell.get(key);
    if (bucket) bucket.push(assignment);
    else byCell.set(key, [assignment]);
  }
  return new Map(
    workers.map((worker) => {
      const byPermissionDate = new Map<string, BoardWorker["permissions"]>();
      for (const permission of worker.permissions) {
        const bucket = byPermissionDate.get(permission.workDate);
        if (bucket) bucket.push(permission);
        else byPermissionDate.set(permission.workDate, [permission]);
      }
      const calendar = new Map<string, string>();
      for (const item of worker.calendar) {
        if (!calendar.has(item.date)) calendar.set(item.date, item.label);
      }
      const cells = new Map(
        dates.map((date) => {
          const original = byCell.get(rosterCellKey(worker.id, date)) ?? [];
          const permissions = byPermissionDate.get(date) ?? [];
          const rest = workerRestLabel(worker, date);
          const policyActive =
            worker.policyActiveDates?.includes(date) ?? false;
          const editPolicyActive =
            !!worker.policyControlsActive || policyActive;
          const allowedBreakMinutes =
            worker.policyBreakMinutesByDate?.[date] ?? 30;
          const breakSlots = worker.policyBreakSlotsByDate?.[date] ?? [allowedBreakMinutes];
          const allowRestWork =
            policyActive &&
            policyCalendarRest(
              date,
              workerUsualRestDay(worker, date),
              worker.calendar.find((entry) => entry.date === date)?.code,
            );
          const dailyMinutes =
            worker.requiredMinutesByDate?.[date] ?? worker.requiredDailyMinutes;
          // Audit timestamps do not affect rendering or balances. Compare scheduling values
          // so an equivalent fresh response can retain the calculated objects.
          const signature = JSON.stringify([
            worker.weeklyPlan,
            dailyMinutes,
            rest,
            policyActive,
            editPolicyActive,
            allowedBreakMinutes,
            breakSlots,
            worker.costCenterId,
            worker.locationId,
            worker.departmentId,
            worker.jobTitleId,
            worker.costCenter,
            worker.locationName,
            worker.departmentName,
            worker.jobTitleName,
            original.map((item) => [
              item.id,
              item.supervisorId,
              item.startTime,
              item.endTime,
              item.plannedMinutes,
              item.breakMinutes,
              item.crossesMidnight,
              item.status,
              item.costCenterId,
              item.locationId,
              item.departmentId,
              item.jobTitleId,
              item.costCenter,
              item.locationName,
              item.departmentName,
              item.jobTitleName,
              item.supervisorName,
            ]),
            permissions.map((item) => [
              item.id,
              item.startTime,
              item.endTime,
              item.minutes,
              item.mode,
            ]),
          ]);
          return [
            date,
            {
              weekly:worker.weeklyPlan,
              independent:!!worker.weeklyPlan?.independent.includes(date),
              original,
              permissions,
              rest,
              dailyMinutes,
              policyActive,
              editPolicyActive,
              allowedBreakMinutes,
              breakSlots,
              allowRestWork,
              signature,
            },
          ] as const;
        }),
      );
      return [worker.id, cells] as const;
    }),
  );
}

function calculateCell(
  source: CellSource,
  draft: RosterDraft | undefined,
  ownerId: number | undefined,
): RosterCellModel {
  const {
    original,
    permissions,
    rest,
    dailyMinutes,
    policyActive,
    editPolicyActive,
    allowedBreakMinutes,
    breakSlots,
    allowRestWork,
  } = source;
  const mine: DirectInterval[] =
    draft?.intervals ??
    original.filter((item) => item.supervisorId === ownerId).map(directPeriod);
  const others = original.filter((item) => item.supervisorId !== ownerId);
  const takeover =
    policyActive && !rest && dailyMinutes !== null
      ? deriveMorningTakeover(
          [
            ...mine.map((interval, index) => ({ ...interval, id: -index - 1 })),
            ...others,
          ],
          dailyMinutes,
          allowedBreakMinutes,
        )
      : null;
  const backupIds = new Set(takeover?.backupEveningPeriodIds ?? []);
  const backupMineIndexes = mine.flatMap((_, index) =>
    backupIds.has(-index - 1) ? [index] : [],
  );
  const backupOtherIds = others
    .filter((assignment) => backupIds.has(assignment.id))
    .map((assignment) => assignment.id);
  let savedMine = 0,
    savedOthers = 0;
  let mineIndex = 0;
  for (const item of original) {
    const net = Math.max(
      0,
      item.plannedMinutes + (source.weekly ? item.breakMinutes : 0) -
        (policyActive ? 0 : intervalOverlapMinutes(item, permissions)),
    );
    if (item.supervisorId === ownerId) {
      if (!backupIds.has(-mineIndex - 1)) savedMine += net;
      mineIndex++;
    } else if (!backupIds.has(item.id)) savedOthers += net;
  }
  const currentMine = draft
    ? mine.reduce(
        (sum, interval, index) =>
          sum +
          (backupIds.has(-index - 1)
            ? 0
            : Math.max(
                0,
                (policyActive
                  ? policyIntervalWorkMinutes(interval, allowedIntervalBreak(breakSlots, interval.breakMinutes))
                  : intervalWorkMinutes(interval)) + (source.weekly ? interval.breakMinutes ?? 0 : 0) -
                  (policyActive
                    ? 0
                    : intervalOverlapMinutes(interval, permissions)),
              )),
        0,
      )
    : savedMine;
  return {
    mine,
    others,
    permissions,
    rest,
    total: currentMine + savedOthers,
    changed: !!draft,
    policyActive,
    editPolicyActive,
    allowRestWork,
    hasSavedMine: original.some((item) => item.supervisorId === ownerId),
    hasApprovedMine: original.some(item => item.supervisorId === ownerId && item.status !== "planned"),
    backupMineIndexes,
    backupOtherIds,
    planned: source.independent ? 0 : (draft ? currentMine : savedMine) + savedOthers,
    required:
      dailyMinutes === null
        ? null
        : rest
          ? 0
          : Math.max(
              0,
              dailyMinutes -
                permissions.reduce(
                  (sum, item) =>
                    sum + (item.mode === "excused" ? item.minutes : 0),
                  0,
                ),
            ),
  };
}

/** Pure reconciliation: unchanged days and workers retain their calculated references. */
export function reconcileRosterModel(
  previous: RosterSnapshot | undefined,
  input: RosterInput,
): RosterSnapshot {
  const reuseIndex =
    !!previous &&
    previous.input.workers === input.workers &&
    previous.input.assignments === input.assignments &&
    previous.input.dates === input.dates;
  const index = reuseIndex ? previous.index : indexRosterPage(input);
  const stats = {
    indexedAssignments: reuseIndex ? 0 : input.assignments.length,
    recalculatedCells: 0,
    rebuiltWorkers: 0,
  };
  const model = new Map<number, RosterWorkerModel>();
  const signatures = new Map<string, string>();
  let modelUnchanged = previous?.model.size === index.size;
  for (const [workerId, sourceCells] of Array.from(index)) {
    const oldWorker = previous?.model.get(workerId);
    const cells = new Map<string, RosterCellModel>();
    let rowUnchanged = oldWorker?.cells.size === sourceCells.size;
    for (const [date, source] of Array.from(sourceCells)) {
      const key = rosterCellKey(workerId, date),
        draft = input.drafts[key];
      const signature = JSON.stringify([
        source.signature,
        input.ownerId ?? null,
        draft
          ? draft.intervals.map((item) => [
              item.startTime,
              item.endTime,
              item.breakMinutes ?? 0,
              item.costCenterId,
              item.locationId,
              item.departmentId,
              item.jobTitleId,
              item.preserveEndTime,
            ])
          : null,
      ]);
      const oldCell = oldWorker?.cells.get(date);
      const unchanged =
        !!oldCell && previous?.signatures.get(key) === signature;
      const cell = unchanged
        ? oldCell
        : calculateCell(source, draft, input.ownerId);
      if (!unchanged) stats.recalculatedCells++;
      if (cell !== oldCell) rowUnchanged = false;
      cells.set(date, cell);
      signatures.set(key, signature);
    }
    if (rowUnchanged && oldWorker) model.set(workerId, oldWorker);
    else {
      let planned = 0,
        required: number | null = 0;
      cells.forEach((cell) => {
        planned += cell.planned;
        if (cell.required === null) required = null;
        else if (required !== null) required += cell.required;
      });
      model.set(workerId, { cells, planned, required:sourceCells.get(input.dates[0])?.weekly?.required ?? required });
      stats.rebuiltWorkers++;
      modelUnchanged = false;
    }
  }
  return {
    input,
    index,
    model: modelUnchanged && previous ? previous.model : model,
    signatures,
    stats,
  };
}

/** Initial build retained for callers without a previous snapshot. */
export function buildRosterModel(
  workers: BoardWorker[],
  assignments: BoardAssignment[],
  dates: string[],
  drafts: Record<string, RosterDraft>,
  ownerId: number | undefined,
) {
  return reconcileRosterModel(undefined, {
    workers,
    assignments,
    dates,
    drafts,
    ownerId,
  }).model;
}
