/** Only a summary is exposed to scheduling. Raw device records stay in attendance. */
export const restEvidenceStates = [
  "future",
  "worked",
  "corrected",
  "incomplete",
  "no_punches",
  "partial",
  "unavailable",
  "unlinked",
  "conflict",
] as const;
export type RestEvidenceState = (typeof restEvidenceStates)[number];
export type RestEvidence = {
  state: RestEvidenceState;
  checkedAt: string;
  entries: number;
  exits: number;
};

export function requiresAttendanceReview(state: RestEvidenceState) {
  return state !== "future" && state !== "worked" && state !== "corrected";
}
