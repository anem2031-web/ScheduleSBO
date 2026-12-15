import { TRPCError } from "@trpc/server";
import { eq, inArray } from "drizzle-orm";
import { z } from "zod";
import {
  workPolicyEvaluations,
  workPolicyReviews,
  type ShiftAssignment,
} from "../../../drizzle/schema";
import type { PolicyClient } from "./policy-storage";

// A makeup attempt is evidence on the existing late case, never a second variance.
const periodEvidence = z.object({
  id: z.number().int().positive(),
  startTime: z.string().regex(/^\d\d:\d\d/),
  endTime: z.string().regex(/^\d\d:\d\d/),
  countedLateMinutes: z.number().positive(),
  excludedMakeupMinutes: z.number().positive(),
  checkInUtc: z.string().datetime({ offset: true }),
  checkOutUtc: z.string().datetime({ offset: true }),
  actualMinutes: z.number().nonnegative(),
  // A separate break discrepancy can coexist with a valid arrival/departure pair.
  status: z.enum(["completed", "needs_review"]),
  excluded: z.literal(false),
});
type Review = typeof workPolicyReviews.$inferSelect;
export const makeupReference = z.object({
  id: z.string().uuid(),
  issueHash: z.string().length(64),
});

export function makeupEvidence(
  result: Record<string, unknown>,
  periodId: number | null,
) {
  if (!periodId || !Array.isArray(result.periods)) return null;
  const parsed = periodEvidence.safeParse(
    result.periods.find((p) => p?.id === periodId),
  );
  if (!parsed.success) return null;
  const p = parsed.data;
  if (p.excludedMakeupMinutes > p.countedLateMinutes) return null;
  return {
    id: p.id,
    startTime: p.startTime.slice(0, 5),
    endTime: p.endTime.slice(0, 5),
    checkInUtc: p.checkInUtc,
    checkOutUtc: p.checkOutUtc,
    excludedMinutes: p.excludedMakeupMinutes,
  };
}

export async function makeupByReview(db: PolicyClient, rows: Review[]) {
  const late = rows.filter(
    (r) => r.kind === "late" && r.periodId && r.status !== "withdrawn",
  );
  const attempts = new Map<
    string,
    NonNullable<ReturnType<typeof makeupEvidence>>
  >();
  if (!late.length) return attempts;
  const evaluations = await db
    .select({
      id: workPolicyEvaluations.id,
      result: workPolicyEvaluations.resultSnapshot,
      workerId: workPolicyEvaluations.workerId,
      workDate: workPolicyEvaluations.workDate,
    })
    .from(workPolicyEvaluations)
    .where(
      inArray(workPolicyEvaluations.id, [
        ...new Set(late.map((r) => r.evaluationId)),
      ]),
    );
  const evidence = new Map(evaluations.map((e) => [e.id, e]));
  for (const review of late) {
    const e = evidence.get(review.evaluationId);
    if (!e || e.workerId !== review.workerId || e.workDate !== review.workDate)
      continue;
    const attempt = makeupEvidence(e.result, review.periodId);
    if (attempt) attempts.set(review.id, attempt);
  }
  return attempts;
}

// Called with the assignment locked, in the same transaction as the chosen action.
export async function lockMakeupReview(
  tx: PolicyClient,
  shift: ShiftAssignment,
  reference: z.infer<typeof makeupReference>,
) {
  const [row] = await tx
    .select()
    .from(workPolicyReviews)
    .where(eq(workPolicyReviews.id, reference.id))
    .for("update");
  const date =
    typeof shift.workDate === "string"
      ? String(shift.workDate).slice(0, 10)
      : shift.workDate.toISOString().slice(0, 10);
  const attempt =
    row &&
    row.issueHash === reference.issueHash &&
    row.status === "awaiting_explanation" &&
    row.workerId === shift.workerId &&
    row.periodId === shift.id &&
    row.workDate === date &&
    (await makeupByReview(tx, [row])).get(row.id);
  if (
    !attempt ||
    attempt.startTime !== shift.startTime.slice(0, 5) ||
    attempt.endTime !== shift.endTime.slice(0, 5)
  )
    throw new TRPCError({
      code: "CONFLICT",
      message: "تغيّرت الفترة أو بصماتها أو تمت معالجة التأخير. حدّث الحالة.",
    });
  return row;
}
