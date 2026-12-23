import { isDepartureChoice, type DepartureChoice } from "../../../shared/departure-authorization";
import { randomUUID } from "node:crypto";
import { makeupByReview, type makeupEvidence } from "./late-makeup";
import { ATTENDANCE_READ, hasPermission } from "../../shared/rbac";
import { TRPCError } from "@trpc/server";
import { and, desc, eq, gte, inArray, isNotNull, lte, sql } from "drizzle-orm";
import { attendance, attendanceCorrections, auditLogs, dayTypes, shiftAssignments, workers, workerCalendar, workerPolicyHours, workPolicyVersions, workPolicyEvaluations, workPolicyReviews, workPolicyReviewEvents, workPolicyOutbox, workPolicyRestMoves } from "../../../drizzle/schema";
import { POLICY_CATALOG, policyRulesSchema, type PolicyRules } from "../../../shared/work-policy";
import { operationalDate, operationalDayBounds } from "../../../shared/operational-day";
import { addCalendarDays } from "../../../shared/weekly-schedule";
import { getDb } from "../../shared/db";
import { assertWorkerInScope, getScopedWorkerIdsInRange } from "../../shared/worker-scope";
import { supervisorOnWorkDate } from "../../shared/supervisor-day-scope";
import { shiftBounds } from "../shifts/shift-attendance.rules";
import { canManagePolicies, canResolvePolicies, canExplainPolicies, requirePolicyRead, requirePolicyManagement, requirePolicyResolution, requirePolicyExplanation, type PolicyActor } from "./policy-access";
import { hasPolicyLeaveSchema, isPolicySchemaMissing, policyContentHash, presentPolicyVersion, queuePolicyAction, requirePolicyDb, POLICY_ENGINE_VERSION, type PolicyClient, type PolicyReviewKind } from "./policy-storage";

export async function loadPolicyState(actor: PolicyActor) {
  requirePolicyRead(actor);
  const base = { ready: false, canManage: canManagePolicies(actor), versions: [] as ReturnType<typeof presentPolicyVersion>[], active: null as ReturnType<typeof presentPolicyVersion> | null, catalog: POLICY_CATALOG, recentActions: [] as { id: string; action: string; status: string; attempts: number; lastError: string | null; createdAt: Date; completedAt: Date | null; workerId: number; workDate: string; name: string | null; nameEn?: string | null; nameUr?: string | null; employeeId: string | null }[], actionSummary: { pending: 0, processing: 0, completed: 0, needs_review: 0 } };
  const db = await getDb();
  if (!db) return base;
  try {
    const [versions, leaveSchemaReady] = await Promise.all([
      db.select().from(workPolicyVersions).orderBy(desc(workPolicyVersions.effectiveFrom), desc(workPolicyVersions.id)).limit(200),
      hasPolicyLeaveSchema(db),
      db.select({ id: workerPolicyHours.id }).from(workerPolicyHours).limit(1),
      db.select({ id: workPolicyEvaluations.id }).from(workPolicyEvaluations).limit(1),
      db.select({ id: workPolicyReviews.id }).from(workPolicyReviews).limit(1),
      db.select({ id: workPolicyReviewEvents.id }).from(workPolicyReviewEvents).limit(1),
      db.select({ id: workPolicyOutbox.id }).from(workPolicyOutbox).limit(1),
      db.select({ id: workPolicyRestMoves.id }).from(workPolicyRestMoves).limit(1),
    ]);
    if (!leaveSchemaReady) return base;
    const items = versions.map(presentPolicyVersion);
    const fromDate = addCalendarDays(operationalDate(), -14), toDate = addCalendarDays(operationalDate(), 14);
    const ids = await getScopedWorkerIdsInRange(actor, fromDate, toDate);
    const recentActions = ids && !ids.length ? [] : await db.select({ id: workPolicyOutbox.id, action: workPolicyOutbox.action, status: workPolicyOutbox.status, attempts: workPolicyOutbox.attempts, lastError: workPolicyOutbox.lastError, createdAt: workPolicyOutbox.createdAt, completedAt: workPolicyOutbox.completedAt, workerId: workPolicyOutbox.workerId, workDate: workPolicyOutbox.workDate, name: workers.nameAr, nameEn: workers.nameEn, nameUr: workers.nameUr, employeeId: workers.employeeId }).from(workPolicyOutbox).innerJoin(workers,eq(workers.id,workPolicyOutbox.workerId)).where(and(gte(workPolicyOutbox.workDate, fromDate), lte(workPolicyOutbox.workDate, toDate), ids ? inArray(workPolicyOutbox.workerId, ids) : undefined)).orderBy(desc(workPolicyOutbox.createdAt)).limit(100);
    const actionSummary = { pending: 0, processing: 0, completed: 0, needs_review: 0 };
    for (const action of recentActions) if (Object.hasOwn(actionSummary, action.status)) actionSummary[action.status as keyof typeof actionSummary]++;
    return { ...base, ready: true, versions: items, active: items.find((row) => row.effectiveFrom <= operationalDate()) ?? null, recentActions, actionSummary };
  } catch (error) { if (isPolicySchemaMissing(error)) return base; throw error; }
}

export async function publishPolicy(actor: PolicyActor, input: { name: string; effectiveFrom: string; rules: PolicyRules; reason: string }) {
  requirePolicyManagement(actor);
  if (input.effectiveFrom <= operationalDate()) throw new TRPCError({ code: "BAD_REQUEST", message: "نشر السياسة يسري من يوم وظيفي قادم؛ الحسابات السابقة محفوظة" });
  if (!(await loadPolicyState(actor)).ready) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "أكمل تجهيز جداول مركز السياسات قبل نشر أول سياسة" });
  const db = await requirePolicyDb();
  try {
    return await db.transaction(async (tx) => {
      const [existing] = await tx.select({ id: workPolicyVersions.id }).from(workPolicyVersions).where(eq(workPolicyVersions.effectiveFrom, input.effectiveFrom)).limit(1);
      if (existing) throw new TRPCError({ code: "CONFLICT", message: "توجد سياسة منشورة بتاريخ السريان نفسه؛ اختر تاريخًا لاحقًا" });
      const [inserted] = await tx.insert(workPolicyVersions).values({ name: input.name.trim(), effectiveFrom: input.effectiveFrom, rules: policyRulesSchema.parse(input.rules), engineVersion: POLICY_ENGINE_VERSION, createdBy: actor.id, reason: input.reason.trim() }).$returningId();
      await tx.insert(auditLogs).values({ entityType: "work_policy_version", entityId: inserted.id, action: "create", performedBy: actor.id, newValues: JSON.stringify(input), reason: input.reason.trim() });
      const [row] = await tx.select().from(workPolicyVersions).where(eq(workPolicyVersions.id, inserted.id));
      return presentPolicyVersion(row);
    });
  } catch (error) {
    const cause = error as { code?: string; cause?: { code?: string } };
    if (cause.code === "ER_DUP_ENTRY" || cause.cause?.code === "ER_DUP_ENTRY") throw new TRPCError({ code: "CONFLICT", message: "نُشرت سياسة أخرى لتاريخ السريان نفسه؛ حدّث الصفحة" });
    throw error;
  }
}

export async function listPolicyReviews(actor: PolicyActor, input: { fromDate: string; toDate: string; kind?: PolicyReviewKind; status?: string; workerId?: number }) {
  requirePolicyRead(actor);
  const base = { ready: false, items: [] as PolicyReviewItem[], canResolve: canResolvePolicies(actor), canExplain: canExplainPolicies(actor), truncated: false };
  const db = await getDb();
  if (!db) return base;
  const ids = await getScopedWorkerIdsInRange(actor, input.fromDate, input.toDate);
  if (ids && (!ids.length || (input.workerId !== undefined && !ids.includes(input.workerId)))) return { ...base, ready: true };
  try {
    const ownPeriod = actor.role === "supervisor" ? and(
      supervisorOnWorkDate(actor, workPolicyReviews.workerId, workPolicyReviews.workDate),
      sql`(${workPolicyReviews.periodId} IS NULL OR EXISTS (
      SELECT 1 FROM shift_assignments policy_owned_assignment
      WHERE policy_owned_assignment.id = ${workPolicyReviews.periodId}
        AND policy_owned_assignment.workerId = ${workPolicyReviews.workerId}
        AND policy_owned_assignment.supervisorId = ${actor.id}
    ))`) : undefined;
    const rows = await db.select({ review: workPolicyReviews, name: workers.nameAr, nameEn: workers.nameEn, nameUr: workers.nameUr, employeeId: workers.employeeId }).from(workPolicyReviews).innerJoin(workers, eq(workers.id, workPolicyReviews.workerId)).where(and(gte(workPolicyReviews.workDate, input.fromDate), lte(workPolicyReviews.workDate, input.toDate), input.kind ? eq(workPolicyReviews.kind, input.kind) : undefined, input.status ? eq(workPolicyReviews.status, input.status) : undefined, input.workerId !== undefined ? eq(workPolicyReviews.workerId,input.workerId) : undefined, ids ? inArray(workPolicyReviews.workerId, ids) : undefined, ownPeriod)).orderBy(desc(workPolicyReviews.workDate), desc(workPolicyReviews.createdAt)).limit(501);
    const page = rows.slice(0, 500);
    const attempts = hasPermission(actor, ATTENDANCE_READ)
      ? await makeupByReview(db, page.map(r => r.review)) : null;
    return { ...base, ready: true, items: page.map(({ review, ...worker }) => ({ ...review, ...worker, makeup: attempts?.get(review.id) ?? null })), truncated: rows.length > 500 };
  } catch (error) { if (isPolicySchemaMissing(error)) return base; throw error; }
}
export type PolicyReviewItem = typeof workPolicyReviews.$inferSelect & { name: string; nameEn?: string | null; nameUr?: string | null; employeeId: string; makeup: ReturnType<typeof makeupEvidence> };

export async function explainPolicyReview(actor: PolicyActor, input: { id: string; reason?: string; attendanceClaim?: "present" | "absent"; departureAuthorization?: DepartureChoice }) {
  requirePolicyExplanation(actor);
  const db = await requirePolicyDb();
  const [snapshot] = await db.select().from(workPolicyReviews).where(eq(workPolicyReviews.id, input.id));
  if (!snapshot) throw new TRPCError({ code: "NOT_FOUND", message: "الحالة غير موجودة" });
  await assertWorkerInScope(actor, snapshot.workerId, snapshot.workDate);
  if (snapshot.periodId !== null) {
    const [assignment] = await db.select({ supervisorId: shiftAssignments.supervisorId }).from(shiftAssignments).where(and(eq(shiftAssignments.id, snapshot.periodId), eq(shiftAssignments.workerId, snapshot.workerId)));
    if (!assignment || assignment.supervisorId !== actor.id) throw new TRPCError({ code: "FORBIDDEN", message: "تفسير حالة الوردية لمشرفها المسؤول فقط" });
  }
  if (snapshot.kind === "possible_absence" && !input.attendanceClaim) throw new TRPCError({ code: "BAD_REQUEST", message: "حدد إفادة المشرف: حاضر أو غائب لم يحضر" });
  if (snapshot.kind === "early" && !isDepartureChoice(input.departureAuthorization))
    throw new TRPCError({ code: "BAD_REQUEST", message: "حدد تصنيف الخروج المبكر" });
  if (input.departureAuthorization === "early_closure" && snapshot.kind !== "early")
    throw new TRPCError({ code: "BAD_REQUEST", message: "الإغلاق المبكر متاح لحالات الخروج المبكر فقط" });
  const explanation = input.departureAuthorization === "early_closure" ? null : (input.reason ?? "").trim();
  if (explanation !== null && (explanation.length < 3 || explanation.length > 2000))
    throw new TRPCError({ code: "BAD_REQUEST", message: "اكتب سببًا أو تفسيرًا واضحًا" });
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(workPolicyReviews).where(eq(workPolicyReviews.id, input.id)).for("update");
    if (!row || row.kind !== snapshot.kind || row.status !== "awaiting_explanation") throw new TRPCError({ code: "CONFLICT", message: "تمت معالجة الحالة أو إرسال تفسيرها؛ حدّث القائمة" });
    const next = { status: "awaiting_hr", explanation, attendanceClaim: row.kind === "possible_absence" ? input.attendanceClaim! : null, departureAuthorization: row.kind === "early" ? input.departureAuthorization! : null, explainedBy: actor.id, explainedAt: new Date(), updatedAt: new Date() };
    await tx.update(workPolicyReviews).set(next).where(eq(workPolicyReviews.id, row.id));
    await tx.insert(workPolicyReviewEvents).values({ id: randomUUID(), reviewId: row.id, actorId: actor.id, action: "explained", beforeSnapshot: { ...row }, afterSnapshot: next, reason: explanation });
    return { success: true };
  });
}

export type PolicyResolution = "confirmed" | "excused" | "unauthorized_absence" | "corrected" | "refer_overtime" | "refer_salary";
export type PolicyResolutionInput = { id: string; decision: PolicyResolution; reason: string; issueHash?: string; checkInTime?: string; checkOutTime?: string };

export function reviewTransition(row: Pick<PolicyReviewItem,"kind"|"status"|"issueHash">, input: PolicyResolutionInput) {
  const breakCase = ["break_second", "break_unplanned", "break_excess"].includes(row.kind);
  const settling = breakCase && row.status === "awaiting_settlement";
  if (!settling && row.status !== "awaiting_hr")
    throw new TRPCError({code:"CONFLICT", message:"الحالة لم تصل إلى المراجعة الإدارية أو سبق حسمها؛ حدّث القائمة"});
  if (breakCase && row.issueHash !== input.issueHash)
    throw new TRPCError({code:"CONFLICT",message:"تغيرت بيانات الاستراحة. حدّث القائمة وراجع البصمات."});
  if (settling ? !["excused","refer_overtime","refer_salary"].includes(input.decision) :
      breakCase ? !["confirmed","excused"].includes(input.decision) : input.decision.startsWith("refer_"))
    throw new TRPCError({code:"BAD_REQUEST",message:"الإجراء غير متاح لهذه المرحلة"});
  return breakCase && input.decision === "confirmed" ? "awaiting_settlement" : "resolved";
}

function validatedCorrectionTimes(input: PolicyResolutionInput, workDate: string) {
  const checkInTime = input.checkInTime ? new Date(input.checkInTime) : undefined;
  const checkOutTime = input.checkOutTime ? new Date(input.checkOutTime) : undefined;
  const bounds = operationalDayBounds(workDate);
  for (const stamp of [checkInTime, checkOutTime]) {
    if (stamp && (!Number.isFinite(stamp.getTime()) || stamp.getTime() < bounds.start.getTime() - 120 * 60000 || stamp.getTime() > bounds.endExclusive.getTime() + 120 * 60000)) throw new TRPCError({ code: "BAD_REQUEST", message: "وقت التصحيح خارج نطاق اليوم الوظيفي للحالة" });
  }
  if (checkInTime && checkOutTime && (checkOutTime <= checkInTime || checkOutTime.getTime() - checkInTime.getTime() > 86400000)) throw new TRPCError({ code: "BAD_REQUEST", message: "وقت الانصراف يجب أن يلي الحضور ضمن يوم العمل" });
  return { checkInTime, checkOutTime };
}

async function applyAdministrativeCorrection(tx: PolicyClient, actor: PolicyActor, row: typeof workPolicyReviews.$inferSelect, input: PolicyResolutionInput) {
  const supplied = validatedCorrectionTimes(input, row.workDate);
  if (!supplied.checkInTime && !supplied.checkOutTime) throw new TRPCError({ code: "BAD_REQUEST", message: "أدخل وقت الحضور أو الانصراف الصحيح" });
  const [evaluation] = await tx.select().from(workPolicyEvaluations).where(eq(workPolicyEvaluations.id, row.evaluationId));
  const periods = (evaluation?.inputSnapshot.periods ?? []) as { id: number; startTime: string; endTime: string }[];
  const period = row.periodId === null ? undefined : periods.find((item) => item.id === row.periodId);
  const rows = await tx.select().from(attendance).where(and(eq(attendance.workerId, row.workerId), sql`${attendance.attendanceDate} = ${row.workDate}`)).for("update");
  const interval = period ? shiftBounds(row.workDate, period) : undefined;
  const candidates = interval ? rows.filter((item) => {
    const t = item.checkInTime?.getTime() ?? item.checkOutTime?.getTime();
    return t !== undefined && t >= interval.start - 120 * 60000 && t <= interval.end + 120 * 60000;
  }) : rows;
  if (candidates.length > 1 || (row.periodId !== null && !period)) throw new TRPCError({ code: "CONFLICT", message: "الحالة تحتاج اختيار سجل الوردية الصحيح من صفحة الحضور قبل اعتماد التصحيح" });
  const previous = candidates[0];
  const checkInTime = supplied.checkInTime ?? previous?.checkInTime ?? null;
  const checkOutTime = supplied.checkOutTime ?? previous?.checkOutTime ?? null;
  if (!checkInTime || !checkOutTime || checkOutTime <= checkInTime || checkOutTime.getTime() - checkInTime.getTime() > 86400000) throw new TRPCError({ code: "BAD_REQUEST", message: "لتصحيح الحالة الناقصة يلزم حضور وانصراف صحيحان" });
  const { checkInTime: finalIn, checkOutTime: finalOut } = validatedCorrectionTimes({ ...input, checkInTime: checkInTime.toISOString(), checkOutTime: checkOutTime.toISOString() }, row.workDate);
  const record = { workerId: row.workerId, attendanceDate: new Date(`${row.workDate}T00:00:00Z`), checkInTime: finalIn!, checkOutTime: finalOut!, actualHours: ((finalOut!.getTime() - finalIn!.getTime()) / 3600000).toFixed(2), status: "present" as const, notes: `تصحيح إداري للحالة ${row.id}: ${input.reason.trim()}`, recordedBy: actor.id };
  let attendanceId = previous?.id;
  if (previous) await tx.update(attendance).set(record).where(eq(attendance.id, previous.id));
  else attendanceId = (await tx.insert(attendance).values(record).$returningId())[0].id;
  await tx.insert(attendanceCorrections).values({ attendanceId: attendanceId!, originalCheckIn: previous?.checkInTime ?? null, originalCheckOut: previous?.checkOutTime ?? null, correctedCheckIn: finalIn!, correctedCheckOut: finalOut!, reason: input.reason.trim(), correctedBy: actor.id, approvedBy: actor.id, approvedAt: new Date() });
  await tx.insert(auditLogs).values({ entityType: "attendance", entityId: attendanceId!, action: previous ? "update" : "create", performedBy: actor.id, oldValues: previous ? JSON.stringify(previous) : null, newValues: JSON.stringify(record), reason: `مركز السياسات: ${input.reason.trim()}` });
  return { attendanceId, beforeCheckInTime: previous?.checkInTime?.toISOString() ?? null, beforeCheckOutTime: previous?.checkOutTime?.toISOString() ?? null, checkInTime: finalIn!.toISOString(), checkOutTime: finalOut!.toISOString() };
}

export async function resolvePolicyReview(actor: PolicyActor, input: PolicyResolutionInput) {
  requirePolicyResolution(actor);
  const db = await requirePolicyDb();
  const [snapshot] = await db.select().from(workPolicyReviews).where(eq(workPolicyReviews.id, input.id));
  if (!snapshot) throw new TRPCError({ code: "NOT_FOUND", message: "الحالة غير موجودة" });
  await assertWorkerInScope(actor, snapshot.workerId, snapshot.workDate);
  return db.transaction(async (tx) => {
    // Same lock order as evaluations: worker, then review; avoids a worker/review deadlock.
    await tx.select({ id: workers.id }).from(workers).where(eq(workers.id, snapshot.workerId)).for("update");
    const [row] = await tx.select().from(workPolicyReviews).where(eq(workPolicyReviews.id, input.id)).for("update");
    if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "الحالة غير موجودة" });
    const status = reviewTransition(row,input);
    let correction: Record<string, unknown> | undefined;
    if (input.decision === "corrected") correction = await applyAdministrativeCorrection(tx, actor, row, input);
    else if (input.decision === "unauthorized_absence") {
      if (row.kind !== "possible_absence") throw new TRPCError({ code: "BAD_REQUEST", message: "اعتماد الغياب الكامل متاح لحالة غياب يوم كامل فقط" });
      const existing = await tx.select().from(attendance).where(and(eq(attendance.workerId, row.workerId), sql`${attendance.attendanceDate} = ${row.workDate}`));
      if (existing.some((record) => record.checkInTime || record.checkOutTime)) throw new TRPCError({ code: "CONFLICT", message: "توجد حركة حضور لذلك اليوم؛ راجعها قبل اعتماد الغياب" });
      if (!existing.length) await tx.insert(attendance).values({ workerId: row.workerId, attendanceDate: new Date(`${row.workDate}T00:00:00Z`), status: "absent", recordedBy: actor.id, notes: `غياب بدون إذن معتمد: ${input.reason.trim()}` });
      await tx.insert(auditLogs).values({ entityType: "policy_absence", entityId: row.workerId, action: "approve", performedBy: actor.id, newValues: JSON.stringify({ workDate: row.workDate, reviewId: row.id, classification: "unauthorized_absence" }), reason: input.reason.trim() });
    } else if (["possible_absence", "missing_punch"].includes(row.kind)) {
      if (input.decision !== "excused") throw new TRPCError({ code: "BAD_REQUEST", message: "الحضور الناقص يبقى معلقًا حتى تصحيح أوقاته أو تسجيل إجازة معتمدة" });
      const calendar = await tx.select({ code: dayTypes.code }).from(workerCalendar).innerJoin(dayTypes, eq(dayTypes.id, workerCalendar.dayTypeId)).where(and(eq(workerCalendar.workerId, row.workerId), sql`${workerCalendar.date} = ${row.workDate}`, isNotNull(workerCalendar.approvedAt)));
      if (!calendar.some((entry) => entry.code.toUpperCase().includes("LEAVE"))) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "سجّل الإجازة المعتمدة أولًا، ثم اعتمد تفسير الحالة" });
    }
    const next = { status, resolution: input.decision, resolutionNote: input.reason.trim(), resolvedBy: actor.id, resolvedAt: new Date(), updatedAt: new Date() };
    await tx.update(workPolicyReviews).set(next).where(eq(workPolicyReviews.id, row.id));
    const resolutionEventId = randomUUID();
    await tx.insert(workPolicyReviewEvents).values({ id: resolutionEventId, reviewId: row.id, actorId: actor.id, action: status, beforeSnapshot: { ...row }, afterSnapshot: { ...next, ...(correction ? { correction } : {}) }, reason: input.reason.trim() });
    if (["corrected", "unauthorized_absence", "excused"].includes(input.decision)) await queuePolicyAction({ workerId: row.workerId, workDate: row.workDate, action: "refresh_worker_balances", eventKey: policyContentHash({ action: "refresh_worker_balances", reviewId: row.id, resolutionEventId, decision: input.decision }), payload: { workerId: row.workerId, dates: [row.workDate], reviewId: row.id, resolutionEventId, decision: input.decision } }, tx);
    return { success: true, ...(correction ? { correction } : {}) };
  });
}

export async function policyReviewHistory(actor: PolicyActor, id: string) {
  requirePolicyRead(actor);
  const db = await requirePolicyDb();
  const [review] = await db.select().from(workPolicyReviews).where(eq(workPolicyReviews.id, id));
  if (!review) throw new TRPCError({ code: "NOT_FOUND", message: "الحالة غير موجودة" });
  await assertWorkerInScope(actor, review.workerId, review.workDate);
  return db.select().from(workPolicyReviewEvents).where(eq(workPolicyReviewEvents.reviewId, id)).orderBy(desc(workPolicyReviewEvents.createdAt));
}
