export const SCHEDULE_EXCESS = "schedule_excess";

/** Allocate the ordinary daily quota once, in chronological period order. */
export function allocateScheduleExcess<
  T extends { id: number; plannedMinutes: number },
>(periods: T[], required: number, previouslyApproved = 0) {
  let remaining = Math.max(0, required + previouslyApproved);
  return periods
    .map((period) => {
      const ordinary = Math.min(remaining, period.plannedMinutes);
      remaining -= ordinary;
      return { period, minutes: Math.max(0, period.plannedMinutes - ordinary) };
    })
    .filter((row) => row.minutes > 0);
}
