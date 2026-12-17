import { administrativeRole } from "@shared/policy-scheduling";
import { sameShiftDay, shiftDaySnapshot } from "@shared/shift-day-snapshot";
import type { DirectInterval } from "@shared/weekly-schedule";
import { directPeriod } from "./period-destination";
import type { BoardAssignment } from "./weekly-board-model";

export type LockedDay = { workerId: number; date: string; periodId?: number };

/** Use the complete weekly-board cell. A filtered Shifts view can omit siblings. */
export function prepareDayEdit(
  target: LockedDay,
  actor: { id: number; role: string },
  assignments: readonly BoardAssignment[],
) {
  const expectedPeriods = shiftDaySnapshot(assignments.filter(
    a => a.workerId === target.workerId && a.workDate === target.date,
  ));
  const selected = expectedPeriods.find(p => p.id === target.periodId);
  // A stale link must never become a creation, or pick a different supervisor.
  if (target.periodId !== undefined ? !selected : expectedPeriods.length > 0) return;
  const ownerId = actor.role === "supervisor" ? actor.id
    : administrativeRole(actor.role) ? selected?.supervisorId : undefined;
  if (!ownerId || (selected && selected.supervisorId !== ownerId)) return;
  const mine = expectedPeriods.filter(p => p.supervisorId === ownerId);
  const index = selected ? mine.indexOf(selected) : 0;
  const intervals: DirectInterval[] = selected
    ? mine.map(directPeriod)
    : [{ startTime: "", endTime: "", breakMinutes: 0 }];
  return { ...target, actorId: actor.id, ownerId, index, intervals, expectedPeriods };
}

export type DayEdit = NonNullable<ReturnType<typeof prepareDayEdit>>;

export function stillSameDay(opened: DayEdit, current: DayEdit | undefined) {
  return !!current && opened.actorId === current.actorId &&
    opened.ownerId === current.ownerId && opened.workerId === current.workerId &&
    opened.date === current.date && opened.periodId === current.periodId &&
    sameShiftDay(opened.expectedPeriods, current.expectedPeriods);
}

/** Send the ordered cell for validation. The server only writes the targeted period. */
export function dayEditChange(opened: DayEdit, changed: DirectInterval) {
  const { workerId, date, expectedPeriods, intervals, index } = opened;
  return {
    workerId, workDate: date, targetPeriodId: opened.periodId ?? null, expectedPeriods,
    intervals: intervals.map((original, i) => i === index ? changed : original),
  };
}
