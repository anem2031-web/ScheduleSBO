import { policyCalendarRest } from "@shared/policy-scheduling";
import { shiftDaySnapshot } from "@shared/shift-day-snapshot";
import { operationalClockMinutes, OPERATIONAL_DAY_START_MINUTES } from "@shared/operational-day";
import { remainingBreaks } from "@shared/paid-breaks";
import {
  activeSupervisorLink, addCalendarDays, directIntervalMinutes, intervalOverlapMinutes,
} from "@shared/weekly-schedule";
import { directPeriod } from "./period-destination";
import {
  rosterCellKey, workerRestLabel, workerUsualRestDay,
  type BoardAssignment, type BoardWorker, type RosterDraft,
} from "./weekly-board-model";

function weeklyRest(worker: BoardWorker, date: string) {
  return policyCalendarRest(date, workerUsualRestDay(worker, date),
    worker.calendar.find(entry => entry.date === date)?.code);
}

export type WeekCopyMode = "as-is" | "card";
export type CopyIssue =
  | "card" | "duration" | "boundary" | "overlap" | "break" | "saved" | "blocked"
  | "alreadyScheduled" | "noPreviousShift" | "calendar" | "destination" | "permission" | "inactive";

function clock(minutes: number) {
  return [Math.floor(minutes / 60) % 24, minutes % 60]
    .map(value => String(value).padStart(2, "0")).join(":");
}

// Use the full workday across supervisors, but emit only this supervisor's
// shifts. A saved sibling supersedes its old hours, regardless of copy order.
function fitDay(worker: BoardWorker, workDate: string, ownerId: number,
  source: BoardAssignment[], target: BoardAssignment[], mode: WeekCopyMode): CopyIssue | {
    draft: RosterDraft; pendingSibling: boolean;
  } {
  const requiredMinutes = worker.requiredMinutesByDate?.[workDate] ?? worker.requiredDailyMinutes;
  if (requiredMinutes == null || requiredMinutes <= 0) return "card";
  const includedBreak = worker.cardBreakMinutesByDate?.[workDate] ?? null;
  const savedOwners = new Set(target.map(p => p.supervisorId));
  const day = [
    ...target.filter(p => !p.takeoverBackup).map(p => ({ period: p, saved: true })),
    ...source.filter(p => !savedOwners.has(p.supervisorId)).map(p => ({ period: p, saved: false })),
  ].map(({period,saved}) => ({
    saved, mine: period.supervisorId === ownerId, interval: directPeriod(period),
    start: operationalClockMinutes(period.startTime),
  })).sort((a,b) => a.start - b.start);
  const last = day[day.length - 1];
  const slots = worker.policyBreakSlotsByDate?.[workDate] ??
    [worker.policyBreakMinutesByDate?.[workDate] ?? includedBreak ?? 30];
  // Use the new week's allowances, never last week's exceptions. Assign the
  // default break to the final shift, accounting for other supervisors first.
  const available = remainingBreaks(slots, day.filter(p => p.saved).map(p => p.interval));
  if (!available) return "break";
  const unsaved = day.filter(p => !p.saved);
  const startIndex = Math.max(0, unsaved.length - available.length);
  unsaved.forEach(({ interval }, i) => {
    interval.breakMinutes = i < startIndex ? 0 : available[i - startIndex];
  });
  const targetMinutes = requiredMinutes + (includedBreak ??
    day.reduce((sum,p) => sum + (p.interval.breakMinutes ?? 0),0));
  let earlier = 0;
  for (let i=0; i<day.length-1; i++) {
    const {interval,start} = day[i];
    const span = directIntervalMinutes(interval);
    if (span <= (interval.breakMinutes ?? 0)) return "break";
    if (start + span > day[i+1].start) return "overlap";
    earlier += span;
  }
  const lastSpan = mode === "card" ? targetMinutes - earlier : directIntervalMinutes(last.interval);
  if (lastSpan <= (last.interval.breakMinutes ?? 0)) return mode === "card" ? "duration" : "break";
  const end = last.start + lastSpan;
  if (end > 1440 + OPERATIONAL_DAY_START_MINUTES || lastSpan >= 1440) return "boundary";
  if (mode === "card" && last.saved && directIntervalMinutes(last.interval) !== lastSpan) return "saved";
  if (mode === "card" && last.mine) last.interval.endTime = clock(end);
  return {
    pendingSibling: day.some(p => !p.mine && !p.saved),
    draft: {
      workerId: worker.id, workDate, intervals: day.filter(p => p.mine).map(p => p.interval),
      expectedPeriods: shiftDaySnapshot(target), copiedWeek: true,
      copiedDuty: { requiredMinutes, includedBreak },
    },
  };
}

/** Match regular workdays. When the one weekly rest changes, the displaced
 * workday goes to the vacated weekday. Never infer a second compensatory swap. */
export function copyWeekForWorker(input: {
  mode?: WeekCopyMode;
  worker: BoardWorker; previousWorker: BoardWorker; dates: string[]; ownerId: number;
  previous: BoardAssignment[]; saved: BoardAssignment[]; drafts: Record<string, RosterDraft>;
  onIssue?: (date: string, issue: CopyIssue) => void;
  onSkip?: (date: string, issue: CopyIssue) => void;
  onPendingSibling?: (date: string) => void;
}) {
  const { worker, previousWorker, dates, ownerId, previous, saved, drafts } = input;
  const changes: RosterDraft[] = [];
  const oldRests = dates.filter(d => weeklyRest(previousWorker, addCalendarDays(d, -7)));
  const newRests = dates.filter(d => weeklyRest(worker, d));
  for (const workDate of dates) {
    if (workerRestLabel(worker, workDate) || worker.weeklyPlan?.independent.includes(workDate)) {
      input.onSkip?.(workDate, "calendar");
      continue;
    }
    const target = saved.filter(p => p.workerId === worker.id && p.workDate === workDate);
    if (drafts[rosterCellKey(worker.id, workDate)] || target.some(p => p.supervisorId === ownerId)) {
      input.onSkip?.(workDate, "alreadyScheduled");
      continue;
    }
    let source = workDate;
    if (oldRests.includes(workDate)) {
      if (oldRests.length !== 1 || newRests.length !== 1) {
        input.onSkip?.(workDate, "noPreviousShift");
        continue;
      }
      source = newRests[0];
    }
    const previousDate = addCalendarDays(source, -7);
    if (workerRestLabel(previousWorker, previousDate) || previousWorker.weeklyPlan?.independent.includes(previousDate)) {
      input.onSkip?.(workDate, "noPreviousShift");
      continue;
    }
    const periods = previous.filter(p => p.workerId === worker.id && p.workDate === previousDate && !p.takeoverBackup);
    if (!periods.some(p => p.supervisorId === ownerId)) {
      input.onSkip?.(workDate, "noPreviousShift");
      continue;
    }
    const result = fitDay(worker, workDate, ownerId, periods, target, input.mode ?? "card");
    if (typeof result === "string") {
      input.onIssue?.(workDate,result);
      continue;
    }
    if (result.pendingSibling) input.onPendingSibling?.(workDate);
    changes.push(result.draft);
  }
  return changes;
}

type CopyBoard = { workers: BoardWorker[]; assignments: BoardAssignment[] };
type WorkerCopySummary = {
  worker: BoardWorker;
  copiedDays: number;
  issues: Map<CopyIssue, string[]>;
};
export type WeekCopy = {
  changes: Record<string, RosterDraft>;
  workers: WorkerCopySummary[];
  pendingSiblingDays: number;
};

function groupByWorker(assignments: BoardAssignment[]) {
  const grouped = new Map<number, BoardAssignment[]>();
  for (const assignment of assignments) {
    const group = grouped.get(assignment.workerId);
    if (group) group.push(assignment);
    else grouped.set(assignment.workerId, [assignment]);
  }
  return grouped;
}

/** The planning board passed here is authorization-scoped and unpaginated. */
export function prepareWeekCopy({
  current, previous, dates, ownerId, drafts, canCopy, mode = "card",
}: {
  mode?: WeekCopyMode;
  current: CopyBoard;
  previous: CopyBoard;
  dates: string[];
  ownerId: number;
  drafts: Record<string, RosterDraft>;
  canCopy: (worker: BoardWorker, draft: RosterDraft) => CopyIssue | undefined;
}): WeekCopy {
  const previousCards = new Map(previous.workers.map(worker => [worker.id, worker]));
  const sources = groupByWorker(previous.assignments);
  const targets = groupByWorker(current.assignments);
  const changes: WeekCopy["changes"] = {};
  const workers: WorkerCopySummary[] = [];
  let pendingSiblingDays = 0;
  for (const worker of current.workers) {
    const links = worker.supervisors.filter(link => link.id === ownerId && link.isActive !== false);
    const linked = new Set(dates.filter(date => links.some(link => activeSupervisorLink(link, date))));
    if (!linked.size) continue;
    const report: WorkerCopySummary = { worker, copiedDays: 0, issues: new Map() };
    workers.push(report);
    const skips = new Map<CopyIssue, string[]>();
    const add = (map: WorkerCopySummary["issues"], date: string, reason: CopyIssue) => {
      const days = map.get(reason);
      if (days) days.push(date);
      else map.set(reason, [date]);
    };
    if (worker.status && worker.status !== "active") {
      report.issues.set("inactive", []);
      continue;
    }
    const previousWorker = previousCards.get(worker.id);
    if (!previousWorker) {
      report.issues.set("noPreviousShift", []);
      continue;
    }
    const pending = new Set<string>();
    const workerCopies = copyWeekForWorker({
      worker, previousWorker, dates, ownerId, drafts, mode,
      previous: sources.get(worker.id) ?? [],
      saved: targets.get(worker.id) ?? [],
      onIssue: (date, reason) => add(report.issues, date, reason),
      onSkip: (date, reason) => add(skips, date, reason),
      onPendingSibling: date => pending.add(date),
    });
    for (const draft of workerCopies) {
      const date = draft.workDate;
      const permissions = worker.permissions.filter(p => p.workDate === date && p.mode !== "departure");
      let reason: CopyIssue | undefined;
      if (worker.inactiveDates?.includes(date)) reason = "inactive";
      else if (!linked.has(date)) reason = "blocked";
      else if (draft.intervals.some(interval => intervalOverlapMinutes(interval, permissions) > 0))
        reason = "permission";
      else reason = canCopy(worker, draft);
      if (reason) {
        add(report.issues, date, reason);
        continue;
      }
      changes[rosterCellKey(worker.id, date)] = draft;
      report.copiedDays++;
      if (pending.has(date)) pendingSiblingDays++;
    }
    for (const [reason, skipped] of skips) {
      // Normal rest days are only relevant to the summary if they prevented all copies.
      if (!report.copiedDays || reason !== "calendar") report.issues.set(reason, skipped);
    }
  }
  return { changes, workers, pendingSiblingDays };
}

/** Keep every worker's part of the week together under the existing mutation limit. */
export function groupWeekChanges(changes: RosterDraft[]) {
  const workers = new Map<number, RosterDraft[]>();
  for (const draft of changes) {
    const group = workers.get(draft.workerId);
    if (group) group.push(draft);
    else workers.set(draft.workerId, [draft]);
  }
  const batches: RosterDraft[][] = [];
  let batch: RosterDraft[] = [];
  for (const group of workers.values()) {
    if (batch.length + group.length > 350) {
      batches.push(batch);
      batch = [];
    }
    batch.push(...group);
  }
  if (batch.length) batches.push(batch);
  return batches;
}
