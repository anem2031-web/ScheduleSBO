import { DEFAULT_POLICY_RULES, countedDifference, minutePrecision } from "../../../shared/work-policy";
import type { PolicyDayEvaluation } from "../policies/policy-evaluation";
import { shiftBounds } from "../shifts/shift-attendance.rules";

// Provisional arrival indicators are for display only. The settlement engine
// still requires a completed period and applies the grace once per day.
export function displayLateness(day?: PolicyDayEvaluation) {
  const settled = { displayLate: day?.result.lateMinutes ?? 0, provisionalLate: false };
  if (!day || day.officialAbsent) return { ...settled, displayLate: 0 };
  let open = 0;
  for (const p of day.result.periods) {
    if (p.status !== "active" || !p.checkInUtc || p.checkOutUtc ||
        p.excluded || p.isTakeoverBackup || p.lateMinutes != null) continue;
    const entry = Date.parse(p.checkInUtc);
    if (!(entry <= (day.input.now ?? Infinity))) continue;
    const { start } = shiftBounds(day.input.workDate, p);
    open += Math.max(0, (entry - start) / 60_000);
  }
  if (!open) return settled;
  const displayLate = countedDifference(
    minutePrecision((day.result.observedLateMinutes ?? 0) + open),
    day.input.rules?.lateGraceMinutes ?? DEFAULT_POLICY_RULES.lateGraceMinutes,
  );
  return { displayLate, provisionalLate: displayLate > settled.displayLate };
}

export function describeDay(day?: PolicyDayEvaluation) {
  const input = day?.input,
    r = day?.result;
  const ins: string[] = [],
    outs: string[] = [];
  for (const p of input?.punches ?? []) {
    if (p.eventType === "check_in") ins.push(p.eventTimeUtc);
    if (p.eventType === "check_out") outs.push(p.eventTimeUtc);
  }
  for (const p of input?.records ?? []) {
    if (p.checkInTime) ins.push(new Date(p.checkInTime).toISOString());
    if (p.checkOutTime) outs.push(new Date(p.checkOutTime).toISOString());
  }
  for (const p of r?.periods ?? []) {
    if (p.checkInUtc) ins.push(p.checkInUtc);
    if (p.checkOutUtc) outs.push(p.checkOutUtc);
  }
  const now = input?.now ?? Infinity;
  const valid = (times: string[]) => times
    .filter(t => Date.parse(t) <= now)
    .sort((a, b) => Date.parse(a) - Date.parse(b));
  const first = valid(ins)[0] ?? null,
    last = valid(outs).at(-1) ?? null;
  const planned = r?.periods.some((p) => !p.excluded && !p.isTakeoverBackup);
  // A linked movement on an approved workday is operational presence only.
  // Do not turn a break/exit into an entry time or credit any worked minutes.
  const approvedMovement = !input?.restDay && !input?.fullDayLeave &&
    input?.biometricAvailable !== false &&
    input?.punches.some(p => Date.parse(p.eventTimeUtc) <= now) &&
    r?.periods.some(p => !p.excluded && !p.isTakeoverBackup &&
      input.periods?.some(slot => slot.id === p.id && slot.approvedSchedule));
  const status = !day
    ? "unknown"
    : day.officialAbsent
      ? first || last || approvedMovement
        ? "conflict"
        : "absent"
      : first || approvedMovement
        ? "present"
        : last
          ? "review"
          : input?.fullDayLeave
            ? "leave"
            : input?.restDay
              ? "rest"
              : !planned
                ? "off"
                : r?.missingAttendance
                  ? "review"
                  : "waiting";
  const weekly=day?.ledger?.overtime?.mode==="weekly" && !input?.restDay && !input?.fullDayLeave;
  return {
    status,
    ...displayLateness(day),
    first,
    last,
    minutes: r?.actualMinutes ?? null,
    includingPaidBreaks: r?.actualMinutes == null ? null :
      r.actualMinutes + r.periods.reduce((sum, p) =>
        sum + (p.excluded || p.actualMinutes == null ? 0 : p.paidBreakMinutes ?? 0), 0),
    late: r?.lateMinutes ?? 0,
    observedLate: r?.observedLateMinutes ?? null,
    excludedMakeup: r?.actualMinutes == null ? null :
      r.periods.reduce((sum, p) => sum + (p.excludedMakeupMinutes ?? 0), 0),
    early: r?.earlyMinutes ?? 0,
    closure: r?.periods.reduce((sum,p)=>sum+(p.closureMinutes??0),0) ?? 0,
    weekly,
    extra: weekly ? null : r?.overtimeMinutes ?? 0,
    breaks: r?.periods.reduce((s, p) => s + p.observedBreakMinutes, 0) ?? 0,
    review: !!r?.needsReview || !!r?.unmatchedPunches ||
      (status === "present" && (!first || !r?.periods.some(p => p.checkInUtc))) ||
      status === "review" || status === "conflict",
    incomplete: !input?.biometricComplete,
    pendingEvidence: !input?.biometricComplete || r?.actualMinutes == null ||
      !!r.missingAttendance || status==="conflict" || !!r.unmatchedPunches ||
      r.periods.some(p=>!p.excluded && !p.isTakeoverBackup && p.status!=="completed"),
  };
}
