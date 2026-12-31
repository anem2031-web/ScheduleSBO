import { addCalendarDays, isCalendarDate, sundayOf } from "./weekly-schedule";
import { operationalClockMinutes } from "./operational-day";

export const administrativeRole = (role: string) => role === "admin" || role === "hr_admin";

export function latestDatedEntries<T>(rows: T[], key: (row:T)=>string, id:(row:T)=>number): T[] {
  const current = new Map<string,T>();
  for (const row of rows) { const previous=current.get(key(row)); if (!previous || id(row)>id(previous)) current.set(key(row),row); }
  return Array.from(current.values());
}

/** Date restrictions apply to a dated assignment, never to a worker's permanent card. */
export function scheduleEditProblem(input: {
  role: string; workDate: string; today: string; existing: boolean; draft?: boolean; reason?: string;
  initialWeek?: boolean;
  temporaryPunchEdit?: boolean;
  selectedConfirmedPeriod?: boolean;
}): string | null {
  if (!isCalendarDate(input.workDate) || !isCalendarDate(input.today)) return "تاريخ الدوام غير صحيح";
  if (input.workDate < input.today) {
    if (input.role === "supervisor" && input.temporaryPunchEdit &&
        sundayOf(input.workDate) <= sundayOf(input.today)) return null;
    if (input.role === "supervisor" && input.initialWeek && !input.existing &&
        sundayOf(input.workDate) === sundayOf(input.today)) return null;
    if (!administrativeRole(input.role)) return "تصحيح جدول يوم انتهى متاح للشؤون الإدارية فقط";
    if ((input.reason?.trim().length ?? 0) < 3) return "اكتب سبب تصحيح جدول اليوم المنتهي";
  }
  if (input.role === "supervisor" && input.existing && !input.draft) {
    const currentWeek = sundayOf(input.today);
    if (sundayOf(input.workDate) > currentWeek &&
        !(input.selectedConfirmedPeriod && sundayOf(input.workDate) === addCalendarDays(currentWeek, 7)))
      return "بعد الأسبوع الحالي يمكنك تعديل فترة محددة من فتراتك في الأسبوع القادم فقط";
  }
  return null;
}

/** An earlier start carries an unchanged end earlier by the same amount. */
export function advanceScheduledStart(previous: { startTime: string; endTime: string }, next: { startTime: string; endTime: string }) {
  const delta = operationalClockMinutes(previous.startTime) - operationalClockMinutes(next.startTime);
  if (delta <= 0 || next.endTime.slice(0, 5) !== previous.endTime.slice(0, 5)) return next;
  const end = (operationalClockMinutes(previous.endTime) - delta + 1440) % 1440;
  return { ...next, endTime: `${String(Math.floor(end / 60)).padStart(2, "0")}:${String(end % 60).padStart(2, "0")}` };
}

/** A dated work-day override takes precedence over the usual rest weekday. */
export function policyCalendarRest(date: string, usualRestDay: number | null | undefined, calendarCode?: string | null) {
  const code = calendarCode?.toUpperCase();
  if (code === "WORKDAY_OVERRIDE") return false;
  if (["REST", "REST_DAY", "WEEKLY_REST"].includes(code ?? "")) return true;
  if (code && /LEAVE|HOLIDAY/.test(code)) return false;
  return usualRestDay !== null && usualRestDay !== undefined && new Date(`${date}T00:00:00Z`).getUTCDay() === usualRestDay;
}
