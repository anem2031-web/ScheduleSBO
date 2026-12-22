import { randomUUID } from "node:crypto";
import { TRPCError } from "@trpc/server";
import {
  and,
  desc,
  eq,
  gte,
  inArray,
  isNull,
  lte,
  or,
  sql,
  type SQLWrapper,
} from "drizzle-orm";
import {
  workerInactivity as stops,
  workers,
  shiftAssignments,
  overtimes,
  workPolicyReviews,
  workPolicyReviewEvents,
  workPolicyOutbox,
} from "../../../drizzle/schema";
import { operationalDate } from "../../../shared/operational-day";
import type { PolicyClient } from "../policies/policy-storage";

export type StopInterval = { stoppedOn: string; resumedOn: string | null };
export function isStopped(
  intervals: readonly StopInterval[] | undefined,
  day: string,
) {
  return (
    intervals?.some(
      (s) => s.stoppedOn <= day && (!s.resumedOn || day < s.resumedOn),
    ) ?? false
  );
}

// A row is visible when at least part of the selected range was active.
// The day-level filter handles ranges spanning several interruptions.
export function visibleDuring(from: string, to = from) {
  return sql`(( (${workers.isActive}=1 and ${workers.status} in ('active','on_leave'))
    or exists (select 1 from worker_inactivity wi where wi.worker_id=${workers.id}
      and wi.resumed_on is null and wi.stopped_on > ${from}))
    and not exists (select 1 from worker_inactivity wi where wi.worker_id=${workers.id}
      and wi.stopped_on <= ${from} and (wi.resumed_on is null or wi.resumed_on > ${to})))`;
}

export function outsideStop(id: SQLWrapper, date: SQLWrapper | string) {
  return sql`not exists (select 1 from worker_inactivity wi where wi.worker_id=${id}
    and wi.stopped_on<=${date} and (wi.resumed_on is null or wi.resumed_on>${date}))`;
}

export async function readStops(
  db: Pick<PolicyClient, "select">,
  ids: number[],
  from: string,
  to: string,
) {
  const map = new Map<number, StopInterval[]>();
  if (!ids.length) return map;
  const rows = await db
    .select({
      workerId: stops.workerId,
      stoppedOn: stops.stoppedOn,
      resumedOn: stops.resumedOn,
    })
    .from(stops)
    .where(
      and(
        inArray(stops.workerId, ids),
        lte(stops.stoppedOn, to),
        or(isNull(stops.resumedOn), gte(stops.resumedOn, from)),
      ),
    );
  for (const row of rows) {
    if (!map.has(row.workerId)) map.set(row.workerId, []);
    map.get(row.workerId)!.push(row);
  }
  return map;
}

export type WorkerTransition = {
  actorId: number;
  expectedStatus: typeof workers.$inferSelect.status;
  effectiveFrom?: string;
  reason?: string;
};
export function checkStopDate(
  day: string | undefined,
  today: string,
  hire: string | undefined,
  lastReturn: string | null,
) {
  if (
    !day ||
    day > today ||
    (hire && day < hire) ||
    (lastReturn && day < lastReturn)
  ) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        "اختر تاريخ إيقاف من تاريخ التعيين أو آخر عودة وحتى يوم العمل الحالي.",
    });
  }
  return day;
}

// Called under the same worker lock used by schedule writes and evaluations.
export async function transitionWorker(
  tx: PolicyClient,
  id: number,
  status: WorkerTransition["expectedStatus"],
  change: WorkerTransition,
) {
  const [worker] = await tx
    .select()
    .from(workers)
    .where(eq(workers.id, id))
    .for("update");
  if (!worker || worker.status !== change.expectedStatus)
    throw new TRPCError({
      code: "CONFLICT",
      message: "تغيّرت حالة العامل، حدّث البطاقة أولاً.",
    });
  const active = status === "active" || status === "on_leave";
  if (worker.status === status && worker.isActive === active) return active;
  const [last] = await tx
    .select()
    .from(stops)
    .where(eq(stops.workerId, id))
    .orderBy(desc(stops.id))
    .limit(1)
    .for("update");
  const today = operationalDate();
  if (active) {
    if (last && !last.resumedOn)
      await tx
        .update(stops)
        .set({ resumedOn: today, resumedBy: change.actorId })
        .where(eq(stops.id, last.id));
    return true;
  }
  if (last && !last.resumedOn) return false;
  const day = checkStopDate(
    change.effectiveFrom,
    today,
    worker.hireDate?.toISOString().slice(0, 10),
    last?.resumedOn ?? null,
  );
  const reason = change.reason?.trim() || "إيقاف العامل اعتبارًا من " + day;
  await tx
    .insert(stops)
    .values({
      workerId: id,
      stoppedOn: day,
      stoppedBy: change.actorId,
      reason,
    });
  const start = new Date(day + "T00:00:00Z");
  // Actor 0 denotes an audited system operation, never a user foreign key.
  await tx
    .update(shiftAssignments)
    .set({
      status: "cancelled",
      updatedBy: change.actorId || null,
      cancelReason: reason,
    })
    .where(
      and(
        eq(shiftAssignments.workerId, id),
        gte(shiftAssignments.workDate, start),
        inArray(shiftAssignments.status, ["planned", "confirmed"]),
      ),
    );
  await tx
    .update(overtimes)
    .set({
      status: "rejected",
      reviewStatus: "rejected",
      reviewedBy: change.actorId,
      reviewedAt: new Date(),
      decisionNote: reason,
      reviewNote: reason,
    })
    .where(
      and(
        eq(overtimes.workerId, id),
        gte(overtimes.overtimeDate, start),
        eq(overtimes.overtimeKind, "planned"),
        eq(overtimes.status, "pending"),
      ),
    );
  const pending = await tx
    .select()
    .from(workPolicyReviews)
    .where(
      and(
        eq(workPolicyReviews.workerId, id),
        gte(workPolicyReviews.workDate, day),
        inArray(workPolicyReviews.status, [
          "awaiting_explanation",
          "awaiting_hr",
          "awaiting_settlement",
        ]),
      ),
    )
    .for("update");
  if (pending.length) {
    await tx
      .update(workPolicyReviews)
      .set({
        status: "withdrawn",
        resolutionNote: reason,
        resolvedBy: change.actorId,
        resolvedAt: new Date(),
      })
      .where(
        inArray(
          workPolicyReviews.id,
          pending.map((r) => r.id),
        ),
      );
    await tx
      .insert(workPolicyReviewEvents)
      .values(
        pending.map((r) => ({
          id: randomUUID(),
          reviewId: r.id,
          actorId: change.actorId,
          action: "withdrawn",
          beforeSnapshot: { ...r },
          afterSnapshot: { status: "withdrawn", stoppedOn: day },
          reason,
        })),
      );
  }
  await tx
    .update(workPolicyOutbox)
    .set({
      status: "completed",
      completedAt: new Date(),
      lastError: "STALE: " + reason.slice(0, 220),
    })
    .where(
      and(
        eq(workPolicyOutbox.workerId, id),
        gte(workPolicyOutbox.workDate, day),
        eq(workPolicyOutbox.status, "pending"),
        inArray(workPolicyOutbox.action, [
          "notify_supervisor",
          "notify_shift_correction",
          "cancel_evening_period",
        ]),
      ),
    );
  return false;
}
