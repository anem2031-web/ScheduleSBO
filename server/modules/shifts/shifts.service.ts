import type {
  ShiftsBoardInput,
  ShiftsBoardView,
  ShiftDayView,
  ShiftPeriodView,
  ShiftAttendanceView,
} from "../../../shared/shifts";
import { addCalendarDays } from "../../../shared/weekly-schedule";
import { operationalDate } from "../../../shared/operational-day";
import { getOperationalShiftsPage } from "../schedules/schedules.read-model";
import {
  listAttendanceForWorkers,
  readShiftsBiometricEvidence,
} from "../attendance/attendance.read-model";
import { readShiftsOvertime } from "../overtime/overtime.read-model";
import { hasPermission, ATTENDANCE_READ } from "../../shared/rbac";
import { matchShiftAttendance } from "./shift-attendance.rules";
import { evaluateWorkersForRange } from "../policies/policy-evaluation";
import { policyCalendarRest } from "../../../shared/policy-scheduling";
import { getEffectiveWorkerRestDaysByDate } from "../policies/policy-storage";

export type ShiftsActor = Parameters<typeof getOperationalShiftsPage>[0];
export class ShiftsAccessError extends Error {
  constructor() {
    super("اختر موقعًا وقسمًا ضمن نطاق حسابك.");
  }
}
const restCodes = new Set(["REST", "REST_DAY", "WEEKLY_REST"]),
  holidayCodes = new Set(["HOLIDAY", "PUBLIC_HOLIDAY"]);
const unknown = (issue: string): ShiftAttendanceView => ({
  status: "unavailable",
  source: null,
  checkInUtc: null,
  checkOutUtc: null,
  actualMinutes: null,
  lateMinutes: null,
  earlyMinutes: null,
  extraMinutes: null,
  issues: [issue],
  eventIds: [],
});
const dependencies = {
  board: getOperationalShiftsPage,
  attendance: listAttendanceForWorkers,
  biometric: readShiftsBiometricEvidence,
  overtime: readShiftsOvertime,
  now: () => Date.now(),
};

/** Integrates existing authorized read models; it never writes attendance, leave or overtime. */
export async function getShiftsBoard(
  actor: ShiftsActor,
  input: ShiftsBoardInput,
  deps = dependencies,
): Promise<ShiftsBoardView> {
  const board = await deps.board(actor, input.weekStart, input);
  const selectedCenter = input.center
    ? board.destinations.centers.find((center) =>
        [String(center.id), center.code, center.nameAr].includes(input.center!),
      )
    : undefined;
  if (input.center && !selectedCenter) throw new ShiftsAccessError();
  const allowedSiteIds = new Set(
    board.destinations.branchLocations
      .filter((link) => !selectedCenter || link.branchId === selectedCenter.id)
      .map((link) => link.locationId),
  );
  const filteredLocations = board.destinations.locations.filter((row) =>
    allowedSiteIds.has(row.id),
  );
  const allowedDepartmentIds = new Set(
    board.destinations.locationDepartments
      .filter(
        (link) =>
          allowedSiteIds.has(link.locationId) &&
          (!input.locationId || link.locationId === input.locationId),
      )
      .map((link) => link.departmentId),
  );
  const filteredDepartments = board.destinations.departments.filter((row) =>
    allowedDepartmentIds.has(row.id),
  );
  if (
    (input.locationId &&
      !filteredLocations.some((row) => row.id === input.locationId)) ||
    (input.departmentId &&
      !filteredDepartments.some((row) => row.id === input.departmentId))
  )
    throw new ShiftsAccessError();
  const ids = board.workers.map((worker) => worker.id),
    now = deps.now();
  const attendanceAllowed = hasPermission(actor, ATTENDANCE_READ),
    overtimeAllowed = hasPermission(actor, "overtime:read");
  let attendanceState: ShiftsBoardView["sources"]["attendance"] =
    attendanceAllowed ? "ready" : "restricted";
  let overtimeState: ShiftsBoardView["sources"]["overtime"] = overtimeAllowed
    ? "ready"
    : "restricted";
  const [records, biometric, overtimes] = await Promise.all([
    attendanceAllowed
      ? deps
          .attendance(
            ids,
            addCalendarDays(board.weekStart, -1),
            addCalendarDays(board.weekEnd, 1),
          )
          .catch(() => {
            attendanceState = "unavailable";
            return [];
          })
      : [],
    attendanceAllowed
      ? deps.biometric(
          ids,
          addCalendarDays(board.weekStart, -1),
          addCalendarDays(board.weekEnd, 1),
        )
      : Promise.resolve({
          state: "restricted" as const,
          items: [],
          linkedEmployeeIds: [],
        }),
    overtimeAllowed
      ? deps.overtime(actor, ids, board.weekStart, board.weekEnd).catch(() => {
          overtimeState = "unavailable";
          return [];
        })
      : [],
  ]);
  const linked = new Set(biometric.linkedEmployeeIds),
    counts = new Map<string, number>();
  const policyEvaluations = attendanceAllowed
    ? await evaluateWorkersForRange(ids, board.weekStart, board.weekEnd, now)
    : new Map();
  const selectedDates = Array.from({ length: 7 }, (_, i) =>
    addCalendarDays(board.weekStart, i),
  );
  const restVersions = new Map(
    await Promise.all(
      board.workers.map(async (worker) => {
        const dates = (
          worker as typeof worker & {
            weeklyRestDaysByDate?: Record<string, number | null>;
          }
        ).weeklyRestDaysByDate;
        return [
          worker.id,
          dates
            ? new Map(Object.entries(dates))
            : await getEffectiveWorkerRestDaysByDate(
                worker.id,
                selectedDates,
                worker.weeklyRestDay,
              ),
        ] as const;
      }),
    ),
  );
  for (const worker of board.workers)
    counts.set(worker.employeeId, (counts.get(worker.employeeId) ?? 0) + 1);
  const centerId = selectedCenter?.id;
  const assignmentVisible = (period: (typeof board.assignments)[number]) =>
    (!input.center || period.costCenterId === centerId) &&
    (!input.locationId || period.locationId === input.locationId) &&
    (!input.departmentId || period.departmentId === input.departmentId);
  return {
    weekStart: board.weekStart,
    weekEnd: board.weekEnd,
    totalWorkers: board.totalWorkers,
    offset: board.offset,
    limit: board.limit,
    filters: {
      centers: board.destinations.centers.map((row) => ({
        id: row.id,
        name: row.nameAr,
      })),
      locations: filteredLocations.map((row) => ({
        id: row.id,
        name: row.nameAr,
      })),
      departments: filteredDepartments.map((row) => ({
        id: row.id,
        name: row.nameAr,
      })),
    },
    workers: board.workers.map((worker) => {
      const workerPeriods = board.assignments.filter(
        (period) => period.workerId === worker.id,
      );
      const punches =
        attendanceAllowed && counts.get(worker.employeeId) === 1
          ? biometric.items.filter(
              (item) => item.employeeId === worker.employeeId,
            )
          : [];
      const attendanceRows = attendanceAllowed
        ? records.filter((row) => row.workerId === worker.id)
        : [];
      const match = matchShiftAttendance(
        board.weekStart,
        workerPeriods.map((period) => ({
          ...period,
          breakMinutes: period.breakMinutes ?? 0,
        })),
        punches,
        attendanceRows,
        {
          now,
          biometricComplete:
            biometric.state === "ready" && linked.has(worker.employeeId),
          biometricAvailable:
            biometric.state === "ready" || biometric.state === "partial",
          attendanceAvailable: attendanceState === "ready",
        },
      );
      const days: ShiftDayView[] = Array.from({ length: 7 }, (_, index) => {
        const date = addCalendarDays(board.weekStart, index),
          calendar = worker.calendar.find((item) => item.date === date);
        const evaluated = policyEvaluations.get(worker.id)?.get(date);
        const code = calendar?.code?.toUpperCase() ?? null;
        const allPeriods = board.assignments.filter(
          (period) => period.workerId === worker.id && period.workDate === date,
        );
        const inDateScope =
          actor.role !== "supervisor" ||
          worker.supervisors.some(
            (link) =>
              link.id === actor.id &&
              link.effectiveFrom <= date &&
              (!link.effectiveTo || link.effectiveTo >= date),
          );
        const movements =
          attendanceAllowed && inDateScope
            ? punches
                .filter((item) => operationalDate(item.eventTimeUtc) === date)
                .map(({ id, eventType, eventTimeUtc }) => ({
                  id,
                  eventType,
                  eventTimeUtc,
                }))
            : [];
        const recordedDayStates =
          attendanceAllowed && inDateScope
            ? attendanceRows
                .filter(
                  (row) =>
                    (row.attendanceDate instanceof Date
                      ? row.attendanceDate.toISOString().slice(0, 10)
                      : String(row.attendanceDate).slice(0, 10)) === date &&
                    row.checkInTime === null &&
                    row.checkOutTime === null &&
                    (row.status === "absent" || row.status === "excused"),
                )
                .map((row) => ({
                  id: row.id,
                  status: row.status as "absent" | "excused",
                }))
            : [];
        const periods: ShiftPeriodView[] = allPeriods
          .filter(assignmentVisible)
          .map((period) => ({
            id: period.id,
            supervisorId: period.supervisorId,
            supervisorName: period.supervisorName,
            startTime: period.startTime,
            endTime: period.endTime,
            breakMinutes:
              evaluated?.result.periods.find(
                (row: { id: number }) => row.id === period.id,
              )?.expectedBreakMinutes ??
              period.breakMinutes ??
              0,
            originalBreakMinutes: period.breakMinutes ?? 0,
            plannedMinutes:
              evaluated?.result.periods.find(
                (row: { id: number }) => row.id === period.id,
              )?.plannedMinutes ?? period.plannedMinutes,
            status: period.status,
            costCenterId: period.costCenterId,
            locationId: period.locationId,
            departmentId: period.departmentId,
            jobTitleId: period.jobTitleId,
            costCenter: period.costCenter,
            locationName: period.locationName,
            departmentName: period.departmentName,
            jobTitleName:
              period.jobTitleId === null ? null : period.jobTitleName,
            attendance: !attendanceAllowed
              ? unknown("attendance_restricted")
              : !inDateScope
                ? unknown("attendance_out_of_scope")
                : counts.get(worker.employeeId) !== 1
                  ? unknown("ambiguous_worker_identity")
                  : (evaluated?.result.periods.find(
                      (row: { id: number }) => row.id === period.id,
                    ) ??
                    match.periods.get(period.id) ??
                    unknown("unmatched_period")),
            overtime: inDateScope
              ? overtimes
                  .filter(
                    (item) =>
                      item.workerId === worker.id &&
                      item.assignmentId === period.id,
                  )
                  .map((item) => item.value)
              : [],
          }));
        for (const period of periods)
          if (
            attendanceAllowed &&
            inDateScope &&
            period.attendance.source === null &&
            period.attendance.status === "unavailable" &&
            (biometric.state === "ready" || biometric.state === "partial") &&
            !linked.has(worker.employeeId)
          )
            period.attendance.issues.push("biometric_worker_unlinked");
        if (recordedDayStates.some((row) => row.status === "absent"))
          for (const period of periods) {
            if (
              period.attendance.checkInUtc !== null ||
              period.attendance.checkOutUtc !== null
            ) {
              period.attendance.status = "needs_review";
              period.attendance.issues.push("recorded_absence_conflict");
              period.attendance.actualMinutes = null;
              period.attendance.lateMinutes = null;
              period.attendance.earlyMinutes = null;
              period.attendance.extraMinutes = null;
            }
          }
        let kind: ShiftDayView["kind"] =
          code === "WORKDAY_OVERRIDE"
            ? allPeriods.length
              ? "work"
              : "unplanned"
            : code
              ? restCodes.has(code)
                ? "weekly_rest"
                : holidayCodes.has(code)
                  ? "holiday"
                  : "leave"
              : policyCalendarRest(
                    date,
                    restVersions.get(worker.id)?.get(date),
                    code,
                  )
                ? "weekly_rest"
                : allPeriods.length
                  ? "work"
                  : "unplanned";
        return {
          date,
          kind,
          label:
            calendar?.label ??
            (kind === "weekly_rest"
              ? "راحة أسبوعية"
              : allPeriods.length && !periods.length
                ? "تكليف في جهة أخرى"
                : null),
          calendarCode: code,
          annualLeaveDay: calendar?.annualLeaveDay ?? null,
          periods,
          permissions: worker.permissions
            .filter((item) => item.workDate === date)
            .map(({ workDate, ...permission }) => permission),
          unmatchedPunches:
            attendanceAllowed && inDateScope
              ? (match.unmatchedByDate.get(date) ?? 0)
              : 0,
          ...(attendanceAllowed && inDateScope
            ? {
                movements: movements.slice(0, 100),
                movementCount: movements.length,
                recordedDayStates,
              }
            : {}),
        };
      });
      const periods = days.flatMap((day) => day.periods),
        actuals = periods
          .map((period) => period.attendance.actualMinutes)
          .filter((value): value is number => value !== null);
      return {
        id: worker.id,
        employeeId: worker.employeeId,
        name: worker.name,
        nameEn: worker.nameEn,
        nameUr: worker.nameUr,
        departmentName: worker.departmentName,
        jobTitleName: worker.jobTitleName,
        requiredDailyMinutes: worker.requiredDailyMinutes,
        plannedMinutes: periods.reduce(
          (sum, period) =>
            sum +
            (period.attendance.isTakeoverBackup ? 0 : period.plannedMinutes),
          0,
        ),
        actualMinutes: actuals.length
          ? actuals.reduce((sum, value) => sum + value, 0)
          : null,
        days,
      };
    }),
    sources: {
      biometric: biometric.state,
      attendance: attendanceState,
      overtime: overtimeState,
      ...("message" in biometric && biometric.message
        ? { biometricMessage: biometric.message }
        : {}),
    },
    updatedAtUtc: new Date(now).toISOString(),
  };
}
