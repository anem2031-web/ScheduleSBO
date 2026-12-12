import { z } from "zod";
import { operationalClockMinutes } from "./operational-day";
import {
  assertOperationalInterval,
  directIntervalMinutes,
  type TimeInterval,
} from "./weekly-schedule";

/** Configurable business values; executable algorithms remain versioned application code. */
export const policyRulesSchema = z
  .object({
    breakMinutes: z.number().int().min(0).max(120),
    lateGraceMinutes: z.number().int().min(0).max(60),
    earlyGraceMinutes: z.number().int().min(0).max(60),
    breakGraceMinutes: z.number().int().min(0).max(60),
    eveningCancellationRemainingMinutes: z.number().int().min(0).max(120),
  })
  .strict();

export type PolicyRules = z.infer<typeof policyRulesSchema>;
export type MorningTakeover = {
  morningPeriodId: number;
  backupEveningPeriodIds: number[];
};
export type TakeoverPlannedPeriod = TimeInterval & {
  id: number;
  workDate?: string | Date;
  role?: "morning" | "evening";
  plannedMinutes?: number;
};

/** A backup is inferred only from a full, explicitly allocated morning plan on the same work date. */
export function deriveMorningTakeover(
  periods: readonly TakeoverPlannedPeriod[],
  baseDailyMinutes: number,
  breakAllowance: number,
): MorningTakeover | null {
  if (
    periods.some(
      (period) =>
        typeof period.startTime !== "string" ||
        typeof period.endTime !== "string" ||
        !/^([01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(period.startTime) ||
        !/^([01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(period.endTime) ||
        period.startTime.slice(0, 5) === period.endTime.slice(0, 5),
    )
  )
    return null;
  if (
    baseDailyMinutes <= 0 ||
    new Set(
      periods
        .map((period) =>
          period.workDate instanceof Date
            ? period.workDate.toISOString().slice(0, 10)
            : period.workDate?.slice(0, 10),
        )
        .filter(Boolean),
    ).size > 1
  )
    return null;
  const role = (period: TakeoverPlannedPeriod) =>
    period.role ??
    (operationalClockMinutes(period.startTime) < 720 ? "morning" : "evening");
  const full = periods.filter(
    (period) =>
      role(period) === "morning" &&
      (period.breakMinutes ?? 0) === breakAllowance &&
      directIntervalMinutes({
        startTime: period.startTime.slice(0, 5),
        endTime: period.endTime.slice(0, 5),
      }) -
        breakAllowance >=
        baseDailyMinutes,
  );
  if (full.length !== 1) return null;
  const backupEveningPeriodIds = periods
    .filter(
      (period) =>
        role(period) === "evening" &&
        operationalClockMinutes(period.startTime) >
          operationalClockMinutes(full[0].startTime),
    )
    .map((period) => period.id);
  return backupEveningPeriodIds.length
    ? { morningPeriodId: full[0].id, backupEveningPeriodIds }
    : null;
}
export function takeoverBackupPair(
  firstId: number,
  secondId: number,
  takeover: MorningTakeover | null | undefined,
) {
  return (
    !!takeover &&
    ((firstId === takeover.morningPeriodId &&
      takeover.backupEveningPeriodIds.includes(secondId)) ||
      (secondId === takeover.morningPeriodId &&
        takeover.backupEveningPeriodIds.includes(firstId)))
  );
}
export const DEFAULT_POLICY_RULES: Readonly<PolicyRules> = Object.freeze({
  breakMinutes: 30,
  lateGraceMinutes: 5,
  earlyGraceMinutes: 5,
  breakGraceMinutes: 5,
  eveningCancellationRemainingMinutes: 20,
});

export const POLICY_CATALOG = [
  {
    code: "required_daily_hours",
    group: "hours",
    nameAr: "الساعات اليومية الأساسية",
    descriptionAr:
      "ساعات عمل صافية لكل عامل؛ تعدلها الشؤون الإدارية للمستقبل مع حفظ التاريخ.",
  },
  {
    code: "scheduled_start",
    group: "hours",
    nameAr: "بداية الدوام العادي",
    descriptionAr:
      "يبدأ الدوام العادي من الموعد المجدول؛ العمل المبكر مرشح للإضافي وفق مسار الاعتماد.",
  },
  {
    code: "period_overtime",
    group: "hours",
    nameAr: "إضافي كل وردية",
    descriptionAr:
      "زيادة وردية لا تخصم ساعات الوردية الأخرى؛ الإضافي يحتاج تبريرًا واعتمادًا.",
  },
  {
    code: "daily_break",
    group: "breaks",
    nameAr: "الاستراحة اليومية",
    descriptionAr:
      "الاستراحة المدفوعة تخص الفترة المحددة في الجدول. تُراجع الثانية إداريًا، ولا يمنح تقصيرها إضافيًا. العمل طوال الاستراحة يحتاج إثباتًا واعتمادًا.",
    setting: "breakMinutes",
  },
  {
    code: "break_reconciliation",
    group: "breaks",
    nameAr: "تفسير بصمات الاستراحة",
    descriptionAr:
      "تقدر الاستراحة الناقصة، وتفسر البصمتان المتشابهتان خروجًا ثم عودة مع حفظ الأصل وإظهار الحالة للمراجعة.",
  },
  {
    code: "late_grace",
    group: "differences",
    nameAr: "سماح التأخير",
    descriptionAr: "سماح يومي مستقل؛ عند تجاوزه تحسب مدة التأخير كاملة.",
    setting: "lateGraceMinutes",
  },
  {
    code: "early_grace",
    group: "differences",
    nameAr: "سماح الخروج المبكر",
    descriptionAr: "سماح يومي مستقل؛ عند تجاوزه تحسب مدة الخروج المبكر كاملة.",
    setting: "earlyGraceMinutes",
  },
  {
    code: "break_grace",
    group: "differences",
    nameAr: "سماح زيادة الاستراحة",
    descriptionAr: "سماح يومي مستقل؛ لا تجمع أنواع الفوارق لتجاوز السماح.",
    setting: "breakGraceMinutes",
  },
  {
    code: "morning_priority",
    group: "schedule",
    nameAr: "أولوية الصباح وإلغاء المساء",
    descriptionAr:
      "عند خروج الدوام الصباحي بعد تخصيص اليوم له، تلغى المسائية إذا اكتملت الساعات العادية أو كان المتبقي أقل من الحد.",
    setting: "eveningCancellationRemainingMinutes",
  },
  {
    code: "missing_attendance",
    group: "review",
    nameAr: "البصمات الناقصة والغياب المحتمل",
    descriptionAr:
      "نقص البصمات يعلق حساب الحالة، ولا يولد غيابًا نهائيًا؛ يفسر المشرف وتقرر الشؤون الإدارية.",
  },
  {
    code: "rest_work",
    group: "leave",
    nameAr: "العمل في يوم الراحة",
    descriptionAr:
      "يبقى اليوم راحة ويكون العمل مرشحًا للإضافي، أو ينقل يوم الراحة وفق الصلاحيات والموافقات.",
  },
  {
    code: "leave_scope",
    group: "leave",
    nameAr: "نطاق الإجازة والإذن",
    descriptionAr:
      "اليوم الكامل يستبعد كل وردياته، وإذن الوردية يستبعد ورديتها وحدها؛ الخروج أثناء وردية يسجل كفارق بإذن أو بدون إذن.",
  },
] as const;

export const minutePrecision = (value: number) =>
  Math.round(value * 1_000_000) / 1_000_000;
/** The entire difference is counted after exceeding the grace; the grace is never subtracted. */
export function countedDifference(minutes: number, graceMinutes: number) {
  return minutes > graceMinutes ? minutePrecision(minutes) : 0;
}

/** Policy-era intervals accept only the configured daily break, while legacy helpers remain unchanged. */
export function policyIntervalWorkMinutes(
  interval: TimeInterval,
  allowedBreakMinutes: number,
) {
  const elapsed = directIntervalMinutes(interval),
    rest = interval.breakMinutes ?? 0;
  if (
    (rest !== 0 && rest !== allowedBreakMinutes) ||
    rest >= elapsed ||
    rest < 0
  )
    throw new Error(
      `الراحة تكون 0 أو ${allowedBreakMinutes} دقيقة ويجب أن تقل عن مدة الفترة`,
    );
  return elapsed - rest;
}
export function assertPolicyOperationalInterval(
  interval: TimeInterval,
  allowedBreakMinutes: number,
) {
  assertOperationalInterval({ ...interval, breakMinutes: 0 });
  policyIntervalWorkMinutes(interval, allowedBreakMinutes);
}

/** A second paid allowance may be planned once across the morning/evening boundary.
 * Its use is reviewed by administration after the punches are matched. */
export function hasSecondBreakAllocation(
  periods: readonly Pick<TimeInterval, "startTime" | "breakMinutes">[],
  allowance: number,
) {
  const assigned = periods.filter(p => (p.breakMinutes ?? 0) > 0);
  return allowance > 0 && assigned.length === 2 &&
    assigned.every(p => p.breakMinutes === allowance) &&
    new Set(assigned.map(p => operationalClockMinutes(p.startTime.slice(0, 5)) < 720)).size === 2;
}

export type PolicyBreakPunch = {
  id: string;
  eventTimeUtc: string;
  eventType: "break_out" | "break_in";
};
export type PolicyBreakInterval = {
  outUtc: string | null;
  inUtc: string | null;
  outSourceId: string | null;
  inSourceId: string | null;
  interpreted: boolean;
};
export type PolicyBreakResult = {
  observedMinutes: number;
  deductedMinutes: number;
  excessMinutes: number;
  issues: string[];
  intervals: PolicyBreakInterval[];
  trace: string[];
};

/** Derives an interpretation only. It never mutates or fabricates a source punch. */
export function reconcilePolicyBreaks(input: {
  punches: readonly PolicyBreakPunch[];
  expectedMinutes: number;
  checkInUtc: string | null;
  checkOutUtc: string | null;
}): PolicyBreakResult {
  const expected = Math.max(0, input.expectedMinutes);
  const issues: string[] = [],
    trace: string[] = [],
    intervals: PolicyBreakInterval[] = [];
  const seen = new Set<string>();
  const events = [...input.punches]
    .filter((event) => {
      if (seen.has(event.id)) return false;
      seen.add(event.id);
      return true;
    })
    .sort((a, b) => Date.parse(a.eventTimeUtc) - Date.parse(b.eventTimeUtc));
  const start = input.checkInUtc ? Date.parse(input.checkInUtc) : null;
  const end = input.checkOutUtc ? Date.parse(input.checkOutUtc) : null;
  let observed = 0;
  const add = (
    out: number,
    returned: number,
    outId: string | null,
    inId: string | null,
    interpreted: boolean,
  ) => {
    if (
      !Number.isFinite(out) ||
      !Number.isFinite(returned) ||
      returned <= out
    ) {
      issues.push("invalid_break_movements");
      return;
    }
    if ((start !== null && out < start) || (end !== null && returned > end))
      issues.push("break_outside_attendance");
    observed += (returned - out) / 60_000;
    intervals.push({
      outUtc: new Date(out).toISOString(),
      inUtc: new Date(returned).toISOString(),
      outSourceId: outId,
      inSourceId: inId,
      interpreted,
    });
  };
  if (!events.length && expected > 0) {
    issues.push("missing_break_movements");
    trace.push(
      `لم تُسجّل حركات استراحة. حُجزت ${expected} دقيقة من صافي العمل حتى التحقق من استمرار العمل.`,
    );
    intervals.push({
      outUtc: null,
      inUtc: null,
      outSourceId: null,
      inSourceId: null,
      interpreted: true,
    });
  }
  for (let index = 0; index < events.length;) {
    const first = events[index],
      next = events[index + 1];
    const firstTime = Date.parse(first.eventTimeUtc);
    if (!Number.isFinite(firstTime)) {
      issues.push("invalid_break_movements");
      index++;
      continue;
    }
    if (
      next &&
      !(first.eventType === "break_in" && next.eventType === "break_out")
    ) {
      if (first.eventType === next.eventType) {
        const code =
          first.eventType === "break_out"
            ? "duplicate_break_out_corrected"
            : "duplicate_break_in_corrected";
        issues.push(code);
        trace.push(
          first.eventType === "break_out"
            ? "بصمتا خروج متتاليتان؛ فُسّرت الثانية عودة مع حفظ الأصل."
            : "بصمتا عودة متتاليتان؛ فُسّرت الأولى خروجًا مع حفظ الأصل.",
        );
      }
      add(
        firstTime,
        Date.parse(next.eventTimeUtc),
        first.id,
        next.id,
        first.eventType === next.eventType,
      );
      index += 2;
      continue;
    }
    issues.push("incomplete_break_movements");
    if (expected > 0) {
      if (first.eventType === "break_out")
        add(firstTime, firstTime + expected * 60_000, first.id, null, true);
      else add(firstTime - expected * 60_000, firstTime, null, first.id, true);
      trace.push(
        `بصمة استراحة واحدة؛ قُدرت البصمة الأخرى بفارق ${expected} دقيقة.`,
      );
    } else
      trace.push(
        "بصمة استراحة منفردة في فترة دون استراحة مجدولة؛ تحتاج مراجعة.",
      );
    index++;
  }
  // Reserve the allowance in the net-work budget. Paid time and break work
  // are accounted for separately, never as an automatic shift overrun.
  const deducted = Math.max(expected, observed);
  return {
    observedMinutes: minutePrecision(observed),
    deductedMinutes: minutePrecision(deducted),
    excessMinutes: minutePrecision(Math.max(0, observed - expected)),
    issues: [...new Set(issues)],
    intervals,
    trace,
  };
}
