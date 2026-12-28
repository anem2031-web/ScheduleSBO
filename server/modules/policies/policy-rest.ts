import { randomUUID } from "node:crypto";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { and, desc, eq, inArray, isNull, lte, or, sql } from "drizzle-orm";
import { overtimes, auditLogs, branches, dayTypes, schedulePeriods, shiftAssignments, supervisorAssignments, userAccessScopes, users, workers, workerCalendar, workerScheduleSettings, workPolicyOutbox, workPolicyRestMoves } from "../../../drizzle/schema";
import { addCalendarDays, isCalendarDate, sundayOf } from "../../../shared/weekly-schedule";
import { operationalDate } from "../../../shared/operational-day";
import { policyCalendarRest } from "../../../shared/policy-scheduling";
import { protectedProcedure, router } from "../../_core/trpc";
import { hasPermission } from "../../shared/rbac";
import { assertWorkerInScope, getScopedWorkerIdsInRange } from "../../shared/worker-scope";
import { shiftBounds } from "../shifts/shift-attendance.rules";
import { requirePolicyRead, type PolicyActor } from "./policy-access";
import { getEffectiveWorkerRestDaysByDate, isPolicySchemaMissing, policyContentHash, queuePolicyAction, requirePolicyDb, type PolicyClient } from "./policy-storage";
import { getDb } from "../../shared/db";
import { restEvidenceStates, requiresAttendanceReview, type RestEvidence, type RestEvidenceState } from "../../../shared/rest-attendance";
import { readRestPunches, replacementHasAttendance, restAttendance } from "./rest-attendance";
import { restImportWindow, isRestImportMove } from "./rest-import-window";
import { sameShiftDay, type ShiftDaySnapshot } from "../../../shared/shift-day-snapshot";
import { directRestSwap } from "../schedules/punch-edit-window";
import { createTransactionalNotification } from "../notifications/notifications.repository";

type PunchSource = Awaited<ReturnType<typeof readRestPunches>>;
type RestSwapCheck = {
  periods: ShiftDaySnapshot;
  periodId: number;
  source: PunchSource;
  target: PunchSource;
};

const canRequestRest = (actor: PolicyActor) => ["admin", "hr_admin", "supervisor"].includes(actor.role) && hasPermission(actor, "schedule:update");
const canDecideRest = (actor: PolicyActor) => ["admin", "hr_admin"].includes(actor.role) && hasPermission(actor, "schedule:approve");
export type RestMoveInput = {
  workerId: number;
  originalDate: string;
  replacementDate: string;
  reason: string;
  approveAsSupervisor?: boolean;
};
type RestMove = typeof workPolicyRestMoves.$inferSelect;
type ReviewStage = "supervisor" | "administration";
type RestDecision = {
  id: string; approved: boolean; reason: string; stage?: ReviewStage;
  reviewedEvidence?: RestEvidenceState;
};

function supervisorApproval(move: RestMove) {
  return move.history.find(event => event.action === "supervisor_approved" && Number.isInteger(event.actorId));
}

// Legacy pending requests have no recorded supervisor decision. Do not infer one from the creator.
function reviewStage(move: RestMove): ReviewStage | null {
  if (move.status !== "pending") return null;
  return move.originalSnapshot?.restCorrection || supervisorApproval(move) ? "administration" : "supervisor";
}

function canReviewStage(actor: PolicyActor, stage: ReviewStage) {
  return stage === "supervisor"
    ? actor.role === "supervisor" && canRequestRest(actor)
    : canDecideRest(actor);
}

function latestEvidence(move: RestMove) {
  const latest = move.history.slice().reverse().find(event => event.evidence)?.evidence;
  return (latest ?? move.originalSnapshot.evidence ?? null) as RestEvidence | null;
}

function restReview(actor: PolicyActor, move: RestMove) {
  const stage = reviewStage(move);
  return {
    restCorrection: !!move.originalSnapshot?.restCorrection,
    evidence: latestEvidence(move),
    stage,
    canReview: stage !== null && canReviewStage(actor, stage) && supervisorApproval(move)?.actorId !== actor.id &&
      !(move.originalSnapshot?.restCorrection && move.requestedBy === actor.id),
  };
}

/** Validates planning dates without mutating them; any later week requires both decisions. */
export function restMoveTiming(originalDate: string, replacementDate: string, today: string): "approved" | "pending" {
  if (![originalDate, replacementDate, today].every(isCalendarDate)) throw new TRPCError({ code: "BAD_REQUEST", message: "اختر تواريخ صحيحة لنقل الراحة" });
  const weekStart = sundayOf(today), weekEnd = addCalendarDays(weekStart, 6);
  if (originalDate > weekEnd || originalDate < "1000-01-01") throw new TRPCError({ code: "BAD_REQUEST", message: "اختر يوم راحة أصليًا حتى نهاية الأسبوع الحالي" });
  if (replacementDate < today || replacementDate === originalDate) throw new TRPCError({ code: "BAD_REQUEST", message: "اختر يومًا بديلًا مختلفًا لم ينتهِ" });
  return originalDate > today && replacementDate <= weekEnd ? "approved" : "pending";
}

/** Query a single authorized day on demand. A preview never authorizes a write. */
export async function previewRestAttendance(actor: PolicyActor, input: { workerId: number; originalDate: string }) {
  if (!canRequestRest(actor) && !canDecideRest(actor))
    throw new TRPCError({ code: "FORBIDDEN", message: "ليس لديك صلاحية مراجعة طلب الراحة" });
  await assertWorkerInScope(actor, input.workerId, input.originalDate);
  const db = await requirePolicyDb();
  const [person] = await db.select({ id: workers.id, employeeId: workers.employeeId }).from(workers).where(eq(workers.id, input.workerId));
  if (!person) throw new TRPCError({ code: "NOT_FOUND", message: "العامل غير موجود" });
  const source = await readRestPunches(person.id, input.originalDate, true);
  return restAttendance(db, person, input.originalDate, source);
}

export async function listRestMoves(actor: PolicyActor, input: { workerId?: number; fromDate: string; toDate: string }) {
  requirePolicyRead(actor);
  const importWindow = restImportWindow(actor.role);
  const base = { ready: false, items: [] as (RestMove & ReturnType<typeof restReview> & { name: string; nameEn?: string | null; nameUr?: string | null; employeeId: string })[], canRequest: canRequestRest(actor), canDecide: canDecideRest(actor), truncated: false };
  const db = await getDb(); if (!db) return { ...base, importWindow };
  const ids = await getScopedWorkerIdsInRange(actor, input.fromDate, input.toDate);
  if (input.workerId && ids && !ids.includes(input.workerId)) throw new TRPCError({ code: "FORBIDDEN", message: "العامل خارج نطاق صلاحيات حسابك" });
  if (ids && !ids.length) return { ...base, importWindow, ready: true };
  try {
    const rows = await db.select({ move: workPolicyRestMoves, name: workers.nameAr, nameEn: workers.nameEn, nameUr: workers.nameUr, employeeId: workers.employeeId }).from(workPolicyRestMoves).innerJoin(workers, eq(workers.id, workPolicyRestMoves.workerId)).where(and(
      sql`(${workPolicyRestMoves.originalDate} BETWEEN ${input.fromDate} AND ${input.toDate} OR ${workPolicyRestMoves.replacementDate} BETWEEN ${input.fromDate} AND ${input.toDate})`,
      actor.role === "supervisor" ? sql`EXISTS (
        SELECT 1 FROM ${supervisorAssignments}
        WHERE ${supervisorAssignments.workerId} = ${workPolicyRestMoves.workerId}
          AND ${supervisorAssignments.supervisorId} = ${actor.id}
          AND ${supervisorAssignments.effectiveFrom} <= ${workPolicyRestMoves.originalDate}
          AND (${supervisorAssignments.effectiveTo} IS NULL OR ${supervisorAssignments.effectiveTo} >= ${workPolicyRestMoves.originalDate})
      )` : undefined,
      ids ? inArray(workPolicyRestMoves.workerId, ids) : undefined, input.workerId ? eq(workPolicyRestMoves.workerId, input.workerId) : undefined,
    )).orderBy(desc(workPolicyRestMoves.requestedAt)).limit(501);
    return { ...base, importWindow, ready: true, items: rows.slice(0, 500).map(({ move, ...person }) => ({ ...move, ...person, ...restReview(actor, move) })), truncated: rows.length > 500 };
  } catch (error) { if (isPolicySchemaMissing(error)) return { ...base, importWindow }; throw error; }
}

async function restContext(tx: PolicyClient, workerId: number, originalDate: string, replacementDate: string, validate = true) {
  const [person] = await tx.select().from(workers).where(eq(workers.id, workerId)).for("update");
  if (!person || (validate && !person.isActive)) throw new TRPCError({ code: "NOT_FOUND", message: "العامل غير موجود أو غير نشط" });
  const [settings] = await tx.select().from(workerScheduleSettings).where(eq(workerScheduleSettings.workerId, workerId));
  const restDays = await getEffectiveWorkerRestDaysByDate(workerId, [originalDate, replacementDate], settings?.weeklyRestDay ?? null, tx);
  const calendar = await tx.select({ entry: workerCalendar, code: dayTypes.code }).from(workerCalendar).innerJoin(dayTypes, eq(dayTypes.id, workerCalendar.dayTypeId)).where(and(eq(workerCalendar.workerId, workerId), sql`${workerCalendar.date} IN (${originalDate}, ${replacementDate})`)).orderBy(desc(workerCalendar.id));
  const dateOf = (value: Date | string) => value instanceof Date ? value.toISOString().slice(0, 10) : value.slice(0, 10);
  const original = calendar.find((row) => dateOf(row.entry.date) === originalDate);
  const replacement = calendar.find((row) => dateOf(row.entry.date) === replacementDate);
  if (validate) {
    if (person.hireDate && originalDate < dateOf(person.hireDate))
      throw new TRPCError({ code: "CONFLICT", message: "تاريخ الراحة يسبق تاريخ التعيين" });
    if (original && /LEAVE|HOLIDAY/.test(original.code.toUpperCase())) throw new TRPCError({ code: "CONFLICT", message: "اليوم الأصلي إجازة أو عطلة؛ نقل الراحة لا يعدل الإجازات" });
    if (!policyCalendarRest(originalDate, restDays.get(originalDate), original?.code)) throw new TRPCError({ code: "CONFLICT", message: "اليوم الأصلي ليس يوم راحة للعامل" });
    if (replacement && /LEAVE|HOLIDAY/.test(replacement.code.toUpperCase())) throw new TRPCError({ code: "CONFLICT", message: "اليوم البديل إجازة أو عطلة معتمدة" });
    if (policyCalendarRest(replacementDate, restDays.get(replacementDate), replacement?.code)) throw new TRPCError({ code: "CONFLICT", message: "اليوم البديل راحة بالفعل؛ اختر يوم عمل ليصبح الراحة البديلة" });
  }
  return { person, settings, original, replacement, restDays };
}

type RestContext = Awaited<ReturnType<typeof restContext>>;
async function administrativeRecipients(tx: PolicyClient, context: RestContext) {
  const administrators = await tx.select({ id: users.id, role: users.role }).from(users).where(and(inArray(users.role, ["admin", "hr_admin"]), eq(users.isActive, true)));
  if (!administrators.length) return [];
  const scopes = await tx.select().from(userAccessScopes).where(inArray(userAccessScopes.userId, administrators.map((person) => person.id)));
  const centers = context.settings?.branch ? await tx.select({ id: branches.id }).from(branches).where(sql`CAST(${branches.id} AS CHAR) = ${context.settings.branch} OR ${branches.code} = ${context.settings.branch} OR ${branches.nameAr} = ${context.settings.branch}`) : [];
  return administrators.filter((person) => person.role === "admin" || !scopes.some((scope) => scope.userId === person.id) || scopes.some((scope) => scope.userId === person.id && scope.costCenterIds.some((id) => centers.some((center) => center.id === id)))).map((person) => person.id);
}
async function notifyRestMove(tx: PolicyClient, move: RestMove, context: RestContext, extraSupervisors: number[] = []) {
  const stage = reviewStage(move);
  const administrators = stage === "supervisor" ? [] : await administrativeRecipients(tx, context);
  // For a distant replacement, supervisors who only worked between these two dates are unrelated.
  const linkedOn = (date: string) => and(
    lte(supervisorAssignments.effectiveFrom, new Date(`${date}T00:00:00Z`)),
    or(isNull(supervisorAssignments.effectiveTo), sql`${supervisorAssignments.effectiveTo} >= ${date}`),
  );
  const links = stage === "administration" ? [] : await tx
    .select({ id: supervisorAssignments.supervisorId }).from(supervisorAssignments)
    .where(and(
      eq(supervisorAssignments.workerId, move.workerId),
      stage === "supervisor" ? linkedOn(move.originalDate) : or(linkedOn(move.originalDate), linkedOn(move.replacementDate)),
    ));
  const recipients = new Set([
    ...administrators, ...links.map(link => link.id),
    ...(stage ? [] : [move.requestedBy, ...extraSupervisors]),
  ]);
  const title = stage === "supervisor" ? "نقل راحة بانتظار موافقة المشرف"
    : stage === "administration" ? "نقل راحة بانتظار اعتماد الشؤون الإدارية"
    : move.status === "approved" ? "اعتماد نقل يوم الراحة" : "رفض نقل يوم الراحة";
  const evidence = latestEvidence(move);
  const detail = stage && move.originalSnapshot.restCorrection
    ? "راجع بصمات يوم الراحة البديل قبل اعتماد تبديل الراحة والدوام بأثر رجعي. لم يتغير الجدول."
    : stage && evidence && requiresAttendanceReview(evidence.state)
    ? "يحتاج الحضور إلى مراجعة البصمات أو تصحيح معتمد. لا يزال الطلب معلقًا."
    : stage === "supervisor" ? "راجع الطلب قبل إحالته للشؤون الإدارية. الجدول لم يتغير."
    : stage === "administration" ? "وافق المشرف وينتظر الطلب اعتماد الشؤون الإدارية. الجدول لم يتغير."
    : move.status === "approved" ? (move.history.some(event => event.compensation === true)
      ? "اعتُمدت الراحة البديلة مع حفظ سجل العمل في يوم الراحة الأصلي."
      : "أصبح اليوم الأصلي يوم عمل عاديًا والبديل راحة. راجع جدولة الفترات والتغطية البديلة.")
    : `لم يتغير الجدول. ${move.decisionNote ?? ""}`;
  const message = `${context.person.nameAr} (${context.person.employeeId}) من ${move.originalDate} إلى ${move.replacementDate}. ${detail}`;
  const actionUrl = stage
    ? `/policy-reviews?tab=rest&workerId=${move.workerId}&fromDate=${move.originalDate}&toDate=${move.originalDate}`
    : `/workers/${move.workerId}`;
  for (const recipientId of recipients) await queuePolicyAction({
    workerId: move.workerId, workDate: move.originalDate, action: "notify_supervisor",
    eventKey: policyContentHash({ restMoveId: move.id, recipientId, state: stage ?? move.status }),
    payload: { recipientId, title, message, actionUrl, restMoveId: move.id },
  }, tx);
}

async function applyRestMove(tx: PolicyClient, move: typeof workPolicyRestMoves.$inferSelect, context: RestContext, actor: PolicyActor,
  targetPunches: Awaited<ReturnType<typeof readRestPunches>>, compensation: boolean, importing = false, relocating = false, direct = false) {
  if (importing && !isRestImportMove(restImportWindow(actor.role), move.originalDate, move.replacementDate))
    throw new TRPCError({ code: "CONFLICT", message: "انتهى استثناء الإدخال. حدّث الصفحة قبل الحفظ" });
  const retro = relocating && !!move.originalSnapshot.restCorrection;
  if (retro) {
    const [existing] = await tx.select({id:overtimes.id}).from(overtimes).where(and(
      eq(overtimes.workerId,move.workerId), eq(overtimes.overtimeKind,"actual"),
      sql`${overtimes.overtimeDate} IN (${move.originalDate}, ${move.replacementDate})`,
      inArray(overtimes.status,["pending","approved","paid"]),
    )).for("update");
    if (existing) throw new TRPCError({code:"CONFLICT", message:"راجع طلب الإضافي الفعلي المرتبط بأحد اليومين قبل تبديل الراحة حتى لا تُحتسب الساعات مرتين."});
  }
  if (move.replacementDate < operationalDate() && !importing && !retro) throw new TRPCError({ code: "CONFLICT", message: "انتهى اليوم البديل؛ اختر طلبًا جديدًا بتاريخ مناسب" });
  const assignments = await tx.select().from(shiftAssignments).where(and(eq(shiftAssignments.workerId, move.workerId), sql`${shiftAssignments.workDate} = ${move.replacementDate}`, inArray(shiftAssignments.status, ["planned", "confirmed", "completed"]))).for("update");
  if (!retro && assignments.some((row) => row.status === "completed" || (move.replacementDate === operationalDate() && shiftBounds(move.replacementDate, row).start <= Date.now()))) throw new TRPCError({ code: "CONFLICT", message: "بدأ دوام اليوم البديل أو اكتمل؛ اختر يومًا لم يبدأ دوامه" });
  if (importing && assignments.length)
    throw new TRPCError({ code: "CONFLICT", message: "توجد فترة عمل مسجلة في اليوم البديل. راجعها قبل إدخال الراحة بأثر رجعي" });
  if (!direct && !(retro && canDecideRest(actor) && move.decidedBy !== move.requestedBy) &&
      await replacementHasAttendance(tx, context.person, move.replacementDate, targetPunches))
    throw new TRPCError({ code: "CONFLICT", message: "سُجلت حركة حضور في اليوم البديل. اختر يومًا آخر" });
  const periodIds = Array.from(new Set(assignments.map((assignment) => assignment.periodId)));
  if (periodIds.length) {
    const periods = await tx.select().from(schedulePeriods).where(inArray(schedulePeriods.id, periodIds));
    if (periods.some((period) => ["archived", "cancelled"].includes(period.status) ||
        (period.status === "locked" && !(retro && canDecideRest(actor) && move.decidedBy !== move.requestedBy))))
      throw new TRPCError({ code: "CONFLICT", message: "الراحة البديلة تؤثر على جدول مقفل؛ راجعه قبل النقل" });
  }
  const types: { code: string; nameAr: string; nameEn: string; date: string; previous: RestContext["original"] }[] = [
    { code: "WORKDAY_OVERRIDE", nameAr: "يوم عمل بدل الراحة", nameEn: "Workday replacing moved rest", date: move.originalDate, previous: context.original },
    { code: "REST", nameAr: "راحة أسبوعية", nameEn: "Weekly rest", date: move.replacementDate, previous: context.replacement },
  ];
  // A compensatory day must not turn historical rest work into ordinary hours.
  const affected = compensation ? types.filter(type => type.code === "REST") : types;
  for (const type of affected) {
    await tx.insert(dayTypes).values({ code: type.code, nameAr: type.nameAr, nameEn: type.nameEn }).onDuplicateKeyUpdate({ set: { code: sql`${dayTypes.code}` } });
    const [dayType] = await tx.select().from(dayTypes).where(eq(dayTypes.code, type.code));
    const values = { workerId: move.workerId, date: new Date(`${type.date}T00:00:00Z`), dayTypeId: dayType.id, reason: `نقل الراحة #${move.id}: ${move.reason}`, approvedBy: actor.id, approvedAt: new Date() };
    const [entry] = await tx.insert(workerCalendar).values(values).$returningId();
    await tx.insert(auditLogs).values({ entityType: "worker_calendar", entityId: entry.id, action: "create", performedBy: actor.id, oldValues: type.previous ? JSON.stringify(type.previous) : null, newValues: JSON.stringify({ ...values, code: type.code, restMoveId: move.id }), reason: move.reason });
  }
  // The weekly editor relocates the whole day and reconciles overtime in this transaction.
  for (const assignment of relocating ? [] : assignments) {
    await tx.update(shiftAssignments).set({ status: "cancelled", cancelReason: `راحة بديلة معتمدة: ${move.id}`, updatedBy: actor.id }).where(eq(shiftAssignments.id, assignment.id));
    await tx.insert(auditLogs).values({ entityType: "shift_assignment", entityId: assignment.id, action: "update", performedBy: actor.id, oldValues: JSON.stringify(assignment), newValues: JSON.stringify({ status: "cancelled", restMoveId: move.id }), reason: move.reason });
  }
  await queuePolicyAction({ workerId: move.workerId, workDate: move.originalDate, action: "refresh_worker_balances", eventKey: policyContentHash({ action: "refresh_worker_balances", restMoveId: move.id }), payload: { workerId: move.workerId, dates: affected.map(type => type.date), restMoveId: move.id } }, tx);
  return assignments.map((assignment) => assignment.supervisorId);
}

export async function requestRestMove(actor: PolicyActor, input: RestMoveInput) {
  if (!canRequestRest(actor)) throw new TRPCError({ code: "FORBIDDEN", message: "ليس لديك صلاحية نقل الراحة" });
  const window = restImportWindow(actor.role);
  const importMove = window && input.replacementDate < operationalDate() && isRestImportMove(window, input.originalDate, input.replacementDate);
  const status = importMove ? "approved" : restMoveTiming(input.originalDate, input.replacementDate, operationalDate());
  if (input.approveAsSupervisor && !canReviewStage(actor, "supervisor"))
    throw new TRPCError({ code: "FORBIDDEN", message: "الموافقة الأولى لمشرف العامل فقط" });
  if (input.approveAsSupervisor && status !== "pending")
    throw new TRPCError({ code: "CONFLICT", message: "تغيّر أسبوع النقل. حدّث الصفحة وراجع التاريخ قبل الحفظ" });
  await assertWorkerInScope(actor, input.workerId, input.originalDate);
  const db = await requirePolicyDb();
  const [source, target] = await Promise.all([
    importMove ? null : readRestPunches(input.workerId, input.originalDate, true),
    status === "approved" ? readRestPunches(input.workerId, input.replacementDate, true) : null,
  ]);
  return db.transaction(tx => recordRestMove(tx, actor, input, status, source, target, !!importMove));
}

// Only called from the weekly editor inside its locked, two-day save.
export async function swapPlannedRest(tx: PolicyClient, actor: PolicyActor, input: RestMoveInput, check?: RestSwapCheck) {
  if (!canRequestRest(actor)) throw new TRPCError({ code: "FORBIDDEN", message: "ليس لديك صلاحية نقل الراحة" });
  if (input.originalDate === input.replacementDate || sundayOf(input.originalDate) !== sundayOf(input.replacementDate))
    throw new TRPCError({code: "BAD_REQUEST", message: "التبديل متاح داخل الأسبوع نفسه فقط"});
  if (check && input.reason.trim().length < 3)
    throw new TRPCError({code: "BAD_REQUEST", message: "اكتب سبب تبديل الراحة بأثر رجعي"});
  return recordRestMove(tx, actor, input, "approved", check?.source ?? null, check?.target ?? null, false, true, check);
}

async function recordRestMove(tx: PolicyClient, actor: PolicyActor, input: RestMoveInput,
  status: "approved" | "pending", source: Awaited<ReturnType<typeof readRestPunches>>,
  target: Awaited<ReturnType<typeof readRestPunches>>, importMove: boolean, relocating = false, check?: RestSwapCheck) {
    const window = restImportWindow(actor.role);
    // Context locks the worker, serializing all its rest moves and schedule writes.
    const context = await restContext(tx, input.workerId, input.originalDate, input.replacementDate);
    const existing = await tx.select().from(workPolicyRestMoves).where(and(eq(workPolicyRestMoves.workerId, input.workerId), inArray(workPolicyRestMoves.status, ["pending", "approved"]))).for("update");
    if (relocating && existing.some(move => move.status === "approved" &&
        (sundayOf(move.originalDate) !== sundayOf(move.replacementDate) || move.history.some(e => e.compensation)) &&
        [move.originalDate, move.replacementDate].some(d => d === input.originalDate || d === input.replacementDate)))
      throw new TRPCError({code: "CONFLICT", message: "راجع الراحة التعويضية أو المنقولة من أسبوع آخر قبل التبديل"});
    if (!relocating && existing.some(move => move.status === "approved" && move.originalDate === input.originalDate))
      throw new TRPCError({ code: "CONFLICT", message: "سبق اعتماد بديل ليوم الراحة الأصلي" });
    const overlaps = existing.filter((move) => move.status === "pending" && [move.originalDate, move.replacementDate].some((date) => [input.originalDate, input.replacementDate].includes(date)));
    const [pending] = overlaps;
    // The weekly editor has revalidated the worker link, scope and locked assignments.
    // An administrator may have filed the same swap for the owner of these shifts.
    const ownsWorkDay = actor.role === "supervisor" && check && check.periods.length > 0 &&
      check.periods.every(period => period.supervisorId === actor.id);
    const retry = pending && overlaps.length === 1 && check && pending.originalSnapshot?.restCorrection === true &&
      pending.originalDate === input.originalDate && pending.replacementDate === input.replacementDate &&
      pending.originalSnapshot.periodId === check.periodId &&
      (ownsWorkDay || pending.requestedBy === actor.id || canDecideRest(actor)) &&
      Array.isArray(pending.originalSnapshot.periods) &&
      sameShiftDay(pending.originalSnapshot.periods, check.periods) &&
      directRestSwap(sundayOf(input.originalDate));
    if (pending && !retry) {
      if (!relocating && pending.originalDate === input.originalDate && pending.replacementDate === input.replacementDate) return { id: pending.id, status: pending.status, stage: reviewStage(pending), duplicate: true };
      throw new TRPCError({ code: "CONFLICT", message: "يوجد طلب نقل راحة معلق يتداخل مع أحد اليومين" });
    }
    const id = pending?.id ?? randomUUID(), now = new Date();
    if (relocating && !check && (input.originalDate <= operationalDate(now) || input.replacementDate <= operationalDate(now)))
      throw new TRPCError({code: "CONFLICT", message: "بدأ أحد اليومين. راجع طلب نقل الراحة."});
    if (!relocating && !importMove && restMoveTiming(input.originalDate, input.replacementDate, operationalDate(now)) !== status)
      throw new TRPCError({ code: "CONFLICT", message: "تغيّر اليوم الوظيفي. حدّث الطلب قبل الحفظ" });
    // On a swap the original rest becomes a workday. Its punches are expected.
    // Review the day becoming rest, including incomplete or unavailable evidence.
    const originalEvidence = importMove ? null : await restAttendance(tx, context.person, input.originalDate, source);
    const evidence = check ? await restAttendance(tx, context.person, input.replacementDate, target) : originalEvidence;
    let direct = false, hasPunches = false;
    if (check) {
      const [period] = await tx.select().from(schedulePeriods).where(eq(schedulePeriods.id, check.periodId)).for("update");
      if (!period || !["draft","published","locked"].includes(period.status))
        throw new TRPCError({ code: "CONFLICT", message: "الجدول مؤرشف أو ملغى أو لم يعد متاحًا" });
      direct = period.status !== "locked" && directRestSwap(sundayOf(input.originalDate), operationalDate(now));
      if (pending && !direct)
        throw new TRPCError({ code:"CONFLICT", message:"الطلب بانتظار المراجعة. لا يمكن التبديل مباشرة في هذا الأسبوع." });
      if (direct) {
        hasPunches = await replacementHasAttendance(tx, context.person, input.replacementDate, target);
      } else if (period.status === "locked" || sundayOf(input.originalDate) < sundayOf(operationalDate(now)) ||
          check.periods.some(p => p.status === "completed") ||
          !evidence || !["no_punches", "future"].includes(evidence.state))
        status = "pending";
    }
    const event = { actorId: actor.id, at: now.toISOString(), reason: input.reason.trim(), evidence };
    const values: RestMove = {
      id, workerId: input.workerId, originalDate: input.originalDate, replacementDate: input.replacementDate,
      status, reason: event.reason, requestedBy: pending?.requestedBy ?? actor.id, requestedAt: pending?.requestedAt ?? now,
      decidedBy: status === "approved" ? actor.id : null,
      decidedAt: status === "approved" ? now : null,
      decisionNote: status === "pending" ? null : direct && hasPunches
        ? "تم التبديل مع وجود حركات حضور في يوم الراحة الجديد. للاطلاع فقط."
        : relocating ? "تبديل الراحة والدوام داخل الأسبوع نفسه من شفتات"
        : importMove && window ? `استثناء إدخال مؤقت للأدمن من ${window.from} إلى ${window.to}`
        : status === "approved" ? "نقل الراحة داخل الأسبوع الحالي من صلاحية المشرف" : null,
      originalSnapshot: pending?.originalSnapshot ?? {
        evidence,
        ...(check && { restCorrection: true, periods: check.periods, originalEvidence, periodId: check.periodId }),
        original: context.original ?? null, replacement: context.replacement ?? null,
        originalRestDay: context.restDays.get(input.originalDate) ?? null,
        replacementRestDay: context.restDays.get(input.replacementDate) ?? null,
      },
      history: [
        ...(pending?.history ?? [{ ...event, action: "requested", status }]),
        ...(direct ? [{ ...event, action: "direct_swap", status, originalEvidence, hasPunches, retried: !!pending }] : []),
        ...(input.approveAsSupervisor ? [{ ...event, action: "supervisor_approved" }] : []),
      ],
    };
    if (pending) {
      await tx.update(workPolicyRestMoves).set({
        status, reason: values.reason, decidedAt: now, decidedBy: actor.id,
        decisionNote: values.decisionNote, history: values.history,
      }).where(eq(workPolicyRestMoves.id, pending.id));
      // A queued request for approval would be misleading after the retry.
      await tx.update(workPolicyOutbox).set({
        status: "completed", completedAt: now, claimedAt: null,
        lastError: "STALE: تم تبديل الراحة مباشرة ولم يعد طلب الاعتماد قائمًا",
      }).where(and(
        eq(workPolicyOutbox.workerId, input.workerId),
        eq(workPolicyOutbox.action, "notify_supervisor"),
        inArray(workPolicyOutbox.status, ["pending","needs_review"]),
        sql`JSON_UNQUOTE(JSON_EXTRACT(${workPolicyOutbox.payload}, '$.restMoveId')) = ${pending.id}`,
      ));
    } else await tx.insert(workPolicyRestMoves).values(values);
    const supervisors = status === "approved" ? await applyRestMove(tx, values, context, actor, target, false, importMove, relocating, direct) : [];
    await tx.insert(auditLogs).values({ entityType: "policy_rest_move", entityId: input.workerId, action: pending ? "update" : "create", performedBy: actor.id,
      ...(pending && { oldValues: JSON.stringify(pending) }), newValues: JSON.stringify(values), reason: input.reason.trim() });
    // Informational only. No decision, pending task or WhatsApp delivery.
    if (hasPunches) {
      for (const userId of await administrativeRecipients(tx, context)) {
        await createTransactionalNotification(tx, {
          userId, type: "info", title: "تبديل راحة مع وجود بصمات · للاطلاع",
          message: `نُقلت راحة ${context.person.nameAr} (${context.person.employeeId}) من ${input.originalDate} إلى ${input.replacementDate}. توجد حركات حضور في يوم الراحة الجديد. لا يلزم اعتماد.`,
          actionUrl: `/policy-reviews?tab=rest&workerId=${input.workerId}&fromDate=${input.replacementDate}&toDate=${input.replacementDate}`,
        });
      }
    }
    // Weekly editing already notifies linked supervisors. The rest workflow's
    // separate notification queue would also send WhatsApp during planning.
    if (!relocating || status === "pending") await notifyRestMove(tx, values, context, supervisors);
    return { id, status, stage: reviewStage(values), duplicate: false };
}

export async function decideRestMove(actor: PolicyActor, input: RestDecision) {
  const stage = input.stage ?? "administration";
  if (!canReviewStage(actor, stage))
    throw new TRPCError({ code: "FORBIDDEN", message: "ليس لديك صلاحية اتخاذ القرار في هذه المرحلة" });
  const db = await requirePolicyDb();
  const [snapshot] = await db.select().from(workPolicyRestMoves).where(eq(workPolicyRestMoves.id, input.id));
  if (!snapshot) throw new TRPCError({ code: "NOT_FOUND", message: "طلب نقل الراحة غير موجود" });
  await assertWorkerInScope(actor, snapshot.workerId, snapshot.originalDate);
  const retro = !!snapshot.originalSnapshot.restCorrection;
  if (retro) await assertWorkerInScope(actor, snapshot.workerId, snapshot.replacementDate);
  const [source, target] = !input.approved ? [null, null] : await Promise.all([
    readRestPunches(snapshot.workerId, snapshot.originalDate, true),
    stage === "administration" ? readRestPunches(snapshot.workerId, snapshot.replacementDate, true) : null,
  ]);
  const decide = async (tx: PolicyClient) => {
    // Lock the worker before the request, in the same order as requestRestMove.
    const context = await restContext(tx, snapshot.workerId, snapshot.originalDate, snapshot.replacementDate, input.approved);
    const [move] = await tx.select().from(workPolicyRestMoves).where(eq(workPolicyRestMoves.id, input.id)).for("update");
    if (!move || move.status !== "pending")
      throw new TRPCError({ code: "CONFLICT", message: "تم التعامل مع طلب نقل الراحة. حدّث الصفحة" });
    if (reviewStage(move) !== stage)
      throw new TRPCError({ code: "CONFLICT", message: reviewStage(move) === "supervisor"
        ? "ينتظر الطلب موافقة المشرف أولًا" : "سبق أن وافق المشرف. الطلب بانتظار الشؤون الإدارية" });
    if (retro !== !!move.originalSnapshot.restCorrection || move.workerId !== snapshot.workerId ||
        move.originalDate !== snapshot.originalDate || move.replacementDate !== snapshot.replacementDate)
      throw new TRPCError({ code: "CONFLICT", message: "تغيّر طلب الراحة. حدّث الصفحة" });
    if (supervisorApproval(move)?.actorId === actor.id || (retro && move.requestedBy === actor.id))
      throw new TRPCError({ code: "FORBIDDEN", message: "يجب أن يصدر الاعتماد النهائي من شخص آخر" });
    const now = new Date();
    if (input.approved && !retro && move.replacementDate < operationalDate(now))
      throw new TRPCError({ code: "CONFLICT", message: "انتهى يوم الراحة البديل. اختر تاريخًا جديدًا" });
    const evidence = !input.approved ? null : retro
      ? await restAttendance(tx, context.person, move.replacementDate, target)
      : await restAttendance(tx, context.person, move.originalDate, source);
    const compensation = !retro && !!evidence && evidence.state !== "future";
    if (evidence && evidence.state !== "future" && input.reviewedEvidence !== evidence.state)
      throw new TRPCError({ code: "CONFLICT", message: "تغيّرت نتيجة التحقق من الحضور. حدّث البصمات وراجعها قبل الموافقة" });
    if (stage === "administration" && evidence && (retro
        ? ["partial", "unavailable", "unlinked"].includes(evidence.state)
        : requiresAttendanceReview(evidence.state)))
      throw new TRPCError({ code: "CONFLICT", message: "الطلب قيد المراجعة حتى تكتمل البصمات أو يُعتمد تصحيح الحضور" });
    const forward = input.approved && stage === "supervisor";
    const status = forward ? "pending" : input.approved ? "approved" : "rejected";
    const event = {
      action: forward ? "supervisor_approved" : status,
      stage, actorId: actor.id, at: now.toISOString(), reason: input.reason.trim(), evidence,
      compensation,
      ...(retro && input.approved && { originalEvidence: await restAttendance(tx, context.person, move.originalDate, source) }),
    };
    const next = {
      status, history: [...move.history, event],
      ...(forward ? {} : { decidedBy: actor.id, decidedAt: now, decisionNote: event.reason }),
    };
    const resolved = { ...move, ...next };
    if(status==="approved" && compensation){
      const [extra]=await tx.select({id:overtimes.id}).from(overtimes).where(and(eq(overtimes.workerId,move.workerId),sql`${overtimes.overtimeDate} = ${move.originalDate}`,eq(overtimes.overtimeKind,"actual"),inArray(overtimes.status,["pending","approved","paid"]))).for("update");
      if(extra)throw new TRPCError({code:"CONFLICT",message:"يوجد طلب إضافي فعلي ليوم الراحة. راجع الطلب قبل اعتماد التعويض."});
    }
    const supervisors = status === "approved" ? await applyRestMove(tx, resolved, context, actor, target, compensation, false, retro) : [];
    await tx.update(workPolicyRestMoves).set(next).where(eq(workPolicyRestMoves.id, move.id));
    await tx.insert(auditLogs).values({
      entityType: "policy_rest_move", entityId: move.workerId,
      action: forward ? "update" : input.approved ? "approve" : "reject",
      performedBy: actor.id, oldValues: JSON.stringify(move), newValues: JSON.stringify(resolved), reason: event.reason,
    });
    await notifyRestMove(tx, resolved, context, supervisors);
    return { id: move.id, status, stage: reviewStage(resolved) };
  };
  if (retro && input.approved) {
    // Reuse the weekly writer so approval, calendar, shifts and balances commit together.
    const { swapWeeklyRest } = await import("../schedules/weekly-board.service");
    await swapWeeklyRest(actor, {
      workerId: snapshot.workerId, restDate: snapshot.originalDate, workDate: snapshot.replacementDate,
      periods: snapshot.originalSnapshot.periods as ShiftDaySnapshot, reason: input.reason,
    }, async tx => { await decide(tx); });
    return { id: snapshot.id, status: "approved", stage: null };
  }
  return db.transaction(decide);
}

const day = z.string().refine(isCalendarDate, "اختر تاريخًا صحيحًا");
const reason = z.string().trim().min(3, "اكتب سبب نقل الراحة أو قرار المراجعة").max(2000);
const safe = async <T>(work: () => Promise<T>): Promise<T> => { try { return await work(); } catch (error) { if (isPolicySchemaMissing(error)) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "أكمل ترحيل جداول مركز السياسات ونقل الراحة أولًا" }); throw error; } };
export const policyRestRouter = router({
  evidence: protectedProcedure.input(z.object({ workerId: z.number().int().positive(), originalDate: day })).query(({ ctx, input }) => safe(() => previewRestAttendance(ctx.user, input))),
  list: protectedProcedure.input(z.object({ workerId: z.number().int().positive().optional(), fromDate: day, toDate: day }).refine((value) => value.toDate >= value.fromDate && value.toDate <= addCalendarDays(value.fromDate, 366), "اختر مدة صحيحة لا تزيد على سنة")).query(({ ctx, input }) => listRestMoves(ctx.user, input)),
  request: protectedProcedure.input(z.object({ workerId: z.number().int().positive(), originalDate: day, replacementDate: day, reason, approveAsSupervisor: z.boolean().optional() })).mutation(({ ctx, input }) => safe(() => requestRestMove(ctx.user, input))),
  decide: protectedProcedure.input(z.object({ id: z.string().uuid(), approved: z.boolean(), reason, stage: z.enum(["supervisor", "administration"]).optional(), reviewedEvidence: z.enum(restEvidenceStates).optional() })).mutation(({ ctx, input }) => safe(() => decideRestMove(ctx.user, input))),
});
