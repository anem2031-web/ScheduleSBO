import { addCalendarDays, sundayOf } from "./weekly-schedule";

/** Only for historical weeks predating worker overtime policies. */
export const LEGACY_WEEKLY_MINUTES = 63 * 60;
export const WORK_DAYS_PER_WEEK = 6;

export function weeklyTargetMinutes(duty: Pick<WorkerDutyValue, "enteredMinutes">) {
  return duty.enteredMinutes * WORK_DAYS_PER_WEEK;
}

export function weeklyTargetStart(date: string) {
  const sunday = sundayOf(date);
  return date === sunday ? date : addCalendarDays(sunday, 7);
}
export type WorkerOvertimePolicy = {mode:"daily" | "weekly"; weeklyMinutes:number};

export type WorkerDutyInput = {
  requiredDailyHours: number;
  hoursIncludeBreak?: boolean;
  breakMinutes?: number;
};
export type WorkerDutyValue = {
  requiredMinutes: number;
  requiredHoursPerDay: number;
  enteredMinutes: number;
  enteredHours: number;
  requiredDailyHours: number;
  hoursIncludeBreak: boolean;
  breakMinutes: number | null;
};

/** Canonical storage is net work minutes. The entered gross value is never subtracted twice. */
export function normalizeWorkerDuty(input: WorkerDutyInput): WorkerDutyValue {
  if (
    !Number.isFinite(input.requiredDailyHours) ||
    input.requiredDailyHours < 0.5 ||
    input.requiredDailyHours > 24
  )
    throw new Error("أدخل ساعات يومية بين نصف ساعة و24 ساعة");
  if (
    input.breakMinutes !== undefined &&
    (!Number.isInteger(input.breakMinutes) ||
      input.breakMinutes < 0 ||
      input.breakMinutes > 120)
  )
    throw new Error("دقائق الاستراحة يجب أن تكون عددًا صحيحًا بين 0 و120");
  const hoursIncludeBreak = input.hoursIncludeBreak ?? false;
  const breakMinutes = hoursIncludeBreak ? (input.breakMinutes ?? 30) : null;
  const enteredMinutes = Math.round(input.requiredDailyHours * 60);
  const requiredMinutes = enteredMinutes - (breakMinutes ?? 0);
  if (
    hoursIncludeBreak &&
    (breakMinutes! >= enteredMinutes || requiredMinutes < 30)
  )
    throw new Error(
      "يجب أن تبقى نصف ساعة عمل صافية على الأقل بعد طرح الاستراحة من الساعات المدخلة",
    );
  return {
    requiredMinutes,
    requiredHoursPerDay: requiredMinutes / 60,
    enteredMinutes,
    enteredHours: enteredMinutes / 60,
    requiredDailyHours: enteredMinutes / 60,
    hoursIncludeBreak,
    breakMinutes,
  };
}

/** Rebuild the original entered number from net canonical minutes and its own dated metadata. */
export function reconstructWorkerDuty(input: {
  requiredMinutes: number;
  hoursIncludeBreak?: boolean;
  breakMinutes?: number | null;
}): WorkerDutyValue {
  const requiredMinutes = Math.round(input.requiredMinutes);
  const hoursIncludeBreak = input.hoursIncludeBreak ?? false;
  const breakMinutes = hoursIncludeBreak ? (input.breakMinutes ?? 30) : null;
  const enteredMinutes = requiredMinutes + (breakMinutes ?? 0);
  return {
    requiredMinutes,
    requiredHoursPerDay: requiredMinutes / 60,
    enteredMinutes,
    enteredHours: enteredMinutes / 60,
    requiredDailyHours: enteredMinutes / 60,
    hoursIncludeBreak,
    breakMinutes,
  };
}
