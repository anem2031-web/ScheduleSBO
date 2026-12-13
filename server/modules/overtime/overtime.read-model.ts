import type { ShiftOvertimeView } from "../../../shared/shifts";
import { listOvertime } from "./overtime.service";

/** Public read facade preserves the existing permission, supervisor and cost snapshot rules. */
export async function readShiftsOvertime(
  actor: Parameters<typeof listOvertime>[0],
  workerIds: number[],
  fromDate: string,
  toDate: string,
) {
  if (!workerIds.length) return [];
  const allowed = new Set(workerIds);
  const result = await listOvertime(actor, { fromDate, toDate }, { shiftWorkerIds: workerIds });
  return result.items
    .filter((item) => allowed.has(item.workerId) && item.assignmentId != null)
    .map((item) => ({
      workerId: item.workerId,
      assignmentId: item.assignmentId!,
      date: item.overtimeDate,
      value: {
        id: item.id,
        kind: item.overtimeKind,
        ...(item.settlementPart === "break_work" && {workedBreak:true}),
        status:
          item.status === "approved" || item.status === "paid"
            ? "approved"
            : item.status === "rejected" || item.reviewStatus === "rejected"
              ? "rejected"
              : item.reopened
                ? "reopened"
                : item.reviewStatus === "approved"
                  ? "pending_hr"
                  : "pending_supervisor",
        requestedMinutes: item.totalMinutes,
        approvedMinutes:
          item.status === "approved" || item.status === "paid"
            ? item.totalMinutes
            : null,
      } satisfies ShiftOvertimeView,
    }));
}
