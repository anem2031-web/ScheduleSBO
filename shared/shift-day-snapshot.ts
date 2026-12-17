/** Scheduling inputs only. Live punches, balances and labels change independently. */
type SnapshotSource = {
  id: number;
  supervisorId: number;
  startTime: string;
  endTime: string;
  status: string;
  breakMinutes?: number | null;
  originalBreakMinutes?: number;
  costCenterId?: number | null;
  locationId?: number | null;
  departmentId?: number | null;
  jobTitleId?: number | null;
};

export function shiftDaySnapshot(periods: readonly SnapshotSource[]) {
  return periods.map(p => ({
    id: p.id,
    supervisorId: p.supervisorId,
    startTime: p.startTime.slice(0, 5),
    endTime: p.endTime.slice(0, 5),
    breakMinutes: p.originalBreakMinutes ?? p.breakMinutes ?? 0,
    status: p.status,
    costCenterId: p.costCenterId ?? null,
    locationId: p.locationId ?? null,
    departmentId: p.departmentId ?? null,
    jobTitleId: p.jobTitleId ?? null,
  })).sort((a, b) => a.id - b.id);
}

export type ShiftDaySnapshot = ReturnType<typeof shiftDaySnapshot>;
export function sameShiftDay(before: ShiftDaySnapshot, after: ShiftDaySnapshot) {
  return JSON.stringify(shiftDaySnapshot(before)) === JSON.stringify(shiftDaySnapshot(after));
}
