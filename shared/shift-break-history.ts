import { operationalClockMinutes } from "./operational-day";
import type {
  ShiftDayView,
  ShiftMovementView,
  ShiftsBoardView,
} from "./shifts";

export type ShiftBreakEntry = {
  periodId: number;
  outUtc: string | null;
  inUtc: string | null;
  active: boolean;
  minutes: number | null;
  allowedMinutes: number;
  excessMinutes: number;
};

export type ShiftBreakHistory = {
  status: "unused" | "out" | "back" | "excess" | "incomplete";
  active: boolean;
  excessMinutes: number;
  entries: ShiftBreakEntry[];
};

const minute = 60_000;
const restrictedIssues = new Set([
  "attendance_out_of_scope",
  "attendance_restricted",
  "ambiguous_worker_identity",
  "biometric_worker_unlinked",
]);

/** Display real punches only. The policy engine can impute missing times for
 * reconciliation, but an estimate is never evidence of a return to work. */
export function getShiftBreakHistory(
  day: ShiftDayView,
  sources: ShiftsBoardView["sources"],
  now: number,
): ShiftBreakHistory | null {
  if (
    !day.movements ||
    day.biometricLinked === false ||
    sources.attendance === "restricted" ||
    !["ready", "partial"].includes(sources.biometric) ||
    !day.periods.length ||
    !Number.isFinite(now)
  )
    return null;

  const base = Date.parse(day.date + "T00:00:00+03:00");
  const ranges = day.periods
    .flatMap((period) => {
      const a = period.attendance;
      if (a.issues.some((issue) => restrictedIssues.has(issue))) return [];
      const start = base + operationalClockMinutes(period.startTime) * minute;
      let end = base + operationalClockMinutes(period.endTime) * minute;
      if (end <= start) end += 24 * 60 * minute;
      return [
        {
          period,
          start,
          end,
          ids: new Set(a.eventIds),
          punches: [] as ShiftMovementView[],
          checkIn: a.checkInUtc ? Date.parse(a.checkInUtc) : null,
          checkOut: a.checkOutUtc ? Date.parse(a.checkOutUtc) : null,
        },
      ];
    })
    .sort((a, b) => a.start - b.start);
  if (!ranges.length) return null;
  let incomplete =
    sources.biometric === "partial" ||
    !!sources.policyUnavailable ||
    (day.movementCount ?? 0) > day.movements.length;
  const seen = new Set<string>();
  for (const event of day.movements) {
    if (seen.has(event.id)) continue;
    seen.add(event.id);
    const time = Date.parse(event.eventTimeUtc);
    if (!Number.isFinite(time) || time > now) {
      incomplete = true;
      continue;
    }
    // Prefer server ownership. Approved attendance records may carry only
    // their record id, so accept a unique matching time window as well.
    let owners = ranges.filter((range) => range.ids.has(event.id));
    if (!owners.length)
      owners = ranges.filter((r) => time >= r.start && time <= r.end);
    if (owners.length !== 1) {
      if (event.eventType.startsWith("break_")) incomplete = true;
      continue;
    }
    const owner = owners[0];
    if (event.eventType === "check_out") owner.checkOut ??= time;
    if (event.eventType === "check_in") owner.checkIn ??= time;
    if (event.eventType.startsWith("break_")) owner.punches.push(event);
  }

  const entries: ShiftBreakEntry[] = [];
  let attended = false;
  for (const range of ranges) {
    const { period, punches, checkIn, checkOut, end } = range;
    const checkedIn = checkIn !== null && checkIn <= now;
    if (!checkedIn && !punches.length) continue;
    attended ||= checkedIn;
    const uncertain =
      !checkedIn ||
      period.attendance.issues.some((issue) =>
        [
          "ambiguous_assignment",
          "multiple_movements",
          "partial_biometric_scan",
          "conflicting_sources",
          "recorded_absence_conflict",
          "overlapping_shifts",
        ].includes(issue),
      );
    if (uncertain) incomplete = true;
    punches.sort(
      (a, b) => Date.parse(a.eventTimeUtc) - Date.parse(b.eventTimeUtc),
    );
    let consumed = false;
    for (let i = 0; i < punches.length; i++) {
      const out = punches[i].eventType === "break_out" ? punches[i] : null;
      const returned = !out
        ? punches[i]
        : punches[i + 1]?.eventType === "break_in"
          ? punches[++i]
          : null;
      const first = Date.parse((out ?? returned!).eventTimeUtc);
      const last = returned ? Date.parse(returned.eventTimeUtc) : null;
      const valid =
        out &&
        checkedIn &&
        first >= checkIn &&
        (checkOut === null || (last ?? first) <= checkOut);
      const active =
        !!valid &&
        !returned &&
        i === punches.length - 1 &&
        checkOut === null &&
        now < end;
      const elapsed =
        valid && last !== null && last > first
          ? last - first
          : active
            ? now - first
            : null;
      if (elapsed === null) incomplete = true;
      // One scheduled allowance per period, even if the first outing was short.
      const allowedMinutes = consumed ? 0 : period.breakMinutes;
      consumed = true;
      const minutes = elapsed === null ? null : elapsed / minute;
      entries.push({
        periodId: period.id,
        outUtc: out?.eventTimeUtc ?? null,
        inUtc: returned?.eventTimeUtc ?? null,
        minutes,
        allowedMinutes,
        active,
        excessMinutes:
          minutes === null ? 0 : Math.max(0, minutes - allowedMinutes),
      });
    }
  }
  if (!attended && entries.length === 0) return null;
  if (incomplete) {
    for (const entry of entries) {
      if (entry.active) entry.minutes = null;
      entry.active = false;
      entry.excessMinutes = 0;
    }
    return { status: "incomplete", active: false, excessMinutes: 0, entries };
  }
  const excessMinutes = entries.reduce((sum, b) => sum + b.excessMinutes, 0);
  const active = entries.some((b) => b.active);
  return {
    entries,
    active,
    excessMinutes,
    status:
      excessMinutes > 0
        ? "excess"
        : active
          ? "out"
          : entries.length
            ? "back"
            : "unused",
  };
}
