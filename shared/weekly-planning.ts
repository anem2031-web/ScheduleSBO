import { policyCalendarRest } from "./policy-scheduling";
import type { WorkerOvertimePolicy } from "./worker-duty";
import { sundayOf } from "./weekly-schedule";

type EffectiveSettings = {
  required: Map<string, number>;
  restDays: Map<string, number | null>;
  breakOverrides: Map<string, number | null>;
  overtime?: Map<string, WorkerOvertimePolicy>;
  compensated?: Set<string>;
};

/** Required attendance for planning. Credit paid days once, excluding the usual rest day. */
export function weeklyPlan(
  dates: string[],
  settings: EffectiveSettings,
  codeFor: (day: string) => string | undefined,
) {
  const first = dates[0];
  const policy = settings.overtime?.get(first);
  if (
    policy?.mode !== "weekly" ||
    dates.length !== 7 ||
    sundayOf(first) !== first
  )
    return undefined;
  const independent: string[] = [];
  let credit = 0,
    leaveDays = 0;
  for (const day of dates) {
    const code = codeFor(day)?.toUpperCase();
    const usual = settings.restDays.get(day);
    const paid = code === "ANNUAL_LEAVE" || code === "SICK_LEAVE";
    const compensated = settings.compensated?.has(day);
    if (paid || compensated || policyCalendarRest(day, usual, code))
      independent.push(day);
    if (compensated || (paid && !policyCalendarRest(day, usual))) {
      credit +=
        (settings.required.get(day) ?? 0) +
        (settings.breakOverrides.get(day) ?? 0);
      if (!compensated) leaveDays++;
    }
  }
  return {
    target: policy.weeklyMinutes,
    required: leaveDays >= 6 ? 0 : Math.max(0, policy.weeklyMinutes - credit),
    independent,
  };
}
