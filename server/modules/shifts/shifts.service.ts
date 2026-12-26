import type {
  ShiftsBoardInput,
  ShiftsBoardView,
  ShiftDayView,
  ShiftPeriodView,
  ShiftAttendanceView,
} from "../../../shared/shifts";
import { addCalendarDays } from "../../../shared/weekly-schedule";
import { plannedSpan } from "../../../shared/shifts";
import { operationalDate } from "../../../shared/operational-day";
import { rosterLabels } from "./roster-labels";
import { createHash } from "node:crypto";
import { getOperationalShiftsPage } from "../schedules/schedules.read-model";
import {
  listAttendanceForWorkers,
  type ShiftsBiometricEvidence,
} from "../attendance/attendance.read-model";
import { cachedShiftPunches } from "../attendance/shift-punch-cache";
import { displayLateness } from "../operations/attendance-day";
import { readShiftsOvertime } from "../overtime/overtime.read-model";
import {
  hasPermission,
  ATTENDANCE_READ,
  SCHEDULE_READ,
  SCHEDULE_EXPORT,
  isCostCenterAllowed,
} from "../../shared/rbac";
import { matchShiftAttendance } from "./shift-attendance.rules";
import {
  evaluateWorkersForRange,
  type PolicyDayEvaluation,
} from "../policies/policy-evaluation";
import { readShiftBreakCredits, shiftWeek } from "./shift-week";
import { policyCalendarRest } from "../../../shared/policy-scheduling";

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
  biometric: cachedShiftPunches,
  overtime: readShiftsOvertime,
  now: () => Date.now(),
};

// Bound optional database reads independently of the authorized schedule.
async function readSource<T>(
  name: string,
  read: () => Promise<T>,
  timeoutMs = 9_000,
): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      read(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("timeout")), timeoutMs);
      }),
    ]);
  } catch {
    console.warn("[shifts.board] source unavailable", name);
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

/** Publish the authorized plan first and reuse its exact snapshot for enrichment. */
export async function* progressiveShiftsBoard(
  actor: ShiftsActor, input: ShiftsBoardInput, deps = dependencies,
) {
  const board = await deps.board(actor, input.weekStart, input);
  const sameSnapshot = { ...deps, board: async () => board };
  if (board.workers.length && (hasPermission(actor, ATTENDANCE_READ) || hasPermission(actor, "overtime:read"))) {
    yield await getShiftsBoard(actor, input, sameSnapshot, true);
  }
  yield await getShiftsBoard(actor, input, sameSnapshot);
}

/** A full week, in board order. Never send the attendance model to the renderer. */
export async function getRosterExport(
  actor: ShiftsActor,
  input: Pick<ShiftsBoardInput, "weekStart" | "language">,
  deps = dependencies,
) {
  if (!hasPermission(actor, SCHEDULE_READ) || !hasPermission(actor, SCHEDULE_EXPORT))
    throw new ShiftsAccessError();
  const { weekStart, language } = input;
  const board = await getShiftsBoard(actor, { weekStart, language }, deps, "export");
  if (board.workers.length !== board.totalWorkers)
    throw new Error("Incomplete weekly roster");
  return {
    weekStart, weekEnd: board.weekEnd,
    workers: board.workers.map(w => ({
      id: w.id, employeeId: w.employeeId, name: w.name, nameEn: w.nameEn, nameUr: w.nameUr,
      jobTitleName: w.jobTitleName, departmentName: w.departmentName,
      rosterSupervisor: w.rosterSupervisor, rosterGroup: w.rosterGroup, targetMinutes: w.scheduleTargetMinutes,
      days: w.days.map(d => ({
        date: d.date, kind: d.kind, label: d.label, calendarCode: d.calendarCode,
        annualLeaveDay: d.annualLeaveDay, inactive: d.inactive,
        plannedDifferenceMinutes: d.plannedDifferenceMinutes,
        periods: d.periods.map(p => ({
          startTime: p.startTime, endTime: p.endTime,
          backup: !!p.attendance.isTakeoverBackup, draft: p.status === "planned",
        })),
      })),
    })),
  };
}

/** Integrates existing authorized read models; it never writes attendance, leave or overtime. */
export async function getShiftsBoard(
  actor: ShiftsActor,
  input: ShiftsBoardInput,
  deps = dependencies,
  planOnly: boolean | "export" = false,
): Promise<ShiftsBoardView> {
  const board = planOnly === "export"
    ? await deps.board(actor, input.weekStart, input, true)
    : await deps.board(actor, input.weekStart, input);
  const labels = rosterLabels(board.destinations, input.language, board.rosterAliases);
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
  const canReadAttendance = hasPermission(actor, ATTENDANCE_READ);
  const canReadOvertime = hasPermission(actor, "overtime:read");
  const attendanceAllowed = !planOnly && canReadAttendance,
    overtimeAllowed = !planOnly && canReadOvertime;
  const allowWeeklyTarget = planOnly !== true && canReadAttendance && canReadOvertime;
  const from = addCalendarDays(board.weekStart, -1);
  const to = addCalendarDays(board.weekEnd, 1);
  const [attendanceRowsForPage, biometricResult, overtimeRows] = await Promise.all([
    attendanceAllowed && ids.length
      ? readSource("attendance", () => deps.attendance(ids, from, to))
      : [],
    attendanceAllowed && ids.length
      ? readSource("biometric", () => deps.biometric(ids, from, to))
      : undefined,
    overtimeAllowed && ids.length
      ? readSource("overtime", () => deps.overtime(actor, ids, board.weekStart, board.weekEnd))
      : [],
  ]);
  const attendanceState = !attendanceAllowed ? "restricted"
    : attendanceRowsForPage ? "ready" : "unavailable";
  const overtimeState = !overtimeAllowed ? "restricted"
    : overtimeRows ? "ready" : "unavailable";
  const records = attendanceRowsForPage ?? [];
  const overtimes = overtimeRows ?? [];
  const evidence: ShiftsBiometricEvidence = biometricResult ?? {
    state: ids.length ? "unavailable" : "ready",
    items: [],
    linkedEmployeeIds: [],
  };
  const biometric = attendanceAllowed ? evidence : {
    state: "restricted" as const, items: [], linkedEmployeeIds: [],
  };
  const linked = new Set(biometric.linkedEmployeeIds),
    counts = new Map<string, number>();
  const policyEvaluations = attendanceAllowed && ids.length
    ? await readSource("policy", () => evaluateWorkersForRange(
        ids, board.weekStart, board.weekEnd, now, undefined,
        {
          records,
          biometric: evidence,
          attendanceAvailable: attendanceState === "ready",
          planning: board.evaluationInputs,
        },
      ), 4_000)
    : new Map<number, Map<string, PolicyDayEvaluation>>();
  for (const worker of board.workers)
    counts.set(worker.employeeId, (counts.get(worker.employeeId) ?? 0) + 1);
  const sources: ShiftsBoardView["sources"] = {
    ...(planOnly ? { pending: true } : {}),
    ...(attendanceAllowed && evidence.checkedAtUtc ? { checkedAtUtc: evidence.checkedAtUtc } : {}),
    ...(policyEvaluations ? {} : { policyUnavailable: true }),
    biometric: biometric.state,
    attendance: attendanceState,
    overtime: overtimeState,
    ...("message" in biometric && biometric.message
      ? { biometricMessage: biometric.message }
      : {}),
  };
  const dates = Array.from({ length: 7 }, (_, index) =>
    addCalendarDays(board.weekStart, index),
  );
  const inScope = (worker: (typeof board.workers)[number], date: string) =>
    actor.role !== "supervisor" ||
    worker.supervisors.some(
      (link) =>
        link.id === actor.id &&
        link.effectiveFrom <= date &&
        (!link.effectiveTo || link.effectiveTo >= date),
    );
  // A partial assignment window may show its own punches, never a whole-week
  // balance that includes days or centers outside the viewer's authorization.
  const weeks = new Map(
    board.workers.flatMap((worker) => {
      const settings = board.evaluationInputs?.effective.get(worker.id);
      const policy = settings?.overtime?.get(board.weekStart);
      if (
        !allowWeeklyTarget ||
        !policy ||
        !settings ||
        counts.get(worker.employeeId) !== 1 ||
        !dates.every((date) => inScope(worker, date)) ||
        board.assignments.some(
          (p) =>
            p.workerId === worker.id &&
            !isCostCenterAllowed(actor, p.costCenterId ?? worker.costCenterId),
        )
      )
        return [];
      return [
        [worker.id, { policy, compensation: settings.compensated }] as const,
      ];
    }),
  );
  const reviews =
    !planOnly && policyEvaluations && weeks.size
      ? await readSource(
          "weekly-break-credits",
          () =>
            readShiftBreakCredits(
              [...weeks.keys()],
              policyEvaluations,
              board.weekStart,
              board.weekEnd,
            ),
          2_000,
        )
      : [];
  const centerId = selectedCenter?.id;
  const assignmentVisible = (period: ShiftPeriodView) =>
    (!input.center || period.costCenterId === centerId) &&
    (!input.locationId || period.locationId === input.locationId) &&
    (!input.departmentId || period.departmentId === input.departmentId);
  const view: ShiftsBoardView = {
    temporaryPunchEdit: board.temporaryPunchEdit,
    weekStart: board.weekStart,
    weekEnd: board.weekEnd,
    totalWorkers: board.totalWorkers,
    offset: board.offset,
    limit: board.limit,
    filters: {
      centers: board.destinations.centers.map((row) => ({
        id: row.id,
        name: labels.centers.get(row.id) ?? row.nameAr,
      })),
      locations: filteredLocations.map((row) => ({
        id: row.id,
        name: labels.locations.get(row.id) ?? row.nameAr,
      })),
      departments: filteredDepartments.map((row) => ({
        id: row.id,
        name: labels.departments.get(row.id) ?? row.nameAr,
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
      const days: ShiftDayView[] = dates.map((date) => {
        const calendar = worker.calendar.find((item) => item.date === date);
        const evaluated = policyEvaluations?.get(worker.id)?.get(date);
        const code = calendar?.code?.toUpperCase() ?? null;
        const allPeriods = workerPeriods.filter(
          (period) => period.workDate === date,
        );
        const inactive=worker.inactiveDates?.includes(date);
        const inDateScope = !inactive && inScope(worker, date);
        const movements =
          attendanceAllowed &&
          inDateScope &&
          counts.get(worker.employeeId) === 1
            ? (
                evaluated?.input.punches ??
                punches.filter(
                  (item) => operationalDate(item.eventTimeUtc) === date,
                )
              ).map(({ id, eventType, eventTimeUtc }) => ({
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
        const periods: ShiftPeriodView[] = allPeriods.map((period) => ({
            id: period.id,
            supervisorId: period.supervisorId,
            supervisorName: labels.supervisor(period.supervisorId, period.supervisorName),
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
            costCenter: labels.centers.get(period.costCenterId ?? 0) ?? labels.fallback(period.costCenter),
            locationName: labels.locations.get(period.locationId ?? 0) ?? labels.fallback(period.locationName),
            departmentName: labels.departments.get(period.departmentId ?? 0) ?? labels.fallback(period.departmentName),
            jobTitleName: period.jobTitleId === null ? null :
              labels.jobs.get(period.jobTitleId) ?? labels.fallback(period.jobTitleName),
            attendance: !attendanceAllowed
              ? unknown("attendance_restricted")
              : !inDateScope
                ? unknown("attendance_out_of_scope")
                : counts.get(worker.employeeId) !== 1
                  ? unknown("ambiguous_worker_identity")
                  : !policyEvaluations
                    ? unknown("policy_unavailable")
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
        for (const [index, period] of periods.entries()) {
          // The schedule also identifies takeover backups when the policy
          // read is still pending. Never count the standby hours twice.
          if (allPeriods[index].takeoverBackup && period.attendance.isTakeoverBackup == null)
            period.attendance.isTakeoverBackup = true;
          if (
            attendanceAllowed &&
            inDateScope &&
            period.attendance.source === null &&
            period.attendance.status === "unavailable" &&
            (biometric.state === "ready" || biometric.state === "partial") &&
            !linked.has(worker.employeeId)
          )
            period.attendance.issues.push("biometric_worker_unlinked");
        }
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
              period.attendance.closureMinutes = undefined;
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
                    worker.weeklyRestDaysByDate?.[date] === undefined
                      ? worker.weeklyRestDay
                      : worker.weeklyRestDaysByDate[date],
                    code,
                  )
                ? "weekly_rest"
                : allPeriods.length
                  ? "work"
                  : "unplanned";
        return {
          date,
          kind:inactive?"unplanned":kind,
          ...(inactive && {inactive:true}),
          label: calendar?.label ?? (kind === "weekly_rest" ? "راحة أسبوعية" : null),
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
                ...(evaluated && counts.get(worker.employeeId) === 1
                  ? displayLateness(evaluated) : {}),
                biometricLinked:
                  linked.has(worker.employeeId) &&
                  counts.get(worker.employeeId) === 1,
                movements: movements.slice(0, 100),
                movementCount: movements.length,
                recordedDayStates,
              }
            : {}),
        };
      });
      const settings = weeks.get(worker.id);
      const weekly =
        !planOnly && settings &&
        shiftWeek({
          workerId: worker.id,
          ...settings,
          days,
          evaluations: policyEvaluations?.get(worker.id),
          reviews,
          sources,
          now,
        });
      // Optional destination filters narrow the visible cells, never the worker's target.
      const visibleDays = days.map((day) => {
        const periods = day.periods.filter(assignmentVisible);
        const label =
          day.label ??
          (day.periods.length && !periods.length ? "تكليف في جهة أخرى" : null);
        // Compare the whole workday before destination filters. Match copy-week's
        // dated card convention, independently of punches and evaluated breaks.
        const assigned = day.periods.filter(p => !p.attendance.isTakeoverBackup);
        const required = worker.requiredMinutesByDate?.[day.date] ?? worker.requiredDailyMinutes;
        if (day.kind !== "work" || !assigned.length || !periods.length ||
            required == null || required <= 0) return { ...day, periods, label };
        const paidBreak = worker.cardBreakMinutesByDate?.[day.date] ??
          assigned.reduce((sum, p) => sum + (p.originalBreakMinutes ?? 0), 0);
        const planned = assigned.reduce((sum, p) => sum + plannedSpan(p), 0);
        return { ...day, periods, label, plannedDifferenceMinutes: planned - (required + paidBreak) };
      });
      const periods = visibleDays.flatMap((day) => day.periods),
        actuals = periods
          .map((period) => period.attendance.actualMinutes)
          .filter((value): value is number => value !== null);
      return {
        id: worker.id,
        employeeId: worker.employeeId,
        name: worker.name,
        nameEn: worker.nameEn,
        nameUr: worker.nameUr,
        rosterSupervisor: worker.rosterSupervisor,
        ...(planOnly === "export" && { rosterGroup: worker.rosterGroup }),
        departmentName: labels.departments.get(worker.departmentId ?? 0) ?? labels.fallback(worker.departmentName),
        jobTitleName: labels.fallback(worker.jobTitleName),
        requiredDailyMinutes: worker.requiredDailyMinutes,
        ...(planOnly === "export" && settings && { scheduleTargetMinutes: settings.policy.weeklyMinutes }),
        plannedMinutes: periods.reduce(
          (sum, period) =>
            sum +
            (period.attendance.isTakeoverBackup ? 0 : period.plannedMinutes),
          0,
        ),
        actualMinutes: actuals.length
          ? actuals.reduce((sum, value) => sum + value, 0)
          : null,
        ...(weekly && { weekly }),
        days: visibleDays,
      };
    }),
    sources,
    updatedAtUtc: new Date(now).toISOString(),
  };
  if (!planOnly) {
    view.rowKeys = view.workers.map(worker => createHash("sha256")
      .update(JSON.stringify(worker, (key, value) => key === "asOfUtc" ? undefined : value))
      .digest("hex").slice(0, 32));
  }
  return view;
}
