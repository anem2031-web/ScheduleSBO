import { operationalClockMinutes } from "@shared/operational-day";
import { getShiftBreakHistory } from "@shared/shift-break-history";
import { hasOperationalPunch, isOperationalPeriod } from "@shared/shifts";
import type {
  ShiftPeriodView,
  ShiftDayView,
  ShiftsBoardView,
  ShiftWeekView,
  ShiftsWorkerView,
} from "@shared/shifts";

export const balanceTime = (value?: number | null) => {
  if (value == null || !Number.isFinite(value)) return "—";
  const mins = Math.round(Math.max(0, value));
  return (
    String(Math.floor(mins / 60)).padStart(2, "0") +
    ":" +
    String(mins % 60).padStart(2, "0")
  );
};

export function weekProgress(week?: ShiftWeekView) {
  if (!week || week.mode === "daily" || week.targetMinutes <= 0) return null;
  const op = week.operational;
  const credited = op ? op.creditedMinutes : week.creditedMinutes;
  if (
    credited == null ||
    (op ? op.partial && !credited : week.status === "unavailable")
  )
    return null;
  const percent = (100 * credited) / week.targetMinutes;
  const pending = op
    ? op.partial || op.reviewDays > 0
    : week.status === "partial";
  return {
    percent: Math.min(percent, 100),
    tone: pending
      ? "partial"
      : percent > 100
        ? "over"
        : percent >= 90 && percent < 100
          ? "near"
          : "normal",
  };
}

// Use the full clock span, including the paid break, excluding gaps between shifts.
export function plannedSpan(
  period: Pick<ShiftPeriodView, "startTime" | "endTime">,
) {
  const start = operationalClockMinutes(period.startTime);
  const end = operationalClockMinutes(period.endTime);
  return (end - start + 1440) % 1440;
}

/** A displayed day or week excludes hidden sites and counts paid breaks once. */
export function rosterTotals(
  workers: readonly Pick<ShiftsWorkerView, "days">[],
  date?: string,
) {
  let planned = 0;
  let recorded: number | null = null;
  for (const worker of workers) {
    for (const day of worker.days) {
      if (date && day.date !== date) continue;
      for (const period of day.periods) {
        if (period.attendance.isTakeoverBackup) continue;
        planned += plannedSpan(period);
        if (period.attendance.actualMinutes != null)
          recorded = (recorded ?? 0) + period.attendance.actualMinutes;
      }
    }
  }
  return { planned, recorded };
}

export function remainingShift(
  period: ShiftPeriodView,
  date: string,
  now: number,
) {
  const a = period.attendance;
  if (
    !a.checkInUtc ||
    a.checkOutUtc ||
    a.status === "unavailable" ||
    a.issues.includes("recorded_absence_conflict")
  )
    return null;
  const start =
    Date.parse(date + "T00:00:00+03:00") +
    operationalClockMinutes(period.startTime) * 60_000;
  const length = plannedSpan(period);
  const end = start + length * 60_000;
  if (
    !length ||
    now < start ||
    now >= end ||
    !(Date.parse(a.checkInUtc) <= now)
  )
    return null;
  return {
    minutes: Math.ceil((end - now) / 60000),
    percent: ((now - start) / (end - start)) * 100,
  };
}

export const categories = [
  "all",
  "present",
  "late",
  "absent",
  "break",
  "todo",
] as const;
export type SummaryFilter = (typeof categories)[number];
export type Sources = ShiftsBoardView["sources"];

// Never pair the morning's punch with the evening's exit (or the reverse).
export function latestPunchPair(day: ShiftDayView, now: number) {
  const last = day.periods
    .map((p) => p.attendance)
    .filter((a) => a.checkInUtc && Date.parse(a.checkInUtc) <= now)
    .sort((a, b) => Date.parse(b.checkInUtc!) - Date.parse(a.checkInUtc!))[0];
  const out = last?.checkOutUtc;
  return {
    first: last?.checkInUtc ?? null,
    last: out && Date.parse(out) <= now ? out : null,
  };
}

export function facts(day: ShiftDayView, sources: Sources, now: number) {
  const observed = sources.attendance !== "restricted";
  const real = (value?: string | null) => !!value && Date.parse(value) <= now;
  const checkedIn =
    observed && day.periods.some((p) => real(p.attendance.checkInUtc));
  // Any linked punch on an approved workday counts once for the roster.
  // It is not an entry time or evidence that the worker is still on site.
  const punched =
    observed &&
    (sources.biometric === "ready" || sources.biometric === "partial") &&
    hasOperationalPunch(day, now);
  const present =
    checkedIn ||
    (punched &&
      ((day.kind === "work" && day.periods.some(isOperationalPeriod)) ||
        day.movements?.some(
          (m) => m.eventType === "check_in" && real(m.eventTimeUtc),
        ) === true));
  const recordedAbsent =
    observed &&
    day.recordedDayStates?.some((r) => r.status === "absent") === true;
  const late =
    observed && !recordedAbsent &&
    (day.displayLate != null ? day.displayLate > 0 : day.periods.some((p) => {
      const a = p.attendance;
      if (a.checkInUtc && !real(a.checkInUtc)) return false;
      if (a.lateMinutes != null) return a.lateMinutes > 0;
      // Open periods may not yet have a final lateness value.
      if (a.status !== "active" || !a.checkInUtc) return false;
      const start =
        Date.parse(day.date + "T00:00:00+03:00") +
        operationalClockMinutes(p.startTime) * 60_000;
      return Date.parse(a.checkInUtc) - start >= 60_000;
    }));
  const pause = observed ? getShiftBreakHistory(day, sources, now) : null;
  const review =
    observed &&
    (day.unmatchedPunches > 0 ||
      (present && (!checkedIn || recordedAbsent)) ||
      day.periods.some(
        (p) =>
          ["incomplete", "needs_review"].includes(p.attendance.status) ||
          (!!p.attendance.checkInUtc && !real(p.attendance.checkInUtc)) ||
          (!!p.attendance.checkOutUtc && !real(p.attendance.checkOutUtc)),
      ) ||
      day.movements?.some((m) => !real(m.eventTimeUtc)) === true ||
      pause?.status === "incomplete");
  const out = !!pause?.active;
  const closed =
    checkedIn &&
    day.periods.some((p) => real(p.attendance.checkOutUtc)) &&
    !day.periods.some(
      (p) => real(p.attendance.checkInUtc) && !real(p.attendance.checkOutUtc),
    );
  return {
    present,
    late,
    absent: recordedAbsent && !present,
    break: out,
    review,
    closed,
    pause,
  };
}
export function summaryRows(
  workers: ShiftsWorkerView[],
  date: string,
  sources: Sources,
  now: number,
  tasks: ReadonlySet<number>,
) {
  return workers.map((worker) => {
    const day = worker.days.find((d) => d.date === date);
    const summary = day ? facts(day, sources, now) : undefined;
    return {
      worker,
      day,
      flags: {
        all: true,
        present: !!summary?.present,
        late: !!summary?.late,
        absent: !!summary?.absent,
        break: !!summary?.break,
        todo: tasks.has(worker.id),
      },
    };
  });
}

export function safeCSV(rows: (string | number)[][]) {
  return (
    "\uFEFF" +
    rows
      .map((row) =>
        row
          .map((value) => {
            const s = String(value);
            return (
              '"' +
              (/^\s*[=+@-]/.test(s) ? "'" : "") +
              s.replaceAll('"', '""') +
              '"'
            );
          })
          .join(","),
      )
      .join("\r\n")
  );
}
