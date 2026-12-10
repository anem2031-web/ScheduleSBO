import { createAuditLog } from "../../shared/audit";
import { getDb } from "../../shared/db";
import { auditLogs, supervisorAssignments, users, workers } from "../../../drizzle/schema";
import { and, eq, ne, sql } from "drizzle-orm";
import { restImportWindow } from "../policies/rest-import-window";
import * as repo from "./supervisor-assignments.repository";
import { getScopedWorkerIds, type ScopeUser } from "../../shared/worker-scope";

/**
 * ============================================================================
 * Supervisor Assignments Service
 * إسناد عامل لمشرف (حساب مستخدم بدور supervisor)
 * القاعدة: يوجد إسناد "أساسي" واحد نشط فقط لكل عامل في نفس الوقت — إسناد
 * أساسي جديد يُغلق (effectiveTo = اليوم) الإسناد الأساسي النشط السابق تلقائيًا.
 * ============================================================================
 */

export class SupervisorAssignmentError extends Error {
  constructor(
    public code: "NOT_FOUND" | "BAD_REQUEST" | "CONFLICT",
    message: string,
  ) {
    super(message);
    this.name = "SupervisorAssignmentError";
  }
}

export const listAssignments = repo.listAssignments;

/** Explicit, audited recovery for the owner's one-off December roster import. */
export async function correctImportStart(actor: ScopeUser, assignmentId: number, reason: string, now = new Date()) {
  const window = restImportWindow(actor.role, now);
  if (!window) throw new SupervisorAssignmentError("BAD_REQUEST", "استثناء إدخال الأسبوع غير متاح");
  if (reason.trim().length < 10) throw new SupervisorAssignmentError("BAD_REQUEST", "اكتب سبب تصحيح بداية الربط");
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  return db.transaction(async (tx) => {
    const [link] = await tx.select().from(supervisorAssignments).where(eq(supervisorAssignments.id, assignmentId)).for("update");
    if (!link) throw new SupervisorAssignmentError("NOT_FOUND", "الربط غير موجود");
    const from = link.effectiveFrom.toISOString().slice(0, 10);
    if (link.effectiveTo || from > window.to) throw new SupervisorAssignmentError("CONFLICT", "الربط منتهٍ أو خارج أسبوع الإدخال");
    if (from <= window.from) return { id: link.id, effectiveFrom: link.effectiveFrom };
    const [supervisor] = await tx.select().from(users).where(eq(users.id, link.supervisorId));
    if (!supervisor?.isActive || supervisor.role !== "supervisor") throw new SupervisorAssignmentError("BAD_REQUEST", "المشرف غير نشط");
    if (link.assignmentType === "primary") {
      const overlapping = await tx.select({ id: supervisorAssignments.id }).from(supervisorAssignments).where(and(
        eq(supervisorAssignments.workerId, link.workerId), ne(supervisorAssignments.id, link.id),
        eq(supervisorAssignments.assignmentType, "primary"),
        sql`DATE(${supervisorAssignments.effectiveFrom}) <= ${from}`,
        sql`(${supervisorAssignments.effectiveTo} IS NULL OR DATE(${supervisorAssignments.effectiveTo}) >= ${window.from})`,
      ));
      if (overlapping.length) throw new SupervisorAssignmentError("CONFLICT", "يوجد ربط أساسي آخر في الفترة؛ راجع سجل الإشراف أولًا");
    }
    const effectiveFrom = new Date(`${window.from}T00:00:00.000Z`);
    await tx.update(supervisorAssignments).set({ effectiveFrom }).where(eq(supervisorAssignments.id, link.id));
    await tx.insert(auditLogs).values({
      entityType: "supervisor_assignment", entityId: link.id, action: "update", performedBy: actor.id,
      oldValues: JSON.stringify({ effectiveFrom: link.effectiveFrom }),
      newValues: JSON.stringify({ effectiveFrom, importWindow: window, workerId: link.workerId, supervisorId: link.supervisorId }),
      reason: reason.trim(),
    });
    return { id: link.id, effectiveFrom };
  });
}

/** A supervisor can see all collaborators for their own workers, without seeing other teams. */
export async function listAssignmentsForViewer(
  viewer: ScopeUser,
  activeOnly?: boolean,
) {
  if (viewer.role !== "supervisor") {
    const ids = await getScopedWorkerIds(viewer);
    return ids === undefined ? repo.listAssignments(activeOnly) : repo.listAssignments(activeOnly, ids);
  }
  const today = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Riyadh",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
  const workerIds = viewer.accessScope ? await getScopedWorkerIds(viewer, today) : await repo.currentWorkerIds(viewer.id, today);
  return repo.listAssignments(activeOnly, workerIds);
}

export async function createAssignment(input: {
  workerId: number;
  supervisorId: number;
  assignmentType: "primary" | "secondary" | "temporary";
  effectiveFrom?: Date;
  createdBy: number;
}) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");

  const [worker] = await db
    .select()
    .from(workers)
    .where(eq(workers.id, input.workerId))
    .limit(1);
  if (!worker) {
    throw new SupervisorAssignmentError(
      "NOT_FOUND",
      `العامل #${input.workerId} غير موجود`,
    );
  }

  const [supervisor] = await db
    .select()
    .from(users)
    .where(eq(users.id, input.supervisorId))
    .limit(1);
  if (!supervisor) {
    throw new SupervisorAssignmentError(
      "NOT_FOUND",
      `المستخدم #${input.supervisorId} غير موجود`,
    );
  }
  if (supervisor.role !== "supervisor") {
    throw new SupervisorAssignmentError(
      "BAD_REQUEST",
      `المستخدم "${supervisor.name}" ليس بدور مشرف (دوره الحالي: ${supervisor.role})`,
    );
  }
  if (!supervisor.isActive) {
    throw new SupervisorAssignmentError(
      "BAD_REQUEST",
      "هذا المشرف مؤرشف أو معطل؛ استعد حسابه قبل ربط عامل جديد به",
    );
  }

  const effectiveFrom = input.effectiveFrom ?? new Date();

  if (input.assignmentType === "primary") {
    const existing = await repo.findActivePrimaryByWorker(input.workerId);
    if (existing) {
      await repo.closeAssignment(existing.id, effectiveFrom);
      await createAuditLog(
        "supervisor_assignment",
        existing.id,
        "update",
        input.createdBy,
        { effectiveTo: null },
        { effectiveTo: effectiveFrom },
        "أُغلق تلقائيًا بسبب إسناد مشرف أساسي جديد",
      );
    }
  }

  const id = await repo.insertAssignment({
    workerId: input.workerId,
    supervisorId: input.supervisorId,
    assignmentType: input.assignmentType,
    effectiveFrom,
  });

  await createAuditLog(
    "supervisor_assignment",
    id,
    "create",
    input.createdBy,
    undefined,
    {
      workerId: input.workerId,
      supervisorId: input.supervisorId,
      assignmentType: input.assignmentType,
    },
  );

  return repo.findById(id);
}

export async function endAssignment(input: {
  assignmentId: number;
  endedBy: number;
}) {
  const assignment = await repo.findById(input.assignmentId);
  if (!assignment) {
    throw new SupervisorAssignmentError(
      "NOT_FOUND",
      `الإسناد #${input.assignmentId} غير موجود`,
    );
  }
  if (assignment.effectiveTo) {
    throw new SupervisorAssignmentError("CONFLICT", "هذا الإسناد منتهٍ بالفعل");
  }
  const effectiveTo = new Date();
  await repo.closeAssignment(input.assignmentId, effectiveTo);
  await createAuditLog(
    "supervisor_assignment",
    input.assignmentId,
    "update",
    input.endedBy,
    { effectiveTo: null },
    { effectiveTo },
  );
  return repo.findById(input.assignmentId);
}
