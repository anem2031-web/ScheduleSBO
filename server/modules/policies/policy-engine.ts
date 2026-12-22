import { breakSlots } from "../../../shared/paid-breaks";
import { plannedClosureMinutes } from "../../../shared/early-closure";
import { z } from "zod";
import {
  operationalDayBounds,
  operationalClockMinutes,
} from "../../../shared/operational-day";
import type { ShiftAttendanceView } from "../../../shared/shifts";
import {
  DEFAULT_POLICY_RULES,
  countedDifference,
  excludedMakeupMinutes,
  minutePrecision,
  policyRulesSchema,
  reconcilePolicyBreaks,
  deriveMorningTakeover,
  takeoverBackupPair,
  type PolicyBreakPunch,
} from "../../../shared/work-policy";
import {
  matchShiftAttendance,
  shiftBounds,
} from "../shifts/shift-attendance.rules";

const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((value) => {
    const date = new Date(`${value}T00:00:00Z`);
    return (
      Number.isFinite(date.getTime()) &&
      date.toISOString().slice(0, 10) === value
    );
  }, "اختر تاريخًا صحيحًا");
const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/);
const instant = z
  .string()
  .refine(
    (value) =>
      /(?:Z|[+-]\d{2}:\d{2})$/.test(value) &&
      Number.isFinite(Date.parse(value)),
    "وقت البصمة يجب أن يتضمن المنطقة الزمنية",
  );
const periodSchema = z.object({
  id: z.number().int().positive(),
  startTime: clock,
  endTime: clock,
  breakMinutes: z.number().int().min(0).max(120).default(0),
  supervisorId: z.number().int().positive().nullable().optional(),
  approvedSchedule: z.boolean().optional(),
  closureTime: clock.optional(),
  role: z.enum(["morning", "evening"]).optional(),
  regularMinutes: z.number().min(0).max(1440).optional(),
});
export const policySimulationSchema = z
  .object({
    workDate: day,
    requiredMinutes: z.number().min(0).max(1440),
    /** The permanent daily target before approved whole-period exemptions. */
    baseRequiredMinutes: z.number().min(0).max(1440).optional(),
    periods: z.array(periodSchema).max(6),
    breakSlots: breakSlots.optional(),
    punches: z
      .array(
        z.object({
          id: z.string().min(1).max(128),
          eventTimeUtc: instant,
          eventType: z.enum([
            "check_in",
            "check_out",
            "break_out",
            "break_in",
            "overtime_in",
            "overtime_out",
          ]),
        }),
      )
      .max(1000),
    records: z
      .array(
        z.object({
          id: z.number().int().positive(),
          checkInTime: z.union([instant, z.date()]).nullable(),
          checkOutTime: z.union([instant, z.date()]).nullable(),
          attendanceDate: z.union([z.string(), z.date()]).optional(),
          status: z.string().optional(),
          policyCorrected: z.boolean().optional(),
        }),
      )
      .max(100)
      .optional(),
    restDay: z.boolean().optional(),
    fullDayLeave: z.boolean().optional(),
    leavePeriodIds: z.array(z.number().int().positive()).max(6).optional(),
    /** Ambiguity detected during cross-day matching must survive a day-scoped recalculation. */
    reviewPeriodIds: z.array(z.number().int().positive()).max(6).optional(),
    /** Trusted approvals from the existing overtime workflow must survive ordinary-evening cancellation. */
    approvedOvertimePeriodIds: z
      .array(z.number().int().positive())
      .max(6)
      .optional(),
    rules: policyRulesSchema.optional(),
    now: z.number().finite().optional(),
    biometricComplete: z.boolean().optional(),
    biometricAvailable: z.boolean().optional(),
    attendanceAvailable: z.boolean().optional(),
  })
  .superRefine((value, ctx) => {
    if (
      new Set(value.periods.map((period) => period.id)).size !==
      value.periods.length
    )
      ctx.addIssue({
        code: "custom",
        path: ["periods"],
        message: "لكل وردية معرف مستقل",
      });
    if (
      value.leavePeriodIds?.some(
        (id) => !value.periods.some((period) => period.id === id),
      )
    )
      ctx.addIssue({
        code: "custom",
        path: ["leavePeriodIds"],
        message: "وردية الإذن ليست ضمن جدول اليوم",
      });
  });

export type PolicySimulationInput = z.input<typeof policySimulationSchema>;
export type PolicyIssueKind =
  | "missing_punch"
  | "possible_absence"
  | "late"
  | "early"
  | "break_excess"
  | "break_second"
  | "break_unplanned"
  | "break_issue";
export type PolicyIssue = {
  code: string;
  kind: PolicyIssueKind;
  minutes: number;
  note: string;
  periodId?: number;
};
export type PolicyPeriodResult = ShiftAttendanceView & {
  id: number;
  periodId: number;
  startTime: string;
  endTime: string;
  supervisorId: number | null;
  role: "morning" | "evening" | null;
  excluded: boolean;
  plannedMinutes: number;
  regularQuotaMinutes: number;
  regularMinutes: number;
  overtimeMinutes: number;
  deductedBreakMinutes: number;
  expectedBreakMinutes: number;
  observedBreakMinutes: number;
  paidBreakMinutes: number;
  breakWorkCandidateMinutes: number;
  breakWorkEvidenceIds: string[];
  breakExcessMinutes: number;
  countedLateMinutes: number;
  excludedMakeupMinutes: number;
  countedEarlyMinutes: number;
  beforeClosure?: { earlyMinutes:number; countedEarlyMinutes:number };
  countedBreakExcessMinutes: number;
  isTakeoverBackup: boolean;
  takeoverState:
    | null
    | "awaiting_morning_checkout"
    | "released_with_remaining"
    | "cancel_recommended";
};
export type PolicyDayResult = {
  workDate: string;
  requiredMinutes: number;
  actualMinutes: number | null;
  regularMinutes: number;
  overtimeMinutes: number;
  lateMinutes: number;
  earlyMinutes: number;
  breakExcessMinutes: number;
  observedLateMinutes: number;
  observedEarlyMinutes: number;
  observedBreakExcessMinutes: number;
  missingAttendance: boolean;
  needsReview: boolean;
  issues: PolicyIssue[];
  periods: PolicyPeriodResult[];
  cancelEveningPeriodIds: number[];
  unmatchedPunches: number;
  trace: string[];
};

const blank = (): ShiftAttendanceView => ({
  status: "scheduled",
  source: null,
  checkInUtc: null,
  checkOutUtc: null,
  actualMinutes: null,
  lateMinutes: null,
  earlyMinutes: null,
  extraMinutes: null,
  issues: [],
  eventIds: [],
});
const breakIssueNotes: Record<string, string> = {
  missing_break_movements:
    "بصمتا الاستراحة ناقصتان؛ اعتُمدت المدة النظامية وتحتاجان تحققًا إداريًا.",
  incomplete_break_movements:
    "بصمة استراحة واحدة ناقصة؛ قُدرت المدة مع حفظ الأصل للمراجعة.",
  duplicate_break_out_corrected:
    "بصمتا خروج للاستراحة متتاليتان؛ فُسّرت الثانية عودة.",
  duplicate_break_in_corrected:
    "بصمتا عودة من الاستراحة متتاليتان؛ فُسّرت الأولى خروجًا.",
  break_outside_attendance:
    "فترة الاستراحة خارج نطاق الحضور وتحتاج تحققًا إداريًا.",
  invalid_break_movements: "أوقات الاستراحة متعارضة وتحتاج مراجعة.",
};

/** The input alone determines the output; no database, notifications, or source mutations. */
export function calculatePolicyDay(
  raw: PolicySimulationInput,
): PolicyDayResult {
  const input = policySimulationSchema.parse(raw);
  const rules = input.rules ?? DEFAULT_POLICY_RULES;
  // A simulator without an explicit clock evaluates the closed operational day deterministically.
  const now =
    input.now ?? operationalDayBounds(input.workDate).endExclusive.getTime();
  const ordered = input.periods
    .map((period) => ({
      ...period,
      role:
        period.role ??
        (operationalClockMinutes(period.startTime) < 720
          ? ("morning" as const)
          : ("evening" as const)),
      ...shiftBounds(input.workDate, period),
    }))
    .sort((a, b) => a.start - b.start || a.id - b.id);
  const leaveIds = new Set(input.leavePeriodIds ?? []);
  const reviewIds = new Set(input.reviewPeriodIds ?? []);
  const approvedOvertimeIds = new Set(input.approvedOvertimePeriodIds ?? []);
  const excluded = (id: number) => !!input.fullDayLeave || leaveIds.has(id);
  const trace: string[] = [],
    issues: PolicyIssue[] = [];
  const addIssue = (issue: PolicyIssue) => {
    if (
      !issues.some(
        (current) =>
          current.code === issue.code && current.periodId === issue.periodId,
      )
    )
      issues.push(issue);
  };
  const durations = new Map(
    ordered.map((period) => [period.id, (period.end - period.start) / 60_000]),
  );
  const baseRequiredMinutes =
    input.baseRequiredMinutes ?? input.requiredMinutes;
  const takeover =
    input.restDay || input.fullDayLeave
      ? null
      : deriveMorningTakeover(
          ordered.filter((period) => !excluded(period.id)),
          baseRequiredMinutes,
          rules.breakMinutes,
        );
  // The saved allocation (including an explicit zero) belongs to this shift.
  // A reserve evening shift cannot claim the full morning's break again.
  const expectedBreaks = new Map(
    ordered.map((period) => [
      period.id,
      takeover?.backupEveningPeriodIds.includes(period.id) ? 0 : period.breakMinutes,
    ]),
  );
  const reliableBreakSource = input.biometricAvailable !== false && input.biometricComplete !== false;
  const availableBreaks = [...(input.breakSlots ?? [rules.breakMinutes])];
  const paidIds = new Set<number>();
  for (const period of ordered) {
    const amount = expectedBreaks.get(period.id)!;
    if (!amount || excluded(period.id)) continue;
    const index = availableBreaks.indexOf(amount);
    if (index < 0) continue;
    availableBreaks.splice(index,1);
    paidIds.add(period.id);
  }
  let budget = input.requiredMinutes;
  const quotas = new Map<number, number>();
  for (const period of ordered) {
    const requested =
      period.regularMinutes ??
      Math.max(0, durations.get(period.id)! - expectedBreaks.get(period.id)!);
    const quota = Math.min(budget, requested);
    quotas.set(period.id, quota);
    budget = Math.max(0, budget - quota);
  }
  const requiredMinutes =
    input.fullDayLeave || input.restDay
      ? 0
      : Math.max(
          0,
          input.requiredMinutes -
            ordered
              .filter((period) => leaveIds.has(period.id))
              .reduce((sum, period) => sum + quotas.get(period.id)!, 0),
        );
  const active = ordered.filter((period) => !excluded(period.id));
  const seen = new Map<string, string>();
  let conflictingIdentity = false;
  for (const punch of input.punches) {
    const signature = `${punch.eventType}\0${Date.parse(punch.eventTimeUtc)}`;
    if (seen.has(punch.id) && seen.get(punch.id) !== signature)
      conflictingIdentity = true;
    seen.set(punch.id, signature);
  }
  if (conflictingIdentity)
    addIssue({
      code: "conflicting_movement_id",
      kind: "missing_punch",
      minutes: 0,
      note: "وصل معرف بصمة واحد بقيم متعارضة؛ يتوقف حساب الحالة للمراجعة.",
    });
  const overlap = active.some((period, index) =>
    active
      .slice(index + 1)
      .some(
        (other) =>
          period.start < other.end &&
          other.start < period.end &&
          !takeoverBackupPair(period.id, other.id, takeover),
      ),
  );
  if (overlap)
    addIssue({
      code: "overlapping_planned_periods",
      kind: "missing_punch",
      minutes: 0,
      note: "توجد ورديات متداخلة؛ يلزم تصحيح الجدول قبل حسم الحساب.",
    });
  const matched = matchShiftAttendance(
    input.workDate,
    active,
    input.punches,
    input.records ?? [],
    {
      now,
      biometricComplete: input.biometricComplete ?? true,
      biometricAvailable: input.biometricAvailable ?? true,
      attendanceAvailable: input.attendanceAvailable ?? true,
      policyRules: rules,
      policyExpectedBreakMinutes: expectedBreaks,
      takeoverByDate: takeover
        ? new Map([[input.workDate, takeover]])
        : undefined,
    },
  );
  const sourceComplete = input.biometricComplete !== false;
  const ended =
    active.length > 0 && active.every((period) => now >= period.end);
  const noAttendanceAtAll = active.every((period) => {
    const view = matched.periods.get(period.id);
    return view?.status === "not_recorded" && !reviewIds.has(period.id);
  });
  const availableSource =
    input.biometricAvailable !== false || input.attendanceAvailable !== false;
  const wholeDayMissing =
    ended &&
    noAttendanceAtAll &&
    sourceComplete &&
    availableSource &&
    !overlap &&
    !conflictingIdentity;
  if (wholeDayMissing)
    addIssue({
      code: "possible_absence",
      kind: "possible_absence",
      minutes: requiredMinutes,
      note: "لا توجد بصمتا دخول وخروج بعد انتهاء اليوم؛ يحتاج المشرف لتفسير الحضور أو الغياب ثم تراجع الشؤون الإدارية.",
    });
  let missingAttendance = wholeDayMissing || overlap || conflictingIdentity;
  let remainingBackupQuota: number | null = null;
  let morningCheckout: number | null = null;
  const periods: PolicyPeriodResult[] = ordered.map((period) => {
    const isExcluded = excluded(period.id);
    const view = isExcluded
      ? blank()
      : { ...(matched.periods.get(period.id) ?? blank()) };
    const selectedIds = new Set(view.eventIds ?? []);
    // Recorded attendance identifies only its own row; compatible raw break evidence still belongs to this unique interval.
    const events = input.punches.filter(
      (punch) =>
        selectedIds.has(punch.id) ||
        (view.source === "attendance" &&
          (punch.eventType === "break_out" || punch.eventType === "break_in") &&
          Date.parse(punch.eventTimeUtc) >= period.start &&
          Date.parse(punch.eventTimeUtc) <= period.end),
    );
    const breaks = reconcilePolicyBreaks({
      punches: events.filter(
        (event) =>
          event.eventType === "break_out" || event.eventType === "break_in",
      ) as PolicyBreakPunch[],
      expectedMinutes: expectedBreaks.get(period.id)!,
      checkInUtc: view.checkInUtc,
      checkOutUtc: view.checkOutUtc,
    });
    const complete =
      !isExcluded &&
      view.actualMinutes !== null &&
      !overlap &&
      !conflictingIdentity &&
      !reviewIds.has(period.id);
    const isTakeoverBackup = !!takeover?.backupEveningPeriodIds.includes(
      period.id,
    );
    let regularQuota =
      isExcluded || input.restDay ? 0 : minutePrecision(quotas.get(period.id)!);
    if (isTakeoverBackup && remainingBackupQuota !== null) {
      regularQuota = Math.min(
        remainingBackupQuota,
        period.regularMinutes ??
          Math.max(0, durations.get(period.id)! - period.breakMinutes),
      );
      remainingBackupQuota = Math.max(0, remainingBackupQuota - regularQuota);
    }
    const base: PolicyPeriodResult = {
      ...view,
      id: period.id,
      periodId: period.id,
      startTime: period.startTime,
      endTime: period.endTime,
      supervisorId: period.supervisorId ?? null,
      role: period.role ?? null,
      excluded: isExcluded,
      plannedMinutes: minutePrecision(
        Math.max(0, durations.get(period.id)! - expectedBreaks.get(period.id)!),
      ),
      regularQuotaMinutes: minutePrecision(regularQuota),
      regularMinutes: 0,
      overtimeMinutes: 0,
      deductedBreakMinutes: isExcluded ? 0 : breaks.deductedMinutes,
      expectedBreakMinutes: isExcluded ? 0 : expectedBreaks.get(period.id)!,
      observedBreakMinutes: isExcluded || breaks.issues.length ? 0 : breaks.observedMinutes,
      paidBreakMinutes: 0,
      breakWorkCandidateMinutes: 0,
      breakWorkEvidenceIds: [],
      breakExcessMinutes: 0,
      countedLateMinutes: 0,
      excludedMakeupMinutes: 0,
      countedEarlyMinutes: 0,
      countedBreakExcessMinutes: 0,
      isTakeoverBackup,
      takeoverState: isTakeoverBackup
        ? remainingBackupQuota === null
          ? "awaiting_morning_checkout"
          : "released_with_remaining"
        : null,
    };
    if (isExcluded) {
      trace.push(
        `الوردية ${period.id}: مستبعدة بإجازة أو إذن معتمد، مع بقاء الجدول والبصمات الأصلية محفوظة.`,
      );
      return base;
    }
    if (reviewIds.has(period.id)) {
      addIssue({
        code: "ambiguous_assignment",
        kind: "missing_punch",
        periodId: period.id,
        minutes: 0,
        note: "تعارض إسناد البصمات بين الورديات أو الأيام؛ يلزم التحقق قبل حسم الحضور.",
      });
      base.status = "needs_review";
      base.actualMinutes = null;
      base.lateMinutes = null;
      base.earlyMinutes = null;
      base.extraMinutes = null;
      base.issues = [...new Set([...base.issues, "ambiguous_assignment"])];
    }
    if (view.checkInUtc && view.checkOutUtc && reliableBreakSource) {
      for (const code of breaks.issues)
        addIssue({
          code,
          kind: "break_issue",
          periodId: period.id,
          minutes: 0,
          note: breakIssueNotes[code] ?? "تحتاج بصمات الاستراحة مراجعة إدارية.",
        });
      trace.push(
        ...breaks.trace.map((message) => `الوردية ${period.id}: ${message}`),
      );
    }
    const isEnded = now >= period.end;
    if (
      isTakeoverBackup &&
      remainingBackupQuota === null &&
      !view.checkInUtc &&
      !view.checkOutUtc
    ) {
      trace.push(
        `الوردية ${period.id}: خطة مسائية احتياطية بانتظار خروج الصباح؛ لا تجمع حصتها مع كامل الدوام الصباحي.`,
      );
      return base;
    }
    if (view.issues.some((code) => !breakIssueNotes[code])) {
      addIssue({
        code: `attendance_${period.id}_needs_review`,
        kind: "missing_punch",
        periodId: period.id,
        minutes: 0,
        note: "أدلة حضور الوردية ناقصة أو متعارضة وتحتاج معالجة إدارية.",
      });
      missingAttendance = true;
    }
    if (isEnded && !complete && !wholeDayMissing && !view.issues.length) {
      addIssue({
        code: "missing_attendance_punch",
        kind: "missing_punch",
        periodId: period.id,
        minutes: 0,
        note: "بصمة الدخول أو الخروج ناقصة؛ يبقى حساب ساعات الحالة معلقًا حتى تصحيح الشؤون الإدارية.",
      });
      missingAttendance = true;
    }
    if (!complete) {
      if (view.status === "unavailable" && isEnded) {
        addIssue({
          code: "attendance_source_unavailable",
          kind: "missing_punch",
          periodId: period.id,
          minutes: 0,
          note: "مصدر الحضور غير مكتمل أو غير متاح؛ لا يُستنتج الغياب من تعذر المصدر.",
        });
        missingAttendance = true;
      }
      if (overlap || conflictingIdentity) {
        base.actualMinutes = null;
        base.lateMinutes = null;
        base.earlyMinutes = null;
        base.extraMinutes = null;
      }
      return base;
    }
    const actualStart = Date.parse(view.checkInUtc!),
      actualEnd = Date.parse(view.checkOutUtc!);
    const availabilityStart =
      isTakeoverBackup && morningCheckout !== null
        ? Math.max(period.start, morningCheckout)
        : period.start;
    const ordinaryElapsed =
      Math.max(
        0,
        (isTakeoverBackup && morningCheckout !== null
          ? actualEnd
          : Math.min(actualEnd, period.end)) -
          Math.max(actualStart, availabilityStart),
      ) / 60_000;
    // An allowance belongs to a single outing. A short first outing does not
    // authorize a second outing or create a second charge for the same minutes.
    if (reliableBreakSource && paidIds.has(period.id) && !breaks.issues.length && breaks.intervals.length > 1) {
      const first = breaks.intervals[0];
      const firstMinutes = minutePrecision((Date.parse(first.inUtc!) - Date.parse(first.outUtc!)) / 60_000);
      const additional = minutePrecision(breaks.observedMinutes - firstMinutes);
      breaks.deductedMinutes = minutePrecision(Math.max(base.expectedBreakMinutes, firstMinutes) + additional);
      breaks.excessMinutes = minutePrecision(Math.max(0, firstMinutes - base.expectedBreakMinutes));
      base.deductedBreakMinutes = breaks.deductedMinutes;
      addIssue({code: "additional_break_same_period", kind: "break_unplanned", periodId: period.id,
        minutes: additional, note: "خروج إضافي للاستراحة داخل الفترة نفسها. يحتاج توضيح المشرف وقرار الشؤون الإدارية."});
    }
    const ordinary = Math.max(0, ordinaryElapsed - breaks.deductedMinutes);
    base.actualMinutes = minutePrecision(
      Math.max(0, (actualEnd - actualStart) / 60_000 - breaks.deductedMinutes),
    );
    base.regularMinutes = input.restDay
      ? 0
      : minutePrecision(Math.min(base.regularQuotaMinutes, ordinary));
    base.overtimeMinutes = minutePrecision(
      Math.max(0, base.actualMinutes - base.regularMinutes),
    );
    const allowed = base.expectedBreakMinutes;
    if (allowed > 0 && !isTakeoverBackup) {
      const payable = Math.min(allowed, Math.floor(ordinaryElapsed));
      if (paidIds.has(period.id))
        base.paidBreakMinutes = payable;
      else if (reliableBreakSource && !breaks.issues.length && breaks.observedMinutes > 0)
        addIssue({
          code: "second_scheduled_break", kind: "break_second", periodId: period.id,
          minutes: payable, note: "استراحة ثانية مجدولة في اليوم نفسه. تحتاج اعتماد الشؤون الإدارية قبل احتسابها مدفوعة.",
        });
    }
    if (reliableBreakSource && !allowed && !breaks.issues.length && breaks.observedMinutes > 0) {
      addIssue({
        code: "unscheduled_break", kind: "break_unplanned", periodId: period.id,
        minutes: breaks.observedMinutes, note: "استراحة في فترة لم يعتمد مشرفها استراحة. يلزم التفسير قبل التسوية.",
      });
    } else if (reliableBreakSource && !breaks.issues.length) base.breakExcessMinutes = breaks.excessMinutes;
    if (period.id === takeover?.morningPeriodId) {
      remainingBackupQuota = Math.max(0, requiredMinutes - base.regularMinutes);
      morningCheckout = actualEnd;
    }
    if (isTakeoverBackup && morningCheckout !== null) {
      base.lateMinutes = minutePrecision(
        Math.max(0, (actualStart - availabilityStart) / 60_000),
      );
      base.earlyMinutes = minutePrecision(
        Math.max(
          0,
          base.regularQuotaMinutes -
            base.regularMinutes -
            base.lateMinutes -
            base.breakExcessMinutes,
        ),
      );
      base.extraMinutes = base.overtimeMinutes;
      trace.push(
        `الوردية ${period.id}: بقي لها ${base.regularQuotaMinutes} دقيقة عادية بعد خروج الصباح؛ أوقات الخطة الأصلية محفوظة، والزيادة تحتاج اعتماد الإضافي.`,
      );
    }
    if (
      isTakeoverBackup &&
      base.takeoverState === "awaiting_morning_checkout"
    ) {
      base.status = "needs_review";
      base.actualMinutes = null;
      base.regularMinutes = 0;
      base.overtimeMinutes = 0;
      addIssue({
        code: "takeover_missing_morning_checkout",
        kind: "missing_punch",
        periodId: period.id,
        minutes: 0,
        note: "لا تحسم حصة المساء قبل ثبوت خروج الصباح؛ يلزم التحقق من البصمات.",
      });
    }
    return base;
  });
  // Keep the recorded pair and the official schedule intact. A departure
  // before closing still needs review for the time BEFORE the closure.
  const originalEarly = minutePrecision(periods.reduce((sum,p)=>sum+(p.earlyMinutes??0),0));
  const originalCounted = countedDifference(originalEarly,rules.earlyGraceMinutes);
  for (const p of periods) {
    const plan = ordered.find(row => row.id === p.id)!;
    if (!plan.closureTime || plan.approvedSchedule === false || p.excluded || !sourceComplete ||
        matched.unmatchedPunches || input.biometricAvailable === false ||
        p.isTakeoverBackup || input.restDay || input.fullDayLeave ||
        p.status !== "completed" || !p.checkInUtc || !p.checkOutUtc ||
        p.actualMinutes == null || !p.earlyMinutes) continue;
    const lost = Math.min(p.earlyMinutes, plannedClosureMinutes(plan, plan.closureTime));
    if (lost > 0) {
      p.beforeClosure = {earlyMinutes:p.earlyMinutes,countedEarlyMinutes:originalCounted?p.earlyMinutes:0};
      p.closureMinutes = minutePrecision(lost);
      p.earlyMinutes = minutePrecision(p.earlyMinutes - lost);
      trace.push(`الوردية ${p.id} · إغلاق مبكر ${plan.closureTime} · ${p.closureMinutes} دقيقة`);
    }
  }
  const observedLateMinutes = minutePrecision(
    periods.reduce((sum, period) => sum + (period.lateMinutes ?? 0), 0),
  );
  const observedEarlyMinutes = minutePrecision(
    periods.reduce((sum, period) => sum + (period.earlyMinutes ?? 0), 0),
  );
  const observedBreakExcessMinutes = minutePrecision(
    periods.reduce((sum, period) => sum + period.breakExcessMinutes, 0),
  );
  const lateMinutes = countedDifference(
    observedLateMinutes,
    rules.lateGraceMinutes,
  );
  const earlyMinutes = countedDifference(
    observedEarlyMinutes,
    rules.earlyGraceMinutes,
  );
  const breakExcessMinutes = countedDifference(
    observedBreakExcessMinutes,
    rules.breakGraceMinutes,
  );
  for (const period of periods) {
    period.countedLateMinutes = lateMinutes ? (period.lateMinutes ?? 0) : 0;
    // Apply the daily grace once, then remove only the matching post-shift
    // minutes from this period's net and OT. The punch pair remains untouched.
    if (period.actualMinutes !== null && !period.excluded && !period.isTakeoverBackup) {
      if (!input.restDay && !input.fullDayLeave && period.checkOutUtc && period.countedLateMinutes) {
        const afterEnd = (Date.parse(period.checkOutUtc) - shiftBounds(input.workDate, period).end) / 60_000;
        const excluded = excludedMakeupMinutes(period.countedLateMinutes, Math.min(afterEnd, period.overtimeMinutes));
        period.excludedMakeupMinutes = excluded;
        period.actualMinutes = minutePrecision(period.actualMinutes - excluded);
        period.overtimeMinutes = minutePrecision(period.overtimeMinutes - excluded);
        if (excluded > 0)
          trace.push(`الوردية ${period.id}: استُبعدت ${excluded} دقيقة بعد نهاية الفترة مقابل التأخير. يبقى التأخير مسجلًا.`);
      }
      period.extraMinutes = period.overtimeMinutes;
      trace.push(`الوردية ${period.id}: ${period.actualMinutes} دقيقة عمل صافية، ${period.regularMinutes} عادية و${period.overtimeMinutes} مرشحة للإضافي وتحتاج التبرير والاعتماد.`);
    }
    period.countedEarlyMinutes = earlyMinutes ? (period.earlyMinutes ?? 0) : 0;
    period.countedBreakExcessMinutes = breakExcessMinutes
      ? period.breakExcessMinutes
      : 0;
    if (!breakExcessMinutes && period.breakExcessMinutes > 0)
      period.paidBreakMinutes += period.breakExcessMinutes;
    if (period.countedLateMinutes)
      addIssue({
        code: "late",
        kind: "late",
        periodId: period.id,
        minutes: period.countedLateMinutes,
        note: "تأخير عن البداية المجدولة؛ تجاوز مجموع اليوم السماح، فتسجل المدة كاملة.",
      });
    if (period.countedEarlyMinutes)
      addIssue({
        code: "early",
        kind: "early",
        periodId: period.id,
        minutes: period.countedEarlyMinutes,
        note: "خروج قبل نهاية الدوام؛ يسجل مستقلًا عن زيادة الاستراحة.",
      });
    if (period.countedBreakExcessMinutes)
      addIssue({
        code: "break_excess",
        kind: "break_excess",
        periodId: period.id,
        minutes: period.countedBreakExcessMinutes,
        note: "زيادة عن الاستراحة المسموحة؛ تجاوز مجموع اليوم السماح، فتسجل الزيادة كاملة دون تمديد نهاية الدوام.",
      });
  }
  const regularMinutes = minutePrecision(
    periods.reduce((sum, period) => sum + period.regularMinutes, 0),
  );
  const overtimeMinutes = minutePrecision(
    periods.reduce((sum, period) => sum + period.overtimeMinutes, 0),
  );
  const cancelEveningPeriodIds: number[] = [];
  const lastMorning = periods
    .filter(
      (period) =>
        period.role === "morning" &&
        period.checkOutUtc &&
        period.actualMinutes !== null,
    )
    .at(-1);
  const morningOrdinary = periods
    .filter((period) => period.role === "morning")
    .reduce((sum, period) => sum + period.regularMinutes, 0);
  const remaining = Math.max(0, requiredMinutes - morningOrdinary);
  if (
    lastMorning &&
    requiredMinutes > 0 &&
    sourceComplete &&
    !overlap &&
    !conflictingIdentity &&
    !reviewIds.size &&
    matched.unmatchedPunches === 0 &&
    (remaining === 0 || remaining < rules.eveningCancellationRemainingMinutes)
  ) {
    for (const period of periods)
      if (
        period.role === "evening" &&
        !period.excluded &&
        !approvedOvertimeIds.has(period.id) &&
        !period.checkInUtc &&
        !period.checkOutUtc
      ) {
        cancelEveningPeriodIds.push(period.id);
        if (period.isTakeoverBackup)
          period.takeoverState = "cancel_recommended";
      }
    if (cancelEveningPeriodIds.length)
      trace.push(
        `بعد خروج الدوام الصباحي بقي ${minutePrecision(remaining)} دقيقة؛ تلغى الوردية المسائية. يبقى الفرق ظاهرًا وفق سماحه المستقل.`,
      );
  }
  // A delayed evaluation must not label a qualified, unworked evening as missing before cancelling it.
  for (let index = issues.length - 1; index >= 0; index--) {
    if (
      issues[index].kind === "missing_punch" &&
      issues[index].periodId !== undefined &&
      cancelEveningPeriodIds.includes(issues[index].periodId!)
    )
      issues.splice(index, 1);
  }
  if (matched.unmatchedPunches && !input.fullDayLeave) {
    addIssue({
      code: "unmatched_movements",
      kind: "missing_punch",
      minutes: 0,
      note: "توجد بصمات غير منسوبة إلى وردية واحدة بصورة مؤكدة؛ تحتاج مراجعة دون إعادة استخدام البصمة.",
    });
  }
  if (input.restDay)
    trace.push(
      "اليوم يبقى راحة؛ العمل المثبت مرشح للإضافي وفق مسار التبرير والاعتماد.",
    );
  if (!active.length)
    trace.push(
      input.fullDayLeave
        ? "إجازة يوم كامل: استُبعدت جميع ورديات اليوم."
        : "لا توجد ورديات عمل مطلوبة ضمن المدخلات.",
    );
  missingAttendance =
    issues.some(
      (issue) =>
        issue.kind === "missing_punch" || issue.kind === "possible_absence",
    ) ||
    periods.some(
      (period) =>
        !period.excluded &&
        period.takeoverState !== "awaiting_morning_checkout" &&
        !cancelEveningPeriodIds.includes(period.id) &&
        now >= shiftBounds(input.workDate, period).end &&
        period.actualMinutes === null,
    );
  const completedPresence = periods.some(
    (period) => !period.excluded && period.actualMinutes !== null,
  );
  // No break punches alone are never proof of work. A complete linked
  // biometric scan and a matching pair are prerequisites for supervisor review.
  if (input.biometricComplete && input.biometricAvailable &&
      !missingAttendance && !matched.unmatchedPunches &&
      !issues.some(issue => issue.kind === "break_unplanned" ||
        (issue.kind === "break_issue" && issue.code !== "missing_break_movements"))) {
    for (const p of periods) {
      if (p.excluded || p.isTakeoverBackup || !paidIds.has(p.id) || !p.expectedBreakMinutes ||
          ordered.find(row => row.id === p.id)?.approvedSchedule === false ||
          p.actualMinutes === null || !p.checkInUtc || !p.checkOutUtc ||
          p.issues.length !== 1 || p.issues[0] !== "missing_break_movements" ||
          p.countedLateMinutes || p.countedEarlyMinutes || p.observedBreakMinutes > 0 ||
          p.actualMinutes <= 0) continue;
      const raw = input.punches.filter(event =>
        (event.eventType === "check_in" && Date.parse(event.eventTimeUtc) === Date.parse(p.checkInUtc!)) ||
        (event.eventType === "check_out" && Date.parse(event.eventTimeUtc) === Date.parse(p.checkOutUtc!)));
      if (raw.length !== 2 || new Set(raw.map(event => event.eventType)).size !== 2 ||
          input.punches.some(event => event.eventType.startsWith("break_") &&
            Date.parse(event.eventTimeUtc) >= Date.parse(p.checkInUtc!) &&
            Date.parse(event.eventTimeUtc) <= Date.parse(p.checkOutUtc!))) continue;
      p.breakWorkCandidateMinutes = p.expectedBreakMinutes;
      p.breakWorkEvidenceIds = raw.map(event => event.id).sort();
      // Attendance itself is complete. Only the work claim needs verification.
      p.status = "completed";
      p.issues = [];
      const issue = issues.findIndex(i => i.periodId === p.id && i.code === "missing_break_movements");
      if (issue >= 0) issues.splice(issue, 1);
      trace.push(`الوردية ${p.id}: يلزم تأكيد المشرف لاستمرار العمل خلال الاستراحة قبل اعتماد ${p.expectedBreakMinutes} دقيقة إضافية.`);
    }
  }
  return {
    workDate: input.workDate,
    requiredMinutes: minutePrecision(requiredMinutes),
    actualMinutes:
      missingAttendance || (active.length > 0 && !completedPresence)
        ? null
        : minutePrecision(
            periods.reduce(
              (sum, period) => sum + (period.actualMinutes ?? 0),
              0,
            ),
          ),
    regularMinutes,
    overtimeMinutes,
    lateMinutes,
    earlyMinutes,
    breakExcessMinutes,
    observedLateMinutes,
    observedEarlyMinutes,
    observedBreakExcessMinutes,
    missingAttendance,
    needsReview: issues.length > 0,
    issues,
    periods,
    cancelEveningPeriodIds,
    unmatchedPunches: matched.unmatchedPunches,
    trace,
  };
}
