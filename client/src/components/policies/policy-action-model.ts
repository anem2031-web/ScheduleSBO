export type PolicyActionRow = {
  id: string;
  action: string;
  status: string;
  attempts: number;
  lastError: string | null;
  createdAt: Date | string;
  completedAt: Date | string | null;
  workerId: number;
  workDate: string;
  name?: string | null;
  nameEn?: string | null;
  nameUr?: string | null;
  employeeId?: string | null;
};

export function displayedActionStatus(row: PolicyActionRow) {
  return row.status === "completed" && row.lastError?.startsWith("STALE:")
    ? "superseded"
    : row.status;
}

/** Compare with the policy effective immediately before this version, not array order. */
export function previousPolicyVersion<T extends { effectiveFrom: string }>(
  versions: readonly T[],
  version: T,
): T | undefined {
  return versions
    .filter((row) => row.effectiveFrom < version.effectiveFrom)
    .sort((a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom))[0];
}

/** Known operational messages are safe for reviewers; raw driver errors are not useful UI. */
export function policyActionNote(note: string | null): string | null {
  if (!note || !/^(NOT_SENT|UNKNOWN|STALE):/.test(note)) return null;
  return note.replace(/^(NOT_SENT|UNKNOWN|STALE):\s*/, "");
}
