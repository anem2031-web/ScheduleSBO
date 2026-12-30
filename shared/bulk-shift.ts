import {
  operationalClockMinutes,
  OPERATIONAL_DAY_START_MINUTES,
} from "./operational-day";
import {
  directIntervalMinutes,
  intervalOverlapMinutes,
  type TimeInterval,
} from "./weekly-schedule";

export type BulkTime = { startTime?: string; endTime?: string };
export type BulkDuty = {
  requiredMinutes: number;
  includedBreak: number | null;
};

/** Start only fits the card once across all periods. End only leaves the start intact. */
export function bulkTimes(
  time: BulkTime,
  period: TimeInterval,
  siblings: TimeInterval[],
  duty: BulkDuty,
) {
  const startTime = time.startTime ?? period.startTime;
  const start = operationalClockMinutes(startTime);
  let endTime = time.endTime;
  if (!endTime) {
    if (!time.startTime || duty.requiredMinutes <= 0) return "card";
    const paidBreak =
      duty.includedBreak ??
      [period, ...siblings].reduce((n, p) => n + (p.breakMinutes ?? 0), 0);
    const remaining =
      duty.requiredMinutes +
      paidBreak -
      siblings.reduce((n, p) => n + directIntervalMinutes(p), 0);
    if (remaining <= (period.breakMinutes ?? 0) || remaining >= 1440)
      return "card";
    const end = start + remaining;
    if (end > 1440 + OPERATIONAL_DAY_START_MINUTES) return "boundary";
    endTime = [Math.floor(end / 60) % 24, end % 60]
      .map((n) => String(n).padStart(2, "0"))
      .join(":");
  }
  if (startTime === endTime) return "duration";
  const result = { startTime, endTime };
  const span = directIntervalMinutes(result);
  if (span <= (period.breakMinutes ?? 0)) return "duration";
  if (start + span > 1440 + OPERATIONAL_DAY_START_MINUTES) return "boundary";
  if (intervalOverlapMinutes(result, siblings)) return "overlap";
  return result;
}
