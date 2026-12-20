import { operationalDate } from "../../../shared/operational-day";
import { sundayOf } from "../../../shared/weekly-schedule";

/** One authorized operational week. Setting the Railway flag to false ends it earlier. */
export function temporaryPunchEdit(role: string, week: string, today = operationalDate()) {
  return role === "supervisor" && week === "2026-12-20" && sundayOf(today) === week &&
    (process.env.SUPERVISOR_PUNCH_EDIT_OVERRIDE ?? "true") === "true";
}
