import { TRPCError } from "@trpc/server";
import { and, eq, inArray } from "drizzle-orm";
import {
  auditLogs,
  notifications,
  overtimes,
  overtimeReasons,
  shiftAssignments,
  workers,
} from "../../../drizzle/schema";
import {
  evaluateWorkersForRange,
  type PolicyDayEvaluation,
} from "../policies/policy-evaluation";
import {
  policyContentHash,
  type PolicyClient,
} from "../policies/policy-storage";
import { auditObject } from "./overtime-workflow";
import { riyadhParts } from "../../../shared/operational-day";

export type SettlementPart = "planned" | "overrun";
export const ACTUAL_SETTLEMENT = "actual_settlement";
export function settlementEvidence(
  day: PolicyDayEvaluation | undefined,
  assignmentId: number,
) {
  const p = day?.result.periods.find((p) => p.id === assignmentId);
  if (
    !p ||
    !p.checkOutUtc ||
    p.actualMinutes === null ||
    p.excluded ||
    p.isTakeoverBackup ||
    p.status !== "completed"
  )
    return null;
  const actual = Math.max(0, Math.floor(p.overtimeMinutes));
  const planned = Math.min(
    actual,
    Math.max(0, Math.floor(p.plannedMinutes - p.regularQuotaMinutes)),
  );
  return {
    planned,
    overrun: actual - planned,
    checkOutUtc: p.checkOutUtc,
    fingerprint: policyContentHash({
      required: day!.result.requiredMinutes,
      id: p.id,
      supervisor: p.supervisorId,
      start: p.startTime,
      end: p.endTime,
      in: p.checkInUtc,
      out: p.checkOutUtc,
      net: p.actualMinutes,
      regular: p.regularMinutes,
      actual,
      planned,
    }),
  };
}
export function actualSettlementEvent(events: { newValues?: unknown }[]) {
  return events
    .map((e) => auditObject(e.newValues))
    .find((e) => e.origin === ACTUAL_SETTLEMENT);
}
export async function currentSettlement(
  workerId: number,
  workDate: string,
  assignmentId: number,
) {
  const days = await evaluateWorkersForRange([workerId], workDate, workDate);
  return settlementEvidence(days?.get(workerId)?.get(workDate), assignmentId);
}
export async function assertSettlementCurrent(
  row: typeof overtimes.$inferSelect,
  event: Record<string, any>,
) {
  const day =
    typeof (row.overtimeDate as string | Date) === "string"
      ? String(row.overtimeDate).slice(0, 10)
      : row.overtimeDate.toISOString().slice(0, 10);
  const current = await currentSettlement(row.workerId, day, row.assignmentId!);
  const part = event.settlementPart as SettlementPart;
  if (
    !current ||
    !["planned", "overrun"].includes(part) ||
    current.fingerprint !== event.evidenceFingerprint ||
    current[part] !== Math.round(Number(row.hours) * 60)
  )
    throw new TRPCError({
      code: "CONFLICT",
      message: "تغيرت البصمة أو الخطة؛ راجع تسوية الإضافي قبل اعتمادها",
    });
}

/** The caller verifies scope and locks the worker; each part is recorded once. */
export async function createActualSettlement(
  tx: PolicyClient,
  input: {
    assignment: typeof shiftAssignments.$inferSelect;
    part: SettlementPart;
    actorId: number;
    reason: string;
    initialDecision?: boolean;
    sourceSnapshot: Record<string, unknown>;
  },
) {
  const a = input.assignment;
  if (!["confirmed", "completed"].includes(a.status))
    throw new TRPCError({
      code: "CONFLICT",
      message: "تسوية الإضافي الفعلي تتطلب جدولًا معتمدًا",
    });
  const day = a.workDate.toISOString().slice(0, 10);
  const evidence = await currentSettlement(a.workerId, day, a.id);
  if (!evidence || evidence[input.part] <= 0)
    throw new TRPCError({
      code: "CONFLICT",
      message: "لا توجد زيادة مكتملة ومثبتة من هذا النوع بعد الانصراف",
    });
  const existing = await tx
    .select()
    .from(overtimes)
    .where(
      and(
        eq(overtimes.assignmentId, a.id),
        eq(overtimes.overtimeKind, "actual"),
      ),
    )
    .for("update");
  const events = existing.length
    ? await tx
        .select()
        .from(auditLogs)
        .where(
          and(
            eq(auditLogs.entityType, "overtime"),
            inArray(
              auditLogs.entityId,
              existing.map((r) => r.id),
            ),
          ),
        )
    : [];
  // Legacy actual requests can cover the same elapsed time; require review before creating another.
  if (
    existing.some((row) => {
      const event = actualSettlementEvent(
        events.filter((e) => e.entityId === row.id),
      );
      return !event || event.settlementPart === input.part;
    })
  )
    throw new TRPCError({
      code: "CONFLICT",
      message: "يوجد طلب فعلي لهذه الزيادة؛ راجع الطلب الموجود بدل تكراره",
    });
  await tx
    .insert(overtimeReasons)
    .values({
      code: "ACTUAL_SETTLEMENT",
      reasonAr: "تسوية الإضافي بعد بصمة الانصراف",
    })
    .onDuplicateKeyUpdate({
      set: { reasonAr: "تسوية الإضافي بعد بصمة الانصراف" },
    });
  const [reason] = await tx
    .select()
    .from(overtimeReasons)
    .where(eq(overtimeReasons.code, "ACTUAL_SETTLEMENT"));
  const reviewed = input.initialDecision !== undefined;
  const values = {
    workerId: a.workerId,
    assignmentId: a.id,
    overtimeKind: "actual" as const,
    overtimeDate: a.workDate,
    requestedBy: input.actorId,
    requestedStartTime: a.startTime,
    requestedEndTime: (() => {
      const minute=riyadhParts(new Date(evidence.checkOutUtc)).minutes;
      return `${String(Math.floor(minute/60)).padStart(2,"0")}:${String(minute%60).padStart(2,"0")}`;
    })(),
    originalEndTime: a.endTime,
    hours: (evidence[input.part] / 60).toFixed(2),
    reasonId: reason.id,
    reasonText: input.reason,
    hourlyRate: "0",
    totalAmount: "0",
    reviewStatus: reviewed
      ? input.initialDecision
        ? ("approved" as const)
        : ("rejected" as const)
      : ("pending" as const),
    status:
      input.initialDecision === false
        ? ("rejected" as const)
        : ("pending" as const),
    reviewedBy: reviewed ? input.actorId : null,
    reviewedAt: reviewed ? new Date() : null,
    reviewNote: reviewed ? input.reason : null,
  };
  const [{ id }] = await tx.insert(overtimes).values(values).$returningId();
  await tx
    .insert(auditLogs)
    .values({
      entityType: "overtime",
      entityId: id,
      action: "create",
      performedBy: input.actorId,
      reason: input.reason,
      newValues: JSON.stringify({
        ...values,
        stage: "request_created",
        origin: ACTUAL_SETTLEMENT,
        settlementPart: input.part,
        evidenceFingerprint: evidence.fingerprint,
        sourceSnapshot: input.sourceSnapshot,
      }),
    });
  if (!reviewed)
    await tx
      .insert(notifications)
      .values({
        userId: a.supervisorId,
        title: "الإضافي الفعلي يحتاج تبريرك بعد الانصراف",
        message: `الطلب #${id}: ${evidence[input.part]} دقيقة ${input.part === "planned" ? "من الزيادة المخططة" : "تجاوزت الجدول"}.`,
        type: "info",
        actionUrl: "/overtime",
      });
  return { id, status: values.status, reviewStatus: values.reviewStatus };
}
