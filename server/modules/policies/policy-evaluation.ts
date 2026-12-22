import { isStopped, readStops } from "../workers/inactivity";
import { readClosures } from "../shifts/early-closure";
import { readBreakBook } from "./break-plans";
import { withManualAttendance } from "./manual-attendance";
import { and, eq, gte, inArray, isNotNull, lte } from "drizzle-orm";
import {
  attendanceCorrections,
  auditLogs,
  dayTypes,
  overtimes,
  shiftAssignments,
  workerCalendar,
  workers,
  workerScheduleSettings,
} from "../../../drizzle/schema";
import { addCalendarDays } from "../../../shared/weekly-schedule";
import {
  operationalClockMinutes,
  operationalDate,
} from "../../../shared/operational-day";
import {
  policyCalendarRest,
  latestDatedEntries,
} from "../../../shared/policy-scheduling";
import {
  deriveMorningTakeover,
  type MorningTakeover,
  type PolicyRules,
} from "../../../shared/work-policy";
import { getDb } from "../../shared/db";
import { calculateShiftDay } from "./shift-day-cache";
import {
  listAttendanceForWorkers,
  readShiftsBiometricEvidence,
} from "../attendance/attendance.read-model";
import { matchShiftAttendance } from "../shifts/shift-attendance.rules";
import { approvedAbsencesForWorkers } from "../leaves/approved-absence";
import {
  calculatePolicyDay,
  type PolicyDayResult,
  type PolicySimulationInput,
} from "./policy-engine";
import {
  getPolicyForDate,
  getWorkerSettingsByDate,
  getEffectiveWorkerMinutesByDate,
  type PolicyClient,
} from "./policy-storage";

const ds = (value: Date | string) =>
  value instanceof Date ? value.toISOString().slice(0, 10) : value.slice(0, 10);
export type PolicyDayEvaluation = {
  effectiveRestDay?: number | null;
  sourceState?: Awaited<ReturnType<typeof readShiftsBiometricEvidence>>["state"];
  officialAbsent?: boolean;
  policy: NonNullable<Awaited<ReturnType<typeof getPolicyForDate>>>;
  input: PolicySimulationInput;
  result: PolicyDayResult;
  ledger?: { overtime?: import("../../../shared/worker-duty").WorkerOvertimePolicy; cardMinutes?: number; branch:string|null; centers:Map<number,number|null>; calendar?:string; partialSick:boolean; usualRest:boolean };
};

/** One authorized worker set, one evidence scan, and one cross-day assignment pass.
 * This is a read model: evaluation never persists or sends operational effects. */
export async function evaluateWorkersForRange(
  workerIds: number[],
  fromDate: string,
  toDate: string,
  now = Date.now(),
  previewRules?: PolicyRules,
  // Same authorized workers and one-day margins as the Shifts board.
  evidence?: {
    records: Awaited<ReturnType<typeof listAttendanceForWorkers>>;
    biometric: Awaited<ReturnType<typeof readShiftsBiometricEvidence>>;
    attendanceAvailable: boolean;
    planning?: {
      people: Pick<typeof workers.$inferSelect, "id" | "employeeId">[];
      policies: ReadonlyMap<string, PolicyDayEvaluation["policy"] | null>;
      breakBook: Awaited<ReturnType<typeof readBreakBook>>;
      effective: Awaited<ReturnType<typeof getWorkerSettingsByDate>>;
      calendarHistory: { entry: typeof workerCalendar.$inferSelect; code: string }[];
      absences: Awaited<ReturnType<typeof approvedAbsencesForWorkers>>;
    };
  },
  options: { refresh?: boolean } = {},
) {
  const result = new Map<number, Map<string, PolicyDayEvaluation>>();
  if (!workerIds.length) return result;
  const days: string[] = [];
  for (let date = fromDate; date <= toDate; date = addCalendarDays(date, 1))
    days.push(date);
  const planning = previewRules ? undefined : evidence?.planning;
  const policies = planning?.policies ?? new Map(
    await Promise.all(
      days.map(
        async (date) =>
          [
            date,
            previewRules
              ? {
                  id: 0,
                  name: "معاينة غير مفعلة",
                  effectiveFrom: date,
                  engineVersion: "wardia-policy-v1",
                  rules: previewRules,
                  createdBy: 0,
                  createdAt: new Date(now),
                  reason: "معاينة فقط دون تعديل البيانات",
                }
              : await getPolicyForDate(date),
          ] as const,
      ),
    ),
  );
  if (![...policies.values()].some(Boolean)) return result;
  const db = await getDb();
  if (!db) return result;
  const stops=await readStops(db,workerIds,fromDate,toDate);
  const [
    people,
    settings,
    assignments,
    calendarHistory,
    records,
    biometric,
    absences,
    approvedOvertime,
    closures,
  ] = await Promise.all([
    planning?.people ?? db.select().from(workers).where(inArray(workers.id, workerIds)),
    planning ? [] : db
      .select()
      .from(workerScheduleSettings)
      .where(inArray(workerScheduleSettings.workerId, workerIds)),
    db
      .select()
      .from(shiftAssignments)
      .where(
        and(
          inArray(shiftAssignments.workerId, workerIds),
          gte(
            shiftAssignments.workDate,
            new Date(`${addCalendarDays(fromDate, -1)}T00:00:00Z`),
          ),
          lte(
            shiftAssignments.workDate,
            new Date(`${addCalendarDays(toDate, 1)}T00:00:00Z`),
          ),
          inArray(shiftAssignments.status, [
            "planned",
            "confirmed",
            "completed",
          ]),
        ),
      ),
    planning?.calendarHistory ?? db
      .select({ entry: workerCalendar, code: dayTypes.code })
      .from(workerCalendar)
      .innerJoin(dayTypes, eq(dayTypes.id, workerCalendar.dayTypeId))
      .where(
        and(
          inArray(workerCalendar.workerId, workerIds),
          gte(workerCalendar.date, new Date(`${fromDate}T00:00:00Z`)),
          lte(workerCalendar.date, new Date(`${toDate}T00:00:00Z`)),
        ),
      ),
    evidence?.records ?? listAttendanceForWorkers(
      workerIds,
      addCalendarDays(fromDate, -1),
      addCalendarDays(toDate, 1),
    ),
    evidence?.biometric ?? readShiftsBiometricEvidence(
      workerIds,
      addCalendarDays(fromDate, -1),
      addCalendarDays(toDate, 1),
      options,
    ),
    planning?.absences ?? approvedAbsencesForWorkers(workerIds, fromDate, toDate),
    db
      .select({
        workerId: overtimes.workerId,
        assignmentId: overtimes.assignmentId,
      })
      .from(overtimes)
      .where(
        and(
          inArray(overtimes.workerId, workerIds),
          gte(overtimes.overtimeDate, new Date(`${fromDate}T00:00:00Z`)),
          lte(overtimes.overtimeDate, new Date(`${toDate}T00:00:00Z`)),
          inArray(overtimes.status, ["approved", "paid"]),
        ),
      ),
    readClosures(db,fromDate,toDate),
  ]);
  const closingTimes = new Map(closures?.map(c=>[c.workDate+"/"+c.centerId,c.closureTime?.slice(0,5)]));
  const calendar = latestDatedEntries(
    calendarHistory,
    (row) => `${row.entry.workerId}:${ds(row.entry.date)}`,
    (row) => row.entry.id,
  );
  const recordIds = records.map((row) => row.id);
  const corrections = recordIds.length
    ? await db
        .select({ attendanceId: attendanceCorrections.attendanceId,
          approval: auditLogs.newValues, correctionId: attendanceCorrections.id })
        .from(attendanceCorrections)
        .leftJoin(auditLogs, and(
          eq(auditLogs.entityType, "attendance_corrections"),
          eq(auditLogs.entityId, attendanceCorrections.id),
          eq(auditLogs.action, "approve"),
          eq(auditLogs.performedBy, attendanceCorrections.approvedBy),
        ))
        .where(
          and(
            inArray(attendanceCorrections.attendanceId, recordIds),
            isNotNull(attendanceCorrections.approvedAt),
          ),
        )
    : [];
  const corrected = new Set(corrections.map((row) => row.attendanceId));
  const approvals = new Map(corrections.sort((a,b) => a.correctionId - b.correctionId)
    .map(row => [row.attendanceId, row.approval]));
  const linked = new Set(biometric.linkedEmployeeIds);
  const settingsById = new Map(settings.map((row) => [row.workerId, row]));
  const effective = planning?.effective ?? await getWorkerSettingsByDate(
    db,
    people.map((person) => {
      const setting = settingsById.get(person.id);
      return {
        workerId: person.id,
        requiredMinutes: Math.round(Number(setting?.requiredHoursPerDay ?? 0) * 60),
        weeklyRestDay: setting?.weeklyRestDay ?? null,
        breakMinutes: setting?.breakMinutes ?? null,
      };
    }),
    days,
  );
  const breakBook = previewRules ? undefined : planning?.breakBook ?? await readBreakBook(db,workerIds,fromDate,toDate);
  for (const person of people) {
    const { required, restDays, breakOverrides } = effective.get(person.id)!;
    const plans = new Map(days.map(day => {
      const policy = policies.get(day);
      return [day, policy && breakBook?.plan(person.id,day,breakOverrides.get(day),policy.rules)] as const;
    }));
    const workerRules = new Map(
      days.flatMap((day) => {
        const policy = policies.get(day);
        return policy
          ? [
              [
                day,
                {
                  ...policy.rules,
                  breakGraceMinutes: plans.get(day)?.graceMinutes ?? policy.rules.breakGraceMinutes,
                  breakMinutes: plans.get(day) ? plans.get(day)!.slots[0] ?? 0
                    : breakOverrides.get(day) ?? policy.rules.breakMinutes,
                },
              ] as const,
            ]
          : [];
      }),
    );
    const periods = assignments
      .filter((row) => row.workerId === person.id)
      .map((row) => ({
        ...row,
        workDate: ds(row.workDate),
        startTime: row.startTime.slice(0, 5),
        endTime: row.endTime.slice(0, 5),
      }));
    const punches = biometric.items.filter(
      (row) => row.employeeId === person.employeeId,
    );
    const officialDayStates = records.filter(
      (row) =>
        row.workerId === person.id &&
        !row.checkInTime &&
        !row.checkOutTime &&
        ["absent", "excused"].includes(row.status),
    );
    const attendance = records
      .filter(
        (row) =>
          row.workerId === person.id && (row.checkInTime || row.checkOutTime),
      )
      .map((row) => ({ ...row, policyCorrected: corrected.has(row.id) }));
    const takeoverByDate = new Map<string, MorningTakeover>();
    for (const day of days) {
      if(isStopped(stops.get(person.id),day))continue;
      const rules = workerRules.get(day);
      if (!rules) continue;
      const code = calendar.find(
        (row) => row.entry.workerId === person.id && ds(row.entry.date) === day,
      )?.code;
      if (
        policyCalendarRest(day, restDays.get(day), code) ||
        /LEAVE|HOLIDAY/.test(code ?? "")
      )
        continue;
      const takeover = deriveMorningTakeover(
        periods.filter((row) => row.workDate === day),
        required.get(day) ?? 0,
        rules.breakMinutes,
      );
      if (takeover) takeoverByDate.set(day, takeover);
    }
    const matched = matchShiftAttendance(
      fromDate,
      periods,
      punches,
      attendance,
      {
        now,
        biometricComplete:
          biometric.state === "ready" && linked.has(person.employeeId),
        biometricAvailable:
          biometric.state === "ready" || biometric.state === "partial",
        attendanceAvailable: evidence?.attendanceAvailable ?? true,
        takeoverByDate,
      },
    );
    const assignedPunches = new Set(
      Array.from(matched.assignedPunchIdsByPeriod.values()).flat(),
    );
    const assignedRecords = new Set(
      Array.from(matched.assignedRecordIdsByPeriod.values()).flat(),
    );
    const byDate = new Map<string, PolicyDayEvaluation>();
    for (const date of days) {
      if(isStopped(stops.get(person.id),date))continue;
      const policy = policies.get(date);
      if (!policy) continue;
      const inDay = periods.filter((row) => row.workDate === date);
      const punchIds = new Set(
        inDay.flatMap(
          (row) => matched.assignedPunchIdsByPeriod.get(row.id) ?? [],
        ),
      );
      const attendanceIds = new Set(
        inDay.flatMap(
          (row) => matched.assignedRecordIdsByPeriod.get(row.id) ?? [],
        ),
      );
      const dayCalendar = calendar.find(
        (row) =>
          row.entry.workerId === person.id && ds(row.entry.date) === date,
      );
      const officialState = officialDayStates
        .filter((row) => ds(row.attendanceDate) === date)
        .sort((a, b) => b.id - a.id)[0];
      const fullDayLeave =
        (!!dayCalendar &&
          /LEAVE|HOLIDAY/.test(dayCalendar.code.toUpperCase())) ||
        officialState?.status === "excused";
      const evidenceInput: PolicySimulationInput = {
        workDate: date,
        requiredMinutes: Math.max(
          0,
          (required.get(date) ?? 0) -
            (absences.get(person.id)?.excusedMinutesByDate.get(date) ?? 0),
        ),
        baseRequiredMinutes: required.get(date) ?? 0,
        approvedOvertimePeriodIds: [...new Set(approvedOvertime
          .filter(
            (row) => row.workerId === person.id && inDay.some(a => a.id === row.assignmentId),
          )
          .map((row) => row.assignmentId!))],
        periods: inDay.map((row) => ({
          id: row.id,
          closureTime: officialState?.status === "absent" ? undefined : closingTimes.get(date+"/"+row.costCenterId),
          approvedSchedule: row.status === "confirmed" || row.status === "completed",
          startTime: row.startTime,
          endTime: row.endTime,
          breakMinutes: row.breakMinutes,
          supervisorId: row.supervisorId,
          role:
            operationalClockMinutes(row.startTime) < 720
              ? "morning"
              : "evening",
          regularMinutes: Math.min(row.plannedMinutes, required.get(date) ?? 0),
        })),
        punches: punches
          .filter(
            (row) =>
              punchIds.has(row.id) ||
              (!assignedPunches.has(row.id) &&
                operationalDate(row.eventTimeUtc) === date),
          )
          .map(({ id, eventType, eventTimeUtc }) => ({
            id,
            eventType,
            eventTimeUtc,
          })),
        records: attendance.filter(
          (row) =>
            attendanceIds.has(row.id) ||
            (!assignedRecords.has(row.id) && ds(row.attendanceDate) === date),
        ),
        reviewPeriodIds: inDay
          .filter((row) =>
            matched.periods
              .get(row.id)
              ?.issues.some((code) =>
                ["ambiguous_assignment", "multiple_movements"].includes(code),
              ),
          )
          .map((row) => row.id),
        rules: workerRules.get(date)!,
        breakSlots: plans.get(date)?.slots,
        restDay: policyCalendarRest(
          date,
          restDays.get(date),
          dayCalendar?.code,
        ),
        fullDayLeave,
        now,
        biometricComplete:
          biometric.state === "ready" && linked.has(person.employeeId),
        biometricAvailable:
          biometric.state === "ready" || biometric.state === "partial",
        attendanceAvailable: evidence?.attendanceAvailable ?? true,
      };
      const approval = approvals.get(evidenceInput.records?.[0]?.id ?? -1);
      const input = approval ? withManualAttendance(evidenceInput, person.id, approval) : evidenceInput;
      const dayResult = planning ? calculateShiftDay(person.id, input) : calculatePolicyDay(input);
      if (
        officialState?.status === "absent" &&
        (input.punches.some(
          (row) =>
            row.eventType === "check_in" || row.eventType === "check_out",
        ) ||
          input.records?.some((row) => row.checkInTime || row.checkOutTime))
      ) {
        dayResult.issues.push({
          code: "official_absence_conflict",
          kind: "missing_punch",
          minutes: 0,
          note: "وصل دليل حضور يتعارض مع قرار غياب إداري سابق؛ يلزم تصحيح الشؤون الإدارية مع حفظ القرار والبصمات.",
        });
        dayResult.needsReview = true;
        dayResult.missingAttendance = true;
        dayResult.actualMinutes = null;
        dayResult.cancelEveningPeriodIds = [];
      }
      if (
        officialState?.status === "absent" &&
        !input.punches.some(
          (row) =>
            row.eventType === "check_in" || row.eventType === "check_out",
        ) &&
        !input.records?.some((row) => row.checkInTime || row.checkOutTime)
      ) {
        dayResult.actualMinutes = 0;
        dayResult.regularMinutes = 0;
        dayResult.overtimeMinutes = 0;
        dayResult.missingAttendance = false;
        dayResult.issues = dayResult.issues.filter(
          (row) =>
            row.kind !== "possible_absence" && row.kind !== "missing_punch",
        );
        dayResult.needsReview = dayResult.issues.length > 0;
        dayResult.trace.push(
          `غياب معتمد من الشؤون الإدارية، سجل الحضور #${officialState.id}؛ لا توجد ساعات حضور مثبتة.`,
        );
      }
      byDate.set(date, { effectiveRestDay: restDays.get(date), sourceState: biometric.state, officialAbsent: officialState?.status === "absent", policy, input, result: dayResult, ledger:{
        overtime:effective.get(person.id)?.overtime?.get(date),
        cardMinutes:(required.get(date) ?? 0)+(breakOverrides.get(date) ?? 0),
        branch:settingsById.get(person.id)?.branch ?? null,
        centers:new Map(inDay.map(p=>[p.id,p.costCenterId])),
        calendar:dayCalendar?.code.toUpperCase(),
        usualRest:policyCalendarRest(date,restDays.get(date),undefined),
        partialSick: absences.get(person.id)?.permissions.some(p=>p.workDate===date && p.sick===true) ?? false,
      }});
    }
    result.set(person.id, byDate);
  }
  return result;
}

export async function effectiveRequiredRange(
  workerId: number,
  dates: string[],
  fallback: number,
  client?: PolicyClient,
) {
  return getEffectiveWorkerMinutesByDate(workerId, dates, fallback, client);
}
