import type { ShiftAttendanceView } from "../../../shared/shifts";
import {
  operationalClockMinutes,
  operationalDate,
} from "../../../shared/operational-day";

export type PlannedShift = {
  id: number;
  startTime: string;
  endTime: string;
  breakMinutes: number;
  workDate?: string;
};
export type ObservedPunch = {
  id: string;
  eventTimeUtc: string;
  eventType:
    | "check_in"
    | "check_out"
    | "break_out"
    | "break_in"
    | "overtime_in"
    | "overtime_out";
};
export type RecordedAttendance = {
  id: number;
  checkInTime: Date | string | null;
  checkOutTime: Date | string | null;
  attendanceDate?: Date | string;
  status?: string;
};
export function shiftBounds(
  date: string,
  period: Pick<PlannedShift, "startTime" | "endTime">,
) {
  const base = Date.parse(`${date}T00:00:00+03:00`);
  const start = base + operationalClockMinutes(period.startTime) * 60_000;
  let end = base + operationalClockMinutes(period.endTime) * 60_000;
  if (end <= start) end += 86_400_000;
  return { start, end };
}
const empty = (
  status: ShiftAttendanceView["status"],
  issues: string[] = [],
): ShiftAttendanceView => ({
  status,
  source: null,
  checkInUtc: null,
  checkOutUtc: null,
  actualMinutes: null,
  lateMinutes: null,
  earlyMinutes: null,
  extraMinutes: null,
  issues,
  eventIds: [],
});
const stamp = (time: Date | string | null) =>
  time === null || !Number.isFinite(new Date(time).getTime())
    ? null
    : new Date(time).toISOString();

/** Conservative read-only matching. A movement/record is attributed to at most one period. */
export function matchShiftAttendance(
  date: string,
  periods: PlannedShift[],
  punches: ObservedPunch[],
  records: RecordedAttendance[],
  options: {
    now?: number;
    biometricComplete: boolean;
    biometricAvailable: boolean;
    attendanceAvailable: boolean;
  },
) {
  const now = options.now ?? Date.now(),
    ranges = periods.map((period) => ({
      ...period,
      ...shiftBounds(period.workDate ?? date, period),
    }));
  const byId = new Map<number, ShiftAttendanceView>();
  const grouped = new Map<number, ObservedPunch[]>();
  const recordGroups = new Map<number, RecordedAttendance[]>();
  const ambiguous = new Set<number>();
  let unmatched = 0;
  const seen = new Set<string>(),
    unmatchedByDate = new Map<string, number>();
  const unmatchedAt = (time: string) => {
    const date = operationalDate(time);
    unmatchedByDate.set(date, (unmatchedByDate.get(date) ?? 0) + 1);
  };
  const candidates = (t: number, type: "entry" | "exit") =>
    ranges.filter((p) =>
      type === "entry"
        ? t >= p.start - 120 * 60_000 && t < p.end
        : t > p.start && t <= p.end + 120 * 60_000,
    );
  for (const punch of [...punches].sort(
    (a, b) => Date.parse(a.eventTimeUtc) - Date.parse(b.eventTimeUtc),
  )) {
    if (seen.has(punch.id)) continue;
    seen.add(punch.id);
    const time = Date.parse(punch.eventTimeUtc);
    if (!Number.isFinite(time)) {
      unmatched++;
      continue;
    }
    const eligible =
      punch.eventType === "check_in" || punch.eventType === "overtime_in"
        ? candidates(time, "entry")
        : punch.eventType === "check_out" || punch.eventType === "overtime_out"
          ? candidates(time, "exit")
          : ranges.filter((p) => time >= p.start && time <= p.end);
    if (eligible.length !== 1) {
      eligible.forEach((p) => ambiguous.add(p.id));
      unmatched++;
      unmatchedAt(punch.eventTimeUtc);
      continue;
    }
    const bucket = grouped.get(eligible[0].id) ?? [];
    bucket.push(punch);
    grouped.set(eligible[0].id, bucket);
  }
  for (const record of records) {
    if (
      record.checkInTime === null &&
      record.checkOutTime === null &&
      (record.status === "absent" || record.status === "excused")
    )
      continue;
    const start = record.checkInTime
        ? new Date(record.checkInTime).getTime()
        : null,
      end = record.checkOutTime
        ? new Date(record.checkOutTime).getTime()
        : null;
    const eligible = ranges.filter(
      (p) =>
        (start === null ||
          candidates(start, "entry").some((v) => v.id === p.id)) &&
        (end === null || candidates(end, "exit").some((v) => v.id === p.id)),
    );
    if (eligible.length !== 1 || (start === null && end === null)) {
      const recordDay =
        record.attendanceDate instanceof Date
          ? record.attendanceDate.toISOString().slice(0, 10)
          : (record.attendanceDate?.slice(0, 10) ?? date);
      const touched =
        start === null && end === null
          ? ranges.filter((p) => (p.workDate ?? date) === recordDay)
          : eligible.length
            ? eligible
            : ranges.filter(
                (p) =>
                  start !== null &&
                  end !== null &&
                  start < p.end &&
                  end > p.start,
              );
      touched.forEach((p) => ambiguous.add(p.id));
      continue;
    }
    const bucket = recordGroups.get(eligible[0].id) ?? [];
    bucket.push(record);
    recordGroups.set(eligible[0].id, bucket);
  }
  for (const period of ranges) {
    const events = grouped.get(period.id) ?? [],
      rows = recordGroups.get(period.id) ?? [];
    const issues: string[] = [];
    if (ambiguous.has(period.id) || rows.length > 1) {
      byId.set(period.id, empty("needs_review", ["ambiguous_assignment"]));
      continue;
    }
    const ins = events.filter((e) => e.eventType === "check_in"),
      outs = events.filter((e) => e.eventType === "check_out");
    if (
      events.some(
        (e) => e.eventType === "overtime_in" || e.eventType === "overtime_out",
      )
    )
      issues.push("overtime_movements_require_review");
    if (ins.length > 1 || outs.length > 1) {
      byId.set(period.id, {
        ...empty("needs_review", ["multiple_movements"]),
        source: "biometric",
        eventIds: events.map((e) => e.id),
      });
      continue;
    }
    const row = rows[0];
    let start = row ? stamp(row.checkInTime) : (ins[0]?.eventTimeUtc ?? null),
      end = row ? stamp(row.checkOutTime) : (outs[0]?.eventTimeUtc ?? null);
    const source = row ? "attendance" : events.length ? "biometric" : null;
    if (
      row &&
      ((ins[0] &&
        start &&
        Date.parse(ins[0].eventTimeUtc) !== Date.parse(start)) ||
        (outs[0] &&
          end &&
          Date.parse(outs[0].eventTimeUtc) !== Date.parse(end)))
    )
      issues.push("conflicting_sources");
    if (!row && !options.biometricComplete && events.length)
      issues.push("partial_biometric_scan");
    let breakStart: number | null = null,
      breakMinutes = 0,
      breakInvalid = false;
    for (const event of events.filter(
      (e) => e.eventType === "break_out" || e.eventType === "break_in",
    )) {
      const time = Date.parse(event.eventTimeUtc);
      if (
        !start ||
        time < Date.parse(start) ||
        (end && time > Date.parse(end))
      ) {
        breakInvalid = true;
        continue;
      }
      if (event.eventType === "break_out") {
        if (breakStart !== null) breakInvalid = true;
        breakStart = time;
      } else {
        if (breakStart === null) breakInvalid = true;
        else {
          breakMinutes += (time - breakStart) / 60_000;
          breakStart = null;
        }
      }
    }
    if (breakStart !== null || breakInvalid)
      issues.push("incomplete_break_movements");
    if (start && end && Date.parse(end) <= Date.parse(start))
      issues.push("invalid_movement_order");
    if (
      (start && Date.parse(start) > now) ||
      (end && Date.parse(end) > now) ||
      events.some((event) => Date.parse(event.eventTimeUtc) > now)
    )
      issues.push("future_movement");
    const complete = !!start && !!end && issues.length === 0;
    const view: ShiftAttendanceView = {
      ...empty("scheduled"),
      source,
      checkInUtc: start,
      checkOutUtc: end,
      issues,
      eventIds: row ? [`attendance:${row.id}`] : events.map((e) => e.id),
    };
    if (issues.length)
      view.status = issues.includes("partial_biometric_scan")
        ? "incomplete"
        : "needs_review";
    else if (complete) {
      view.status = "completed";
      view.actualMinutes = Math.max(
        0,
        Math.floor(
          (Date.parse(end!) - Date.parse(start!)) / 60_000 - breakMinutes,
        ),
      );
      view.lateMinutes = Math.max(
        0,
        Math.floor((Date.parse(start!) - period.start) / 60_000),
      );
      view.earlyMinutes = Math.max(
        0,
        Math.floor((period.end - Date.parse(end!)) / 60_000),
      );
      view.extraMinutes = Math.max(
        0,
        Math.floor((Date.parse(end!) - period.end) / 60_000),
      );
    } else if (start || end)
      view.status =
        start && !end && now >= Date.parse(start) && now < period.end
          ? "active"
          : "incomplete";
    else if (now < period.start) view.status = "scheduled";
    else if (!options.biometricAvailable && !options.attendanceAvailable)
      view.status = "unavailable";
    else if (now < period.end)
      view.status = options.biometricComplete ? "not_recorded" : "unavailable";
    else
      view.status = options.biometricComplete ? "not_recorded" : "unavailable";
    byId.set(period.id, view);
  }
  return { periods: byId, unmatchedPunches: unmatched, unmatchedByDate };
}
