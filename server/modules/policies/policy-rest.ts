import { randomUUID } from "node:crypto";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { and, desc, eq, inArray, isNull, lte, or, sql } from "drizzle-orm";
import { auditLogs, branches, dayTypes, schedulePeriods, shiftAssignments, supervisorAssignments, userAccessScopes, users, workers, workerCalendar, workerScheduleSettings, workPolicyRestMoves } from "../../../drizzle/schema";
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
import { restImportWindow, isRestImportMove } from "./rest-import-window";

const canRequestRest = (actor: PolicyActor) => ["admin", "hr_admin", "supervisor"].includes(actor.role) && hasPermission(actor, "schedule:update");
const canDecideRest = (actor: PolicyActor) => ["admin", "hr_admin"].includes(actor.role) && hasPermission(actor, "schedule:approve");
export type RestMoveInput = { workerId: number; originalDate: string; replacementDate: string; reason: string };

/** Validates planning dates without mutating them; next-week moves always await HR. */
export function restMoveTiming(originalDate: string, replacementDate: string, today: string): "approved" | "pending" {
  if (![originalDate, replacementDate, today].every(isCalendarDate)) throw new TRPCError({ code: "BAD_REQUEST", message: "اختر تواريخ صحيحة لنقل الراحة" });
  const weekStart = sundayOf(today), weekEnd = addCalendarDays(weekStart, 6);
  if (originalDate < today || originalDate > weekEnd) throw new TRPCError({ code: "BAD_REQUEST", message: "يوم الراحة الأصلي يجب أن يكون اليوم أو يومًا قادمًا داخل الأسبوع الحالي" });
  if (replacementDate < today || replacementDate === originalDate) throw new TRPCError({ code: "BAD_REQUEST", message: "اختر يومًا بديلًا مختلفًا لم ينتهِ" });
  if (replacementDate >= weekStart && replacementDate <= weekEnd) return "approved";
  if (replacementDate >= addCalendarDays(weekStart, 7) && replacementDate <= addCalendarDays(weekStart, 13)) return "pending";
  throw new TRPCError({ code: "BAD_REQUEST", message: "نقل الراحة متاح داخل الأسبوع الحالي أو إلى الأسبوع القادم بموافقة الشؤون الإدارية" });
}

export async function listRestMoves(actor: PolicyActor, input: { workerId?: number; fromDate: string; toDate: string }) {
  requirePolicyRead(actor);
  const importWindow = restImportWindow(actor.role);
  const base = { ready: false, items: [] as (typeof workPolicyRestMoves.$inferSelect & { name: string; employeeId: string })[], canRequest: canRequestRest(actor), canDecide: canDecideRest(actor), truncated: false };
  const db = await getDb(); if (!db) return { ...base, importWindow };
  const ids = await getScopedWorkerIdsInRange(actor, input.fromDate, input.toDate);
  if (input.workerId) await assertWorkerInScope(actor, input.workerId, input.fromDate);
  if (ids && !ids.length) return { ...base, importWindow, ready: true };
  try {
    const rows = await db.select({ move: workPolicyRestMoves, name: workers.nameAr, employeeId: workers.employeeId }).from(workPolicyRestMoves).innerJoin(workers, eq(workers.id, workPolicyRestMoves.workerId)).where(and(
      sql`(${workPolicyRestMoves.originalDate} BETWEEN ${input.fromDate} AND ${input.toDate} OR ${workPolicyRestMoves.replacementDate} BETWEEN ${input.fromDate} AND ${input.toDate})`,
      ids ? inArray(workPolicyRestMoves.workerId, ids) : undefined, input.workerId ? eq(workPolicyRestMoves.workerId, input.workerId) : undefined,
    )).orderBy(desc(workPolicyRestMoves.requestedAt)).limit(501);
    return { ...base, importWindow, ready: true, items: rows.slice(0, 500).map(({ move, ...person }) => ({ ...move, ...person })), truncated: rows.length > 500 };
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
async function notifyRestMove(tx: PolicyClient, move: typeof workPolicyRestMoves.$inferSelect, context: RestContext, state: "pending" | "approved" | "rejected", extraSupervisors: number[] = []) {
  const administrators = await administrativeRecipients(tx, context);
  const links = state === "pending" ? [] : await tx.select({ id: supervisorAssignments.supervisorId }).from(supervisorAssignments).where(and(eq(supervisorAssignments.workerId, move.workerId), lte(supervisorAssignments.effectiveFrom, new Date(`${move.replacementDate > move.originalDate ? move.replacementDate : move.originalDate}T00:00:00Z`)), or(isNull(supervisorAssignments.effectiveTo), sql`${supervisorAssignments.effectiveTo} >= ${move.originalDate < move.replacementDate ? move.originalDate : move.replacementDate}`)));
  const recipients = Array.from(new Set(state === "pending" ? administrators : [...administrators, move.requestedBy, ...links.map((link) => link.id), ...extraSupervisors]));
  const title = state === "pending" ? "طلب نقل راحة للأسبوع القادم" : state === "approved" ? "اعتماد نقل يوم الراحة" : "رفض نقل يوم الراحة";
  const message = `${context.person.nameAr} (${context.person.employeeId}): ${move.originalDate} ← ${move.replacementDate}. ${state === "pending" ? "بانتظار موافقة الشؤون الإدارية؛ الجدول لم يتغير." : state === "approved" ? "أصبح اليوم الأصلي يوم عمل عاديًا والبديل راحة؛ راجع جدولة الفترات والتغطية البديلة." : `لم يتغير الجدول. ${move.decisionNote ?? ""}`}`;
  for (const recipientId of recipients) await queuePolicyAction({ workerId: move.workerId, workDate: move.originalDate, action: "notify_supervisor", eventKey: policyContentHash({ restMoveId: move.id, recipientId, state }), payload: { recipientId, title, message, actionUrl: `/workers/${move.workerId}`, restMoveId: move.id } }, tx);
}

async function applyRestMove(tx: PolicyClient, move: typeof workPolicyRestMoves.$inferSelect, context: RestContext, actor: PolicyActor) {
  const importing = isRestImportMove(restImportWindow(actor.role), move.originalDate, move.replacementDate);
  if (move.replacementDate < operationalDate() && !importing) throw new TRPCError({ code: "CONFLICT", message: "انتهى اليوم البديل؛ اختر طلبًا جديدًا بتاريخ مناسب" });
  const assignments = await tx.select().from(shiftAssignments).where(and(eq(shiftAssignments.workerId, move.workerId), sql`${shiftAssignments.workDate} = ${move.replacementDate}`, inArray(shiftAssignments.status, ["planned", "confirmed", "completed"]))).for("update");
  if (assignments.some((row) => row.status === "completed" || (move.replacementDate === operationalDate() && shiftBounds(move.replacementDate, row).start <= Date.now()))) throw new TRPCError({ code: "CONFLICT", message: "بدأ دوام اليوم البديل أو اكتمل؛ اختر يومًا لم يبدأ دوامه" });
  const periodIds = Array.from(new Set(assignments.map((assignment) => assignment.periodId)));
  if (periodIds.length) {
    const periods = await tx.select().from(schedulePeriods).where(inArray(schedulePeriods.id, periodIds));
    if (periods.some((period) => ["locked", "archived", "cancelled"].includes(period.status))) throw new TRPCError({ code: "CONFLICT", message: "الراحة البديلة تؤثر على جدول مقفل؛ راجعه قبل النقل" });
  }
  const types: { code: string; nameAr: string; nameEn: string; date: string; previous: RestContext["original"] }[] = [
    { code: "WORKDAY_OVERRIDE", nameAr: "يوم عمل بدل الراحة", nameEn: "Workday replacing moved rest", date: move.originalDate, previous: context.original },
    { code: "REST", nameAr: "راحة أسبوعية", nameEn: "Weekly rest", date: move.replacementDate, previous: context.replacement },
  ];
  for (const type of types) {
    await tx.insert(dayTypes).values({ code: type.code, nameAr: type.nameAr, nameEn: type.nameEn }).onDuplicateKeyUpdate({ set: { code: sql`${dayTypes.code}` } });
    const [dayType] = await tx.select().from(dayTypes).where(eq(dayTypes.code, type.code));
    const values = { workerId: move.workerId, date: new Date(`${type.date}T00:00:00Z`), dayTypeId: dayType.id, reason: `نقل الراحة #${move.id}: ${move.reason}`, approvedBy: actor.id, approvedAt: new Date() };
    const [entry] = await tx.insert(workerCalendar).values(values).$returningId();
    await tx.insert(auditLogs).values({ entityType: "worker_calendar", entityId: entry.id, action: "create", performedBy: actor.id, oldValues: type.previous ? JSON.stringify(type.previous) : null, newValues: JSON.stringify({ ...values, code: type.code, restMoveId: move.id }), reason: move.reason });
  }
  for (const assignment of assignments) {
    await tx.update(shiftAssignments).set({ status: "cancelled", cancelReason: `راحة بديلة معتمدة: ${move.id}`, updatedBy: actor.id }).where(eq(shiftAssignments.id, assignment.id));
    await tx.insert(auditLogs).values({ entityType: "shift_assignment", entityId: assignment.id, action: "update", performedBy: actor.id, oldValues: JSON.stringify(assignment), newValues: JSON.stringify({ status: "cancelled", restMoveId: move.id }), reason: move.reason });
  }
  await queuePolicyAction({ workerId: move.workerId, workDate: move.originalDate, action: "refresh_worker_balances", eventKey: policyContentHash({ action: "refresh_worker_balances", restMoveId: move.id }), payload: { workerId: move.workerId, dates: [move.originalDate, move.replacementDate], restMoveId: move.id } }, tx);
  return assignments.map((assignment) => assignment.supervisorId);
}

export async function requestRestMove(actor: PolicyActor, input: RestMoveInput) {
  if (!canRequestRest(actor)) throw new TRPCError({ code: "FORBIDDEN", message: "ليس لديك صلاحية نقل الراحة" });
  const importMove = isRestImportMove(restImportWindow(actor.role), input.originalDate, input.replacementDate);
  const status = importMove ? "approved" : restMoveTiming(input.originalDate, input.replacementDate, operationalDate());
  await assertWorkerInScope(actor, input.workerId, input.originalDate);
  const db = await requirePolicyDb();
  return db.transaction(async (tx) => {
    // Context locks the worker, serializing all its rest moves and schedule writes.
    const context = await restContext(tx, input.workerId, input.originalDate, input.replacementDate);
    const existing = await tx.select().from(workPolicyRestMoves).where(and(eq(workPolicyRestMoves.workerId, input.workerId), inArray(workPolicyRestMoves.status, ["pending", "approved"]))).for("update");
    const pending = existing.find((move) => move.status === "pending" && [move.originalDate, move.replacementDate].some((date) => [input.originalDate, input.replacementDate].includes(date)));
    if (pending) {
      if (pending.originalDate === input.originalDate && pending.replacementDate === input.replacementDate) return { id: pending.id, status: pending.status };
      throw new TRPCError({ code: "CONFLICT", message: "يوجد طلب نقل راحة معلق يتداخل مع أحد اليومين" });
    }
    const id = randomUUID(), now = new Date();
    const values = { id, workerId: input.workerId, originalDate: input.originalDate, replacementDate: input.replacementDate, status, reason: input.reason.trim(), requestedBy: actor.id, requestedAt: now, decidedBy: status === "approved" ? actor.id : null, decidedAt: status === "approved" ? now : null, decisionNote: importMove ? "استثناء إدخال مؤقت للأدمن لأسبوع 6–12 ديسمبر 2026" : status === "approved" ? "نقل الراحة داخل الأسبوع الحالي من صلاحية المشرف" : null, originalSnapshot: { original: context.original ?? null, replacement: context.replacement ?? null, originalRestDay: context.restDays.get(input.originalDate) ?? null, replacementRestDay: context.restDays.get(input.replacementDate) ?? null }, history: [{ action: "requested", actorId: actor.id, status, at: now.toISOString(), reason: input.reason.trim() }] };
    await tx.insert(workPolicyRestMoves).values(values);
    const supervisors = status === "approved" ? await applyRestMove(tx, values, context, actor) : [];
    await tx.insert(auditLogs).values({ entityType: "policy_rest_move", entityId: input.workerId, action: "create", performedBy: actor.id, newValues: JSON.stringify(values), reason: input.reason.trim() });
    await notifyRestMove(tx, values, context, status, supervisors);
    return { id, status };
  });
}

export async function decideRestMove(actor: PolicyActor, input: { id: string; approved: boolean; reason: string }) {
  if (!canDecideRest(actor)) throw new TRPCError({ code: "FORBIDDEN", message: "نقل الراحة إلى الأسبوع القادم يحتاج موافقة الشؤون الإدارية" });
  const db = await requirePolicyDb();
  const [snapshot] = await db.select().from(workPolicyRestMoves).where(eq(workPolicyRestMoves.id, input.id));
  if (!snapshot) throw new TRPCError({ code: "NOT_FOUND", message: "طلب نقل الراحة غير موجود" });
  await assertWorkerInScope(actor, snapshot.workerId, snapshot.originalDate);
  return db.transaction(async (tx) => {
    const context = await restContext(tx, snapshot.workerId, snapshot.originalDate, snapshot.replacementDate, input.approved);
    const [move] = await tx.select().from(workPolicyRestMoves).where(eq(workPolicyRestMoves.id, input.id)).for("update");
    if (!move || move.status !== "pending") throw new TRPCError({ code: "CONFLICT", message: "تم التعامل مع طلب نقل الراحة؛ حدّث الصفحة" });
    const now = new Date(), status = input.approved ? "approved" : "rejected";
    const next = { status, decidedBy: actor.id, decidedAt: now, decisionNote: input.reason.trim(), history: [...move.history, { action: status, actorId: actor.id, at: now.toISOString(), reason: input.reason.trim() }] };
    const resolved = { ...move, ...next };
    const supervisors = input.approved ? await applyRestMove(tx, resolved, context, actor) : [];
    await tx.update(workPolicyRestMoves).set(next).where(eq(workPolicyRestMoves.id, move.id));
    await tx.insert(auditLogs).values({ entityType: "policy_rest_move", entityId: move.workerId, action: input.approved ? "approve" : "reject", performedBy: actor.id, oldValues: JSON.stringify(move), newValues: JSON.stringify(resolved), reason: input.reason.trim() });
    await notifyRestMove(tx, resolved, context, status, supervisors);
    return { id: move.id, status };
  });
}

const day = z.string().refine(isCalendarDate, "اختر تاريخًا صحيحًا");
const reason = z.string().trim().min(3, "اكتب سبب نقل الراحة أو قرار المراجعة").max(2000);
const safe = async <T>(work: () => Promise<T>): Promise<T> => { try { return await work(); } catch (error) { if (isPolicySchemaMissing(error)) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "أكمل ترحيل جداول مركز السياسات ونقل الراحة أولًا" }); throw error; } };
export const policyRestRouter = router({
  list: protectedProcedure.input(z.object({ workerId: z.number().int().positive().optional(), fromDate: day, toDate: day }).refine((value) => value.toDate >= value.fromDate && value.toDate <= addCalendarDays(value.fromDate, 366), "اختر مدة صحيحة لا تزيد على سنة")).query(({ ctx, input }) => listRestMoves(ctx.user, input)),
  request: protectedProcedure.input(z.object({ workerId: z.number().int().positive(), originalDate: day, replacementDate: day, reason })).mutation(({ ctx, input }) => safe(() => requestRestMove(ctx.user, input))),
  decide: protectedProcedure.input(z.object({ id: z.string().uuid(), approved: z.boolean(), reason })).mutation(({ ctx, input }) => safe(() => decideRestMove(ctx.user, input))),
});
