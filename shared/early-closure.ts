import { operationalClockMinutes as clock } from "./operational-day";

export type ClosureShift = { startTime: string; endTime: string };
// Only a shift in progress when the center closes can have a shortened end.
export function plannedClosureMinutes(
  shift: ClosureShift,
  time?: string | null,
) {
  if (!time) return 0;
  const start = clock(shift.startTime),
    close = clock(time);
  let end = clock(shift.endTime);
  if (end <= start) end += 1440;
  return close > start && close < end ? end - close : 0;
}

/** Compute once per person and calendar month, before display filters. */
export function monthlyClosures(
  rows: readonly {
    workerId: number;
    date: string;
    name: string;
    employeeId: string;
    approved: number;
    closure: number | null;
    pending: boolean;
  }[],
) {
  const groups = new Map<
    string,
    {
      workerId: number;
      name: string;
      employeeId: string;
      month: string;
      approved: number;
      closure: number;
      pending: boolean;
    }
  >();
  for (const r of rows) {
    const month = r.date.slice(0, 7),
      key = r.workerId + "/" + month;
    const item = groups.get(key) ?? {
      workerId: r.workerId,
      name: r.name,
      employeeId: r.employeeId,
      month,
      approved: 0,
      closure: 0,
      pending: false,
    };
    item.approved += r.approved;
    item.closure += r.closure ?? 0;
    item.pending ||= r.pending;
    groups.set(key, item);
  }
  return [...groups.values()].map((r) => {
    const offset = Math.min(r.approved, r.closure);
    return { ...r, offset, net: r.approved - offset, paid: r.closure - offset };
  });
}
