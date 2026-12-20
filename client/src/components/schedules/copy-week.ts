import { policyCalendarRest } from "@shared/policy-scheduling";
import { shiftDaySnapshot } from "@shared/shift-day-snapshot";
import { operationalClockMinutes, OPERATIONAL_DAY_START_MINUTES } from "@shared/operational-day";
import { remainingBreaks } from "@shared/paid-breaks";
import { addCalendarDays, directIntervalMinutes } from "@shared/weekly-schedule";
import { directPeriod } from "./period-destination";
import {
  rosterCellKey, workerRestLabel, workerUsualRestDay,
  type BoardAssignment, type BoardWorker, type RosterDraft,
} from "./weekly-board-model";

function weeklyRest(worker: BoardWorker, date: string) {
  return policyCalendarRest(date, workerUsualRestDay(worker, date),
    worker.calendar.find(entry => entry.date === date)?.code);
}

export type CopyIssue = "card" | "duration" | "boundary" | "overlap" | "break" | "saved" | "blocked";

function clock(minutes: number) {
  return [Math.floor(minutes / 60) % 24, minutes % 60]
    .map(value => String(value).padStart(2, "0")).join(":");
}

// Use the full workday across supervisors, but emit only this supervisor's
// shifts. A saved sibling supersedes its old hours, regardless of copy order.
function fitDay(worker: BoardWorker, workDate: string, ownerId: number,
  source: BoardAssignment[], target: BoardAssignment[]): CopyIssue | {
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
  const breaks = day.filter(p => p.interval.breakMinutes);
  // Keep the designated shift for the break. Never move a saved break.
  if (breaks.length === 1 && !breaks[0].saved)
    breaks[0].interval.breakMinutes = slots[0] ?? 0;
  if (!remainingBreaks(slots,day.map(p => p.interval))) return "break";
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
  const remaining = targetMinutes - earlier;
  if (remaining <= (last.interval.breakMinutes ?? 0)) return "duration";
  const end = last.start + remaining;
  if (end > 1440 + OPERATIONAL_DAY_START_MINUTES || remaining >= 1440) return "boundary";
  if (last.saved && directIntervalMinutes(last.interval) !== remaining) return "saved";
  if (last.mine) last.interval.endTime = clock(end);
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
  worker: BoardWorker; previousWorker: BoardWorker; dates: string[]; ownerId: number;
  previous: BoardAssignment[]; saved: BoardAssignment[]; drafts: Record<string, RosterDraft>;
  onIssue?: (date: string, issue: CopyIssue) => void;
  onPendingSibling?: (date: string) => void;
}) {
  const { worker, previousWorker, dates, ownerId, previous, saved, drafts } = input;
  const changes: RosterDraft[] = [];
  const oldRests = dates.filter(d => weeklyRest(previousWorker, addCalendarDays(d, -7)));
  const newRests = dates.filter(d => weeklyRest(worker, d));
  for (const workDate of dates) {
    if (workerRestLabel(worker, workDate) || worker.weeklyPlan?.independent.includes(workDate) ||
        drafts[rosterCellKey(worker.id, workDate)]) continue;
    const target = saved.filter(p => p.workerId === worker.id && p.workDate === workDate);
    if (target.some(p => p.supervisorId === ownerId)) continue;
    let source = workDate;
    if (oldRests.includes(workDate)) {
      if (oldRests.length !== 1 || newRests.length !== 1) continue;
      source = newRests[0];
    }
    const previousDate = addCalendarDays(source, -7);
    if (workerRestLabel(previousWorker, previousDate)) continue;
    if (previousWorker.weeklyPlan?.independent.includes(previousDate)) continue;
    const periods = previous.filter(p => p.workerId === worker.id && p.workDate === previousDate && !p.takeoverBackup);
    if (!periods.some(p => p.supervisorId === ownerId)) continue;
    const result = fitDay(worker,workDate,ownerId,periods,target);
    if (typeof result === "string") {
      input.onIssue?.(workDate,result);
      continue;
    }
    if (result.pendingSibling) input.onPendingSibling?.(workDate);
    changes.push(result.draft);
  }
  return changes;
}
