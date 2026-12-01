import { isCalendarDate, sundayOf } from "@shared/weekly-schedule";

export interface WorkspaceEntry {
  workerId?: number;
  date?: string;
  weekStart?: string;
}

/** Optional navigation context only; server permissions remain authoritative. */
export function workspaceEntry(search: string): WorkspaceEntry {
  const params = new URLSearchParams(search);
  const single = (key: string) => params.getAll(key).length === 1 ? params.get(key) : null;
  const worker = single("workerId") ?? (params.has("workerId") ? null : single("worker"));
  const workerId = worker && /^\d+$/.test(worker) ? Number(worker) : NaN;
  const requestedDate = single("date");
  const requestedWeek = single("weekStart");
  const date = requestedDate && isCalendarDate(requestedDate) ? requestedDate : undefined;
  const week = requestedWeek && isCalendarDate(requestedWeek) ? requestedWeek : date;
  return {
    ...(Number.isSafeInteger(workerId) && workerId > 0 ? { workerId } : {}),
    ...(date ? { date } : {}),
    ...(week ? { weekStart: sundayOf(week) } : {}),
  };
}
