import { operationalClockMinutes } from "./operational-day";

/** Read-only operational view. Scheduled times and observed attendance stay separate. */
export type ShiftAttendanceStatus =
  | "scheduled" | "active" | "completed" | "incomplete"
  | "needs_review" | "unavailable" | "not_recorded";

export interface ShiftAttendanceView {
  status: ShiftAttendanceStatus;
  source: "biometric" | "attendance" | null;
  checkInUtc: string | null;
  checkOutUtc: string | null;
  actualMinutes: number | null;
  lateMinutes: number | null;
  excludedMakeupMinutes?: number;
  earlyMinutes: number | null;
  closureMinutes?: number;
  extraMinutes: number | null;
  /** Machine-readable issues; they never imply an approved absence or attendance decision. */
  issues: string[];
  /** References to observed source movements/records, limited to the authorized worker. */
  eventIds?: string[];
  excluded?: boolean;
  isTakeoverBackup?: boolean;
  takeoverState?: null | "awaiting_morning_checkout" | "released_with_remaining" | "cancel_recommended";
  regularQuotaMinutes?: number;
  observedBreakMinutes?: number;
  breakExcessMinutes?: number;
  breakWorkCandidateMinutes?: number;
}

export interface ShiftOvertimeView {
  id: number;
  workedBreak?: boolean;
  kind: "planned" | "actual";
  status: "pending_supervisor" | "pending_hr" | "approved" | "rejected" | "reopened" | "pending";
  requestedMinutes: number;
  approvedMinutes: number | null;
}

export interface ShiftPermissionView {
  id: number;
  startTime: string;
  endTime: string;
  mode: "excused" | "make_up" | "departure" | null;
  minutes: number;
}

export interface ShiftMovementView {
  id: string;
  eventType: "check_in" | "check_out" | "break_out" | "break_in" | "overtime_in" | "overtime_out";
  eventTimeUtc: string;
}

export interface ShiftPeriodView {
  id: number;
  supervisorId: number;
  supervisorName: string;
  startTime: string;
  endTime: string;
  breakMinutes: number;
  originalBreakMinutes?: number;
  plannedMinutes: number;
  status: string;
  costCenterId: number | null;
  locationId: number | null;
  departmentId: number | null;
  jobTitleId: number | null;
  costCenter: string;
  locationName: string;
  departmentName: string;
  jobTitleName: string | null;
  attendance: ShiftAttendanceView;
  overtime: ShiftOvertimeView[];
}

/** Full clock span includes paid breaks, without gaps between periods. */
export function plannedSpan(period: Pick<ShiftPeriodView, "startTime" | "endTime">) {
  const start = operationalClockMinutes(period.startTime);
  const end = operationalClockMinutes(period.endTime);
  return (end - start + 1440) % 1440;
}

export interface ShiftDayView {
  inactive?: boolean;
  date: string;
  kind: "work" | "weekly_rest" | "leave" | "holiday" | "unplanned";
  label: string | null;
  calendarCode: string | null;
  annualLeaveDay: number | null;
  periods: ShiftPeriodView[];
  /** Whole workday vs dated card, for display only. Never an overtime decision. */
  plannedDifferenceMinutes?: number;
  permissions: ShiftPermissionView[];
  unmatchedPunches: number;
  /** Display only. Never used for overtime or settlement. */
  displayLate?: number;
  provisionalLate?: boolean;
  /** Original observations for reviewing days without a planned period. */
  movements?: ShiftMovementView[];
  movementCount?: number;
  /** Only true for a unique linked worker inside the authorized date range. */
  biometricLinked?: boolean;
  /** Official day-level records; these must not be inferred from missing movements. */
  recordedDayStates?: { id: number; status: "absent" | "excused" }[];
}

/** Roster display only. Planned shifts do not become approved attendance. */
export function isOperationalPeriod(period: ShiftPeriodView): boolean {
  return (
    (period.status === "confirmed" || period.status === "completed" || period.status === "planned") &&
    !period.attendance.excluded &&
    !period.attendance.isTakeoverBackup
  );
}

/** Movements are already attributed to a single Riyadh work date by the board. */
export function hasOperationalPunch(day: ShiftDayView, now: number): boolean {
  return day.biometricLinked !== false &&
    !!day.movements?.some((m) => Date.parse(m.eventTimeUtc) <= now);
}

/** Schedule progress only. These hours are never attendance or overtime evidence. */
export interface ShiftOperationalBalance {
  /** At least one counted shift is awaiting schedule approval. */
  provisional?: boolean;
  attendedDays: number;
  scheduledDays: number;
  creditedMinutes: number;
  remainingMinutes: number;
  remainingScheduledMinutes: number;
  reviewDays: number;
  /** The source scan or the policy evaluation is still incomplete. */
  partial: boolean;
}

/** A read-only snapshot. Minutes include paid breaks once, never rest-day work. */
export interface ShiftWeekView {
  mode: "daily" | "weekly";
  targetMinutes: number;
  operational?: ShiftOperationalBalance;
  /** Scheduled ordinary time. Leave and compensatory credits are separate. */
  plannedMinutes: number;
  plannedExtraMinutes: number | null;
  creditedMinutes: number | null;
  actualMinutes: number | null;
  leaveMinutes: number | null;
  compensationMinutes: number | null;
  remainingMinutes: number | null;
  extraMinutes: number | null;
  lateMinutes: number | null;
  /** A closed snapshot is not an overtime approval. Partial totals are provisional. */
  status: "partial" | "live" | "closed" | "unavailable";
  asOfUtc: string;
}

export interface ShiftsWorkerView {
  id: number;
  employeeId: string;
  name: string;
  nameEn?: string | null;
  nameUr?: string | null;
  /** For display only. Edit access still comes from the signed-in account. */
  rosterSupervisor?: boolean;
  /** Home department and job on the card, independent of the displayed language. */
  rosterGroup?: "management" | "restaurant" | "other";
  departmentName: string;
  jobTitleName: string;
  requiredDailyMinutes: number | null;
  weekly?: ShiftWeekView;
  /** Plan-only export uses the same authorization as the weekly balance. */
  scheduleTargetMinutes?: number;
  plannedMinutes: number;
  actualMinutes: number | null;
  days: ShiftDayView[];
}

export const SHIFTS_PAGE_SIZE = 15;

export interface ShiftsBoardInput {
  weekStart: string;
  language?: "ar" | "en" | "ur";
  center?: string;
  locationId?: number;
  departmentId?: number;
  search?: string;
  offset?: number;
  limit?: number;
}

export interface ShiftsBoardView {
  temporaryPunchEdit?: boolean;
  /** Ordered, scoped row fingerprints for incremental UI refreshes. */
  rowKeys?: string[];
  weekStart: string;
  weekEnd: string;
  totalWorkers: number;
  offset: number;
  limit: number;
  filters: {
    centers: { id: number; name: string }[];
    locations: { id: number; name: string }[];
    departments: { id: number; name: string }[];
  };
  workers: ShiftsWorkerView[];
  sources: {
    pending?: boolean;
    checkedAtUtc?: string;
    biometric: "ready" | "not_configured" | "unavailable" | "partial" | "restricted";
    attendance: "ready" | "restricted" | "unavailable";
    overtime: "ready" | "restricted" | "unavailable";
    biometricMessage?: string;
    policyUnavailable?: boolean;
  };
  updatedAtUtc: string;
}

/** The server recomputes membership. Never keep rows missing from its current page. */
export function mergeShiftChanges(previous: ShiftsBoardView, changes: ShiftsBoardView): ShiftsBoardView {
  const byKey = new Map(previous.rowKeys?.map((key, i) => [key, previous.workers[i]]));
  let index = 0;
  if (!changes.rowKeys) return changes;
  const workers = changes.rowKeys.map(key => {
    const existing = byKey.get(key);
    if (existing) return existing;
    const worker = changes.workers[index++];
    if (!worker) throw new Error("Incomplete shifts refresh");
    return worker;
  });
  if (index !== changes.workers.length) throw new Error("Unexpected shifts refresh");
  return { ...changes, workers };
}
