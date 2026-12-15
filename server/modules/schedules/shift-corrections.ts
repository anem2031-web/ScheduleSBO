import { TRPCError } from "@trpc/server";
import { randomUUID } from "node:crypto";
import { lockMakeupReview, makeupReference } from "../policies/late-makeup";
import { requirePolicyExplanation } from "../policies/policy-access";
import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import { z } from "zod";
import {
  auditLogs,
  notifications,
  requests,
  shiftAssignments,
  supervisorAssignments,
  userRoles,
  rolePermissions,
  permissions,
  userAccessScopes,
  users,
  workers,
  workerScheduleSettings,
  workPolicyReviews,
  workPolicyReviewEvents,
  branches,
  type ShiftAssignment,
  type Request,
} from "../../../drizzle/schema";
import { operationalDate } from "../../../shared/operational-day";
import { administrativeRole } from "../../../shared/policy-scheduling";
import {
  activeSupervisorLink,
  assertOperationalInterval,
  sundayOf,
} from "../../../shared/weekly-schedule";
import { getDb } from "../../shared/db";
import * as rbac from "../../shared/rbac";
import {
  policyContentHash,
  type PolicyClient,
} from "../policies/policy-storage";
import { centerMatches } from "./work-destination";

type Actor = Pick<
  rbac.AuthorizedUser,
  "id" | "role" | "permissions" | "accessScope"
>;
const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const positive = z.number().int().positive();
const reason = z.string().trim().min(3).max(1000);
const shiftIdentity = z.object({
  assignmentId: positive,
  workerId: positive,
  originalStart: clock,
  originalEnd: clock,
});
export const confirmLateInput = shiftIdentity.extend({
  makeup: makeupReference,
});
export const correctionInput = shiftIdentity.extend({
  makeup: makeupReference.optional(),
  proposed: z.object({ startTime: clock, endTime: clock }).nullable(),
  reason,
});
export const decisionInput = z.object({
  id: positive,
  approve: z.boolean(),
  note: reason,
});
const snapshot = z.object({
  kind: z.literal("schedule_start_v1"),
  originalStart: clock,
  originalEnd: clock,
  fingerprint: z.string(),
  centerId: positive.nullable(),
});
const day = (d: Date | string) =>
  typeof d === "string" ? d.slice(0, 10) : d.toISOString().slice(0, 10);
const url = (date: string) =>
  "/schedules?weekStart=" + sundayOf(date) + "&corrections=1";
const conflict = (message: string): never => {
  throw new TRPCError({ code: "CONFLICT", message });
};
function requireAccess(actor: Actor, review: boolean) {
  if (review ? !administrativeRole(actor.role) : actor.role !== "supervisor")
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "لا تملك صلاحية هذا الإجراء",
    });
  rbac.requirePermission(actor, rbac.SCHEDULE_UPDATE);
  if (review) rbac.requirePermission(actor, rbac.SCHEDULE_APPROVE);
}
async function database() {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  return db;
}
const correctionRows = and(
  eq(requests.requestType, "correction"),
  isNull(requests.leaveKind),
);
async function currentCenter(tx: PolicyClient, row: ShiftAssignment) {
  if (row.costCenterId != null) return row.costCenterId;
  const [card] = await tx
    .select({ branch: workerScheduleSettings.branch })
    .from(workerScheduleSettings)
    .where(eq(workerScheduleSettings.workerId, row.workerId));
  if (!card?.branch) return null;
  return (
    (await tx.select().from(branches)).find((c) =>
      centerMatches(c, card.branch),
    )?.id ?? null
  );
}

export function submitCorrection(
  actor: Actor,
  input: z.infer<typeof correctionInput>,
) {
  return handleShiftDecision(actor, { ...input, action: "correct" });
}

export function confirmLateArrival(
  actor: Actor,
  input: z.infer<typeof confirmLateInput>,
) {
  requirePolicyExplanation(actor);
  return handleShiftDecision(actor, { ...input, action: "confirm" });
}

async function handleShiftDecision(
  actor: Actor,
  input:
    | (z.infer<typeof correctionInput> & { action: "correct" })
    | (z.infer<typeof confirmLateInput> & { action: "confirm" }),
) {
  requireAccess(actor, false);
  if (input.makeup) rbac.requirePermission(actor, rbac.ATTENDANCE_READ);
  const db = await database();
  return db.transaction(async (tx) => {
    const [worker] = await tx
      .select({ id: workers.id })
      .from(workers)
      .where(eq(workers.id, input.workerId))
      .for("update");
    const links = await tx
      .select()
      .from(supervisorAssignments)
      .where(
        and(
          eq(supervisorAssignments.workerId, input.workerId),
          eq(supervisorAssignments.supervisorId, actor.id),
        ),
      )
      .for("update");
    const [row] = await tx
      .select()
      .from(shiftAssignments)
      .where(
        and(
          eq(shiftAssignments.id, input.assignmentId),
          eq(shiftAssignments.workerId, input.workerId),
          eq(shiftAssignments.supervisorId, actor.id),
          inArray(shiftAssignments.status, [
            "planned",
            "confirmed",
            "completed",
          ]),
        ),
      )
      .for("update");
    if (
      !worker ||
      !row ||
      !links.some((l) =>
        activeSupervisorLink(
          {
            effectiveFrom: day(l.effectiveFrom),
            effectiveTo: l.effectiveTo ? day(l.effectiveTo) : null,
          },
          day(row.workDate),
        ),
      )
    )
      throw new TRPCError({
        code: "FORBIDDEN",
        message: "يمكن طلب تصحيح فتراتك فقط لعامل مرتبط بك في يوم العمل",
      });
    const date = day(row.workDate);
    if (date > operationalDate())
      conflict("استخدم تعديل الجدول للفترات المستقبلية");
    const centerId = await currentCenter(tx, row);
    rbac.requireCostCenter(actor, centerId);
    if (
      row.startTime.slice(0, 5) !== input.originalStart ||
      row.endTime.slice(0, 5) !== input.originalEnd
    )
      conflict("تغيّر الوقت الأصلي. حدّث الجدول قبل تقديم الطلب");
    if (input.action === "correct" && input.proposed) {
      if (
        input.proposed.startTime === input.originalStart &&
        input.proposed.endTime === input.originalEnd
      )
        conflict("اكتب وقتًا مختلفًا عن الفترة الحالية");
      try {
        assertOperationalInterval({
          ...input.proposed,
          breakMinutes: row.breakMinutes,
        });
      } catch (e) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: (e as Error).message,
        });
      }
    }
    const pending = await tx
      .select()
      .from(requests)
      .where(
        and(
          correctionRows,
          eq(requests.assignmentId, row.id),
          eq(requests.status, "pending"),
        ),
      )
      .for("update");
    if (pending.some((r) => snapshot.safeParse(r.attachments).success))
      conflict("يوجد طلب تصحيح لهذه الفترة بانتظار القرار");
    if (input.action === "confirm") {
      const review = await lockMakeupReview(tx, row, input.makeup);
      // This is the supervisor's explanation only. The roster, punches and
      // HR decision remain unchanged. Repeated submissions share the case lock.
      const now = new Date();
      const explanation =
        "تثبيت التأخير حسب الجدول المعتمد. لم أطلب تغيير موعد الفترة.";
      const next = {
        status: "awaiting_hr",
        explanation,
        explainedBy: actor.id,
        explainedAt: now,
        updatedAt: now,
      };
      await tx
        .update(workPolicyReviews)
        .set(next)
        .where(eq(workPolicyReviews.id, review.id));
      await tx.insert(workPolicyReviewEvents).values({
        id: randomUUID(),
        reviewId: review.id,
        actorId: actor.id,
        action: "explained",
        beforeSnapshot: { ...review },
        afterSnapshot: next,
        reason: explanation,
      });
      return { id: row.id };
    }
    if (input.makeup) {
      await lockMakeupReview(tx, row, input.makeup);
      if (!input.proposed) conflict("تصحيح الدوام يتطلب تحديد الوقت الجديد");
    }
    const data = snapshot.parse({
      kind: "schedule_start_v1",
      originalStart: input.originalStart,
      originalEnd: input.originalEnd,
      centerId,
      fingerprint: policyContentHash(row),
    });
    const [created] = await tx
      .insert(requests)
      .values({
        workerId: row.workerId,
        requestType: "correction",
        requestDate: row.workDate,
        assignmentId: row.id,
        submittedBy: actor.id,
        reason: input.reason,
        attachments: data,
        startTime: input.proposed?.startTime ?? null,
        endTime: input.proposed?.endTime ?? null,
      })
      .$returningId();
    await tx.insert(auditLogs).values({
      entityType: "shift_correction",
      entityId: created.id,
      action: "create",
      performedBy: actor.id,
      reason: input.reason,
      oldValues: data,
      newValues: { assignmentId: row.id, proposed: input.proposed },
    });
    const reviewers = await tx
      .select({
        id: users.id,
        role: users.role,
        centers: userAccessScopes.costCenterIds,
      })
      .from(users)
      .leftJoin(userAccessScopes, eq(userAccessScopes.userId, users.id))
      .where(
        and(
          eq(users.isActive, true),
          inArray(users.role, ["admin", "hr_admin"]),
        ),
      );
    const grants = reviewers.length
      ? await tx
          .select({ id: userRoles.userId, code: permissions.code })
          .from(userRoles)
          .leftJoin(
            rolePermissions,
            eq(rolePermissions.roleId, userRoles.roleId),
          )
          .leftJoin(
            permissions,
            eq(permissions.id, rolePermissions.permissionId),
          )
          .where(
            inArray(
              userRoles.userId,
              reviewers.map((r) => r.id),
            ),
          )
      : [];
    const recipients = reviewers.filter((r) => {
      const own = grants.filter((g) => g.id === r.id);
      const user = {
        role: r.role,
        permissions: own.length
          ? own.flatMap((g) => (g.code ? [g.code.replace(".", ":")] : []))
          : undefined,
        accessScope: r.centers == null ? null : { costCenterIds: r.centers },
      };
      return (
        rbac.isCostCenterAllowed(user, centerId) &&
        rbac.hasPermission(user, rbac.SCHEDULE_UPDATE) &&
        rbac.hasPermission(user, rbac.SCHEDULE_APPROVE) &&
        rbac.hasPermission(user, rbac.SCHEDULE_READ)
      );
    });
    if (!recipients.length)
      conflict("لا يوجد مسؤول مخوّل باعتماد التعديل لهذا المركز");
    await tx.insert(notifications).values(
      recipients.map((r) => ({
        userId: r.id,
        title: "طلب تصحيح فترة دوام",
        message: `طلب رقم ${created.id} ليوم ${date} بانتظار قرارك.`,
        actionUrl: url(date),
      })),
    );
    return created;
  });
}

export async function listCorrections(actor: Actor, assignmentId?: number) {
  const review = actor.role !== "supervisor";
  requireAccess(actor, review);
  const db = await database();
  const rows = await db
    .select({
      row: requests,
      worker: workers.nameAr,
      employeeId: workers.employeeId,
      supervisor: users.name,
    })
    .from(requests)
    .innerJoin(workers, eq(workers.id, requests.workerId))
    .innerJoin(users, eq(users.id, requests.submittedBy))
    .where(
      and(
        correctionRows,
        assignmentId == null
          ? undefined
          : eq(requests.assignmentId, assignmentId),
        review ? undefined : eq(requests.submittedBy, actor.id),
      ),
    )
    .orderBy(desc(requests.id));
  const visible = rows.flatMap(({ row, worker, employeeId, supervisor }) => {
    const meta = snapshot.safeParse(row.attachments);
    if (!meta.success || !rbac.isCostCenterAllowed(actor, meta.data.centerId))
      return [];
    return [
      {
        id: row.id,
        assignmentId: row.assignmentId,
        worker,
        employeeId,
        supervisor,
        date: day(row.requestDate),
        originalStart: meta.data.originalStart,
        originalEnd: meta.data.originalEnd,
        startTime: row.startTime,
        endTime: row.endTime,
        reason: row.reason,
        status: row.status,
        note: row.decisionNote,
      },
    ];
  });
  if (assignmentId != null) return visible.slice(0, 1);
  return [
    ...visible.filter((r) => r.status === "pending"),
    ...visible.filter((r) => r.status !== "pending").slice(0, 50),
  ];
}

function pendingCorrection(actor: Actor, row: Request | undefined) {
  requireAccess(actor, true);
  const meta = snapshot.safeParse(row?.attachments);
  if (
    !row ||
    !row.assignmentId ||
    !meta.success ||
    row.requestType !== "correction" ||
    row.leaveKind ||
    row.submittedBy === actor.id
  )
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "تعذرت مراجعة طلب التصحيح",
    });
  rbac.requireCostCenter(actor, meta.data.centerId);
  if (row.status !== "pending") conflict("سبق اتخاذ قرار لهذا الطلب");
  return meta.data;
}
export async function prepareApproval(actor: Actor, id: number) {
  requireAccess(actor, true);
  const db = await database();
  const [row] = await db.select().from(requests).where(eq(requests.id, id));
  const meta = pendingCorrection(actor, row);
  const [original] = await db
    .select()
    .from(shiftAssignments)
    .where(eq(shiftAssignments.id, row.assignmentId!));
  if (!original || policyContentHash(original) !== meta.fingerprint)
    conflict("تغيرت الفترة. ارفض الطلب واطلب تصحيحًا محدثًا");
  return {
    requestId: id,
    assignmentId: original.id,
    fingerprint: policyContentHash(row),
    supervisorId: row.submittedBy,
    weekStart: sundayOf(day(row.requestDate)),
    changes: [
      {
        workerId: row.workerId,
        workDate: day(row.requestDate),
        intervals:
          row.startTime && row.endTime
            ? [
                {
                  startTime: row.startTime,
                  endTime: row.endTime,
                  preserveEndTime: true,
                  breakMinutes: original.breakMinutes,
                  costCenterId: original.costCenterId ?? undefined,
                  departmentId: original.departmentId ?? undefined,
                  locationId: original.locationId ?? undefined,
                  jobTitleId: original.jobTitleId,
                },
              ]
            : [],
      },
    ],
  };
}
export type CorrectionApproval = Awaited<ReturnType<typeof prepareApproval>>;

// Approval and the roster write share one transaction. A conflict rolls back
// the decision, the audit trail and the supervisor notification together.
export async function finishCorrection(
  tx: PolicyClient,
  actor: Actor,
  id: number,
  note: string,
  approval?: {
    plan: CorrectionApproval;
    original: ShiftAssignment | undefined;
  },
) {
  const [row] = await tx
    .select()
    .from(requests)
    .where(eq(requests.id, id))
    .for("update");
  const meta = pendingCorrection(actor, row);
  if (approval) {
    const { plan, original } = approval;
    if (
      !original ||
      original.id !== row.assignmentId ||
      original.workerId !== row.workerId ||
      original.supervisorId !== row.submittedBy ||
      day(original.workDate) !== day(row.requestDate) ||
      policyContentHash(row) !== plan.fingerprint ||
      policyContentHash(original) !== meta.fingerprint ||
      (await currentCenter(tx, original)) !== meta.centerId
    )
      conflict("تغيرت الفترة أو الطلب أثناء المراجعة. حدّث الجدول");
  }
  const status = approval ? "approved" : "rejected";
  await tx
    .update(requests)
    .set({
      status,
      decisionNote: note,
      approvedBy: actor.id,
      approvedAt: new Date(),
    })
    .where(eq(requests.id, id));
  await tx.insert(auditLogs).values({
    entityType: "shift_correction",
    entityId: id,
    action: approval ? "approve" : "reject",
    performedBy: actor.id,
    reason: note,
    oldValues: { status: row.status },
    newValues: { status, assignmentId: row.assignmentId },
  });
  await tx.insert(notifications).values({
    userId: row.submittedBy,
    title: approval ? "اعتماد تصحيح الدوام" : "رفض تصحيح الدوام",
    message: `طلب رقم ${id} ليوم ${day(row.requestDate)}. ${note}`,
    actionUrl: url(day(row.requestDate)),
    type: approval ? "success" : "warning",
  });
}
export async function rejectCorrection(actor: Actor, id: number, note: string) {
  requireAccess(actor, true);
  return (await database()).transaction((tx) =>
    finishCorrection(tx, actor, id, note),
  );
}
