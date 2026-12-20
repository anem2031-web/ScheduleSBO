import { policyCalendarRest } from "@shared/policy-scheduling";
import { shiftDaySnapshot } from "@shared/shift-day-snapshot";
import { addCalendarDays } from "@shared/weekly-schedule";
import { directPeriod } from "./period-destination";
import {
  rosterCellKey, workerRestLabel, workerUsualRestDay,
  type BoardAssignment, type BoardWorker, type RosterDraft,
} from "./weekly-board-model";

function weeklyRest(worker: BoardWorker, date: string) {
  return policyCalendarRest(date, workerUsualRestDay(worker, date),
    worker.calendar.find(entry => entry.date === date)?.code);
}

/** Match regular workdays. When the one weekly rest changes, the displaced
 * workday goes to the vacated weekday. Never infer a second compensatory swap. */
export function copyWeekForWorker(input: {
  worker: BoardWorker; previousWorker: BoardWorker; dates: string[]; ownerId: number;
  previous: BoardAssignment[]; saved: BoardAssignment[]; drafts: Record<string, RosterDraft>;
}) {
  const { worker, previousWorker, dates, ownerId, previous, saved, drafts } = input;
  const changes: RosterDraft[] = [];
  const oldRests = dates.filter(d => weeklyRest(previousWorker, addCalendarDays(d, -7)));
  const newRests = dates.filter(d => weeklyRest(worker, d));
  for (const workDate of dates) {
    if (workerRestLabel(worker, workDate) || drafts[rosterCellKey(worker.id, workDate)]) continue;
    const target = saved.filter(p => p.workerId === worker.id && p.workDate === workDate);
    if (target.some(p => p.supervisorId === ownerId)) continue;
    let source = workDate;
    if (oldRests.includes(workDate)) {
      if (oldRests.length !== 1 || newRests.length !== 1) continue;
      source = newRests[0];
    }
    const previousDate = addCalendarDays(source, -7);
    if (workerRestLabel(previousWorker, previousDate)) continue;
    const intervals = previous.filter(p => p.workerId === worker.id && p.workDate === previousDate &&
      p.supervisorId === ownerId && !p.takeoverBackup).map(directPeriod);
    if (intervals.length) changes.push({
      workerId: worker.id, workDate, intervals, expectedPeriods: shiftDaySnapshot(target), copiedWeek: true,
    });
  }
  return changes;
}
