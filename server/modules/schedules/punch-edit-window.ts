import { operationalDate } from "../../../shared/operational-day";
import { isCalendarDate, sundayOf } from "../../../shared/weekly-schedule";

/** Temporary operating mode. The writer separately locks and validates the period. */
export function directRestSwap(week: string, today = operationalDate()) {
  return isCalendarDate(week) && sundayOf(week) === week && week <= sundayOf(today) &&
    (process.env.SUPERVISOR_PUNCH_EDIT_OVERRIDE ?? "true") === "true";
}

export function temporaryPunchEdit(role: string, week: string, today = operationalDate()) {
  return role === "supervisor" && directRestSwap(week, today);
}
