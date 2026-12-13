/** Month cells are calendar dates. They must not move with the browser time zone. */
export function workerMonth(key: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) return null;
  const selected = new Date(key + "T00:00:00Z");
  if (!Number.isFinite(selected.getTime()) || selected.toISOString().slice(0, 10) !== key) return null;
  const first = new Date(selected);
  first.setUTCDate(1);
  const offset = first.getUTCDay();
  const last = new Date(first);
  last.setUTCMonth(last.getUTCMonth() + 1, 0);
  const adjacent = (step: number) => {
    const target = new Date(first);
    target.setUTCMonth(first.getUTCMonth() + step);
    return target.getUTCFullYear() > 0 && target.getUTCFullYear() < 10000
      ? target.toISOString().slice(0, 10)
      : undefined;
  };
  const days = last.getUTCDate();
  return {
    first,
    selected,
    fromDate: first.toISOString().slice(0, 10),
    toDate: last.toISOString().slice(0, 10),
    previous: adjacent(-1),
    next: adjacent(1),
    cells: Array.from({ length: Math.ceil((offset + days) / 7) * 7 }, (_, i) => {
      const day = i - offset + 1;
      return day > 0 && day <= days ? key.slice(0, 8) + String(day).padStart(2, "0") : null;
    }),
  };
}

function calendarKey(value: string | Date) {
  return (value instanceof Date ? value.toISOString() : value).slice(0, 10);
}

export function byWorkDate<T extends { status: string; workDate: string | Date; startTime: string }>(
  items: readonly T[],
  month: string,
) {
  const result = new Map<string, T[]>();
  for (const item of items) {
    if (item.status === "cancelled" || item.status === "transferred") continue;
    const date = calendarKey(item.workDate);
    if (date.slice(0, 7) !== month) continue;
    const periods = result.get(date) ?? [];
    periods.push(item);
    result.set(date, periods);
  }
  for (const periods of result.values()) periods.sort((a, b) => a.startTime.localeCompare(b.startTime));
  return result;
}
