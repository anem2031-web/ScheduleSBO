import { sql } from "drizzle-orm";
import { shiftAssignments, timeBalances } from "../../../drizzle/schema";
import type { PolicyClient } from "../policies/policy-storage";

type Assignment = typeof shiftAssignments.$inferInsert;

/** Existing slots were read FOR UPDATE and their owner and status verified.
 * Never upsert a new start time: a concurrent collision must abort the save.
 */
export async function writeBulkSlots(tx: PolicyClient, rows: Assignment[]) {
  const existing = rows.filter((row) => row.id != null);
  const fresh = rows.filter((row) => row.id == null);
  if (existing.length) {
    await tx
      .insert(shiftAssignments)
      .values(existing)
      .onDuplicateKeyUpdate({
        set: {
          periodId: sql`values(periodId)`,
          shiftTemplateId: sql`values(shiftTemplateId)`,
          costCenterId: sql`values(costCenterId)`,
          locationId: sql`values(locationId)`,
          departmentId: sql`values(departmentId)`,
          jobTitleId: sql`values(jobTitleId)`,
          endTime: sql`values(endTime)`,
          crossesMidnight: sql`values(crossesMidnight)`,
          plannedMinutes: sql`values(plannedMinutes)`,
          breakMinutes: sql`values(breakMinutes)`,
          status: sql`values(status)`,
          cancelReason: null,
          updatedBy: sql`values(updatedBy)`,
        },
      });
  }
  if (fresh.length) await tx.insert(shiftAssignments).values(fresh);
}

/** Keep the executed minutes on existing balances, exactly as a single edit does. */
export async function writeBulkBalances(
  tx: PolicyClient,
  rows: (typeof timeBalances.$inferInsert)[],
) {
  if (!rows.length) return;
  await tx
    .insert(timeBalances)
    .values(rows)
    .onDuplicateKeyUpdate({
      set: {
        scheduledMinutes: sql`values(scheduledMinutes)`,
        requiredMinutes: sql`values(requiredMinutes)`,
        remainingMinutes: sql`values(remainingMinutes)`,
        lastRecalculatedAt: new Date(),
      },
    });
}
