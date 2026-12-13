import { z } from "zod";
import { isCalendarDate } from "./weekly-schedule";

export const breakSlots = z.array(z.number().int().min(1).max(120)).max(6);
export const breakPolicyInput = z
  .object({
    scope: z.enum(["organization", "center", "department", "worker"]),
    targetId: z.number().int().nonnegative(),
    effectiveFrom: z.string().refine(isCalendarDate),
    slots: breakSlots.nullable(),
    graceMinutes: z.number().int().min(0).max(60),
    reason: z.string().trim().min(3).max(1000),
  })
  .strict()
  .refine((row) => (row.scope === "organization") === (row.targetId === 0));
export type BreakRule = Omit<z.infer<typeof breakPolicyInput>, "reason"> & {
  id: number;
};
export type BreakPlan = {
  slots: number[];
  graceMinutes: number;
  ruleId: number | null;
  frozen: boolean;
};
export type BreakProfile = {
  workerId: number;
  centerId?: number | null;
  departmentId?: number | null;
  override?: number | null;
};

export function resolveBreakPlan(
  rules: readonly BreakRule[],
  day: string,
  profile: BreakProfile,
  base: { breakMinutes: number; breakGraceMinutes: number },
): BreakPlan {
  const targets = {
    worker: profile.workerId,
    department: profile.departmentId,
    center: profile.centerId,
    organization: 0,
  };
  for (const scope of [
    "worker",
    "department",
    "center",
    "organization",
  ] as const) {
    const latest = rules
      .filter(
        (row) =>
          row.scope === scope &&
          row.targetId === targets[scope] &&
          row.effectiveFrom <= day,
      )
      .sort(
        (a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom) || b.id - a.id,
      )[0];
    if (latest?.slots != null) {
      const slots = [...latest.slots];
      // Preserve an explicit personal duration configured on the worker card.
      if (scope !== "worker" && profile.override != null) {
        if (!profile.override) slots.length = 0;
        else if (slots.length) slots[0] = profile.override;
      }
      return {
        slots,
        graceMinutes: latest.graceMinutes,
        ruleId: latest.id,
        frozen: false,
      };
    }
  }
  const minutes = profile.override ?? base.breakMinutes;
  return {
    slots: minutes ? [minutes] : [],
    graceMinutes: base.breakGraceMinutes,
    ruleId: null,
    frozen: false,
  };
}

// Consume each allowance once across all supervisors. The order of entry is immaterial.
export function remainingBreaks(
  slots: readonly number[],
  periods: readonly { breakMinutes?: number | null }[],
) {
  const left = [...slots];
  for (const period of periods) {
    if (!period.breakMinutes) continue;
    const index = left.indexOf(period.breakMinutes);
    if (index === -1) return null;
    left.splice(index, 1);
  }
  return left;
}

export function allowedIntervalBreak(
  slots: readonly number[],
  minutes?: number | null,
) {
  return minutes && slots.includes(minutes) ? minutes : (slots[0] ?? 0);
}

export function breakConflict(day: string, slots: readonly number[]) {
  return slots.length
    ? `استراحات يوم ${day} تتجاوز العدد أو المدة المعتمدة للعامل عبر جميع المشرفين. المسموح بالدقائق: ${slots.join(" + ")}.`
    : `الاستراحة غير مفعلة للعامل يوم ${day}.`;
}
