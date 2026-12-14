import { addCalendarDays, sundayOf } from "../../../shared/weekly-schedule";
import { scopeFor, assertDay } from "./operations.service";
import { dayWorkers } from "./operations.repository";
import {
  evaluateWorkersForRange,
  type PolicyDayEvaluation,
} from "../policies/policy-evaluation";

export function reportRange(date: string, period: "today" | "week" | "month") {
  assertDay(date);
  const from =
    period === "today"
      ? date
      : period === "week"
        ? sundayOf(date)
        : date.slice(0, 7) + "-01";
  const to =
    period === "today"
      ? date
      : period === "week"
        ? addCalendarDays(from, 6)
        : new Date(Date.UTC(+date.slice(0, 4), +date.slice(5, 7), 0))
            .toISOString()
            .slice(0, 10);
  return { from, to };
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
  const first = ins.sort()[0] ?? null,
    last = outs.sort().at(-1) ?? null;
  const planned = r?.periods.some((p) => !p.excluded && !p.isTakeoverBackup);
  const status = !day
    ? "unknown"
    : day.officialAbsent
      ? first || last
        ? "conflict"
        : "absent"
      : first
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
  return {
    status,
    first,
    last,
    minutes: r?.actualMinutes ?? null,
    late: r?.lateMinutes ?? 0,
    early: r?.earlyMinutes ?? 0,
    extra: r?.overtimeMinutes ?? 0,
    breaks: r?.periods.reduce((s, p) => s + p.observedBreakMinutes, 0) ?? 0,
    review: !!r?.needsReview || status === "review" || status === "conflict",
    incomplete: !input?.biometricComplete,
  };
}
export async function attendanceReport(
  viewer: Parameters<typeof scopeFor>[0],
  date: string,
  period: Parameters<typeof reportRange>[1],
) {
  const { from, to } = reportRange(date, period);
  const scopes = new Map<string, Set<number> | undefined>();
  const union = new Set<number>();
  let unrestricted = false;
  for (let d = from; d <= to; d = addCalendarDays(d, 1)) {
    const ids = await scopeFor(viewer, d);
    if (ids === undefined) unrestricted = true;
    else ids.forEach((id) => union.add(id));
    scopes.set(d, ids === undefined ? undefined : new Set(ids));
  }
  const people = await dayWorkers(unrestricted ? undefined : [...union]);
  const data = await evaluateWorkersForRange(
    people.map((p) => p.id),
    from,
    to,
  );
  return {
    from,
    to,
    rows: [...scopes]
      .reverse()
      .flatMap(([date, allowed]) =>
        people
          .filter((p) => !allowed || allowed.has(p.id))
          .map(({ id, name, employeeId, department }) => ({
            id,
            name,
            employeeId,
            department,
            date,
            ...describeDay(data.get(id)?.get(date)),
          })),
      ),
  };
}
