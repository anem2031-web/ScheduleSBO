import { sql, type SQLWrapper } from "drizzle-orm";
import { supervisorAssignments } from "../../drizzle/schema";

// A range can include workers supervised for only part of it. Match the same
// day as assertWorkerInScope on writes without issuing a query per worker.
export function supervisorOnWorkDate(
  actor: { id: number; role: string },
  worker: SQLWrapper,
  day: SQLWrapper,
) {
  if (actor.role !== "supervisor") return undefined;
  return sql`EXISTS (
    SELECT 1 FROM ${supervisorAssignments}
    WHERE ${supervisorAssignments.workerId} = ${worker}
      AND ${supervisorAssignments.supervisorId} = ${actor.id}
      AND ${supervisorAssignments.effectiveFrom} <= ${day}
      AND (${supervisorAssignments.effectiveTo} IS NULL OR ${supervisorAssignments.effectiveTo} >= ${day})
  )`;
}
