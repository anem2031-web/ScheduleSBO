import { visibleDuring } from "../workers/inactivity";
import { compensationDates, overtimeHistory, policyForWeek } from "./worker-overtime";
import type { workerOvertimePolicies, workPolicyRestMoves } from "../../../drizzle/schema";
import type { WorkerOvertimePolicy } from "../../../shared/worker-duty";
import { createHash, randomUUID } from "node:crypto";
import { TRPCError } from "@trpc/server";
import { and, asc, desc, eq, inArray, lte, sql } from "drizzle-orm";
import { shiftAssignments, workers, workerPolicyHours, workPolicyVersions, workPolicyEvaluations, workPolicyReviews, workPolicyReviewEvents, workPolicyOutbox } from "../../../drizzle/schema";
import { policyRulesSchema, type PolicyRules } from "../../../shared/work-policy";
import { operationalDate } from "../../../shared/operational-day";
import { addCalendarDays } from "../../../shared/weekly-schedule";
import { reconstructWorkerDuty } from "../../../shared/worker-duty";
import { getDb } from "../../shared/db";

export type PolicyDatabase = NonNullable<Awaited<ReturnType<typeof getDb>>>;
export type PolicyClient = Pick<PolicyDatabase, "select" | "insert" | "update">;
export const POLICY_ENGINE_VERSION = "wardia-policy-v1";
export const POLICY_REVIEW_KINDS = ["possible_absence", "missing_punch", "late", "early", "break_excess", "break_issue", "break_second", "break_unplanned"] as const;
export const POLICY_REVIEW_STATUSES = ["awaiting_explanation", "awaiting_hr", "awaiting_settlement", "resolved", "withdrawn"] as const;
export type PolicyReviewKind = typeof POLICY_REVIEW_KINDS[number];

export function policyContentHash(value: unknown) {
  const normalize = (item: unknown): unknown => {
    if (item instanceof Date) return item.toISOString();
    if (Array.isArray(item)) return item.map(normalize);
    if (item && typeof item === "object") return Object.fromEntries(Object.entries(item).filter(([, entry]) => entry !== undefined).sort(([a], [b]) => a.localeCompare(b)).map(([key, entry]) => [key, normalize(entry)]));
    return item;
  };
  return createHash("sha256").update(JSON.stringify(normalize(value))).digest("hex");
}
export function isPolicySchemaMissing(error: unknown): boolean {
  let current = error as { code?: string; errno?: number; cause?: unknown } | undefined;
  for (let depth = 0; current && depth < 6; depth++) {
    if (current.code === "ER_NO_SUCH_TABLE" || current.errno === 1146) return true;
    current = current.cause as typeof current;
  }
  return false;
}
export async function requirePolicyDb() {
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "قاعدة بيانات مركز السياسات غير مهيأة" });
  return db;
}

/** Read-only proof of the leave migration and effective-dated rest field before publication. */
export async function hasPolicyLeaveSchema(db: Pick<PolicyDatabase, "execute">): Promise<boolean> {
  const [rows] = await db.execute(sql`SELECT TABLE_NAME AS tableName, COLUMN_NAME AS columnName, COLUMN_TYPE AS columnType
    FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND (
      (TABLE_NAME = 'requests' AND COLUMN_NAME IN ('leave_scope', 'assignment_id', 'leaveKind', 'permissionMode'))
      OR (TABLE_NAME = 'worker_policy_hours' AND COLUMN_NAME IN ('weekly_rest_day','hours_include_break','break_minutes'))
      OR (TABLE_NAME = 'worker_schedule_settings' AND COLUMN_NAME IN ('hours_include_break','break_minutes')))`) as unknown as [Array<{ tableName?:string; columnName: string; columnType: string }>, unknown];
  const columns = new Map(rows.map((row) => [row.columnName.toLowerCase(), row.columnType.toLowerCase()]));
  const enumHas = (column: string, values: string[]) => {
    const type = columns.get(column) ?? "";
    return type.startsWith("enum(") && values.every((value) => type.includes(`'${value}'`));
  };
  return columns.has("assignment_id")
    && columns.has("weekly_rest_day")
    && ['worker_policy_hours','worker_schedule_settings'].every(table => ['hours_include_break','break_minutes'].every(column => rows.some(row=>row.tableName===table&&row.columnName.toLowerCase()===column&&/^(?:tinyint|int|boolean)/.test(row.columnType.toLowerCase()))))
    && enumHas("leave_scope", ["day", "period", "interval"])
    && enumHas("leavekind", ["sick", "annual", "emergency", "permission"])
    && enumHas("permissionmode", ["excused", "make_up", "departure"]);
}
export function presentPolicyVersion(row: typeof workPolicyVersions.$inferSelect) {
  return { ...row, rules: policyRulesSchema.parse(row.rules) as PolicyRules };
}

/** No table creation or activation occurs during reads. Only absent schema has a legacy fallback. */
export async function getPolicyForDate(workDate: string, client?: PolicyClient) {
  const db = client ?? await getDb();
  if (!db) return null;
  try {
    const [row] = await db.select().from(workPolicyVersions).where(lte(workPolicyVersions.effectiveFrom, workDate)).orderBy(desc(workPolicyVersions.effectiveFrom), desc(workPolicyVersions.id)).limit(1);
    if (!row) return null;
    if (row.engineVersion !== POLICY_ENGINE_VERSION) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "نسخة السياسة تتطلب إصدارًا مختلفًا من محرك الحساب" });
    return presentPolicyVersion(row);
  } catch (error) { if (isPolicySchemaMissing(error)) return null; throw error; }
}

export async function getEffectiveWorkerMinutes(workerId: number, workDate: string, fallbackMinutes: number, client?: PolicyClient): Promise<number> {
  const db = client ?? await getDb();
  if (!db) return fallbackMinutes;
  try {
    const [row] = await db.select().from(workerPolicyHours).where(and(eq(workerPolicyHours.workerId, workerId), lte(workerPolicyHours.effectiveFrom, workDate))).orderBy(desc(workerPolicyHours.effectiveFrom), desc(workerPolicyHours.id)).limit(1);
    return row?.requiredMinutes ?? fallbackMinutes;
  } catch (error) {
    if (!isPolicySchemaMissing(error)) throw error;
    if (await getPolicyForDate(workDate)) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "سجل ساعات العامل المؤرخ غير مهيأ رغم وجود سياسة نافذة" });
    return fallbackMinutes;
  }
}

type WorkerDefaults = Pick<typeof workerPolicyHours.$inferSelect,
  "workerId" | "requiredMinutes" | "weeklyRestDay" | "breakMinutes">;

/** Read the same effective revision for all three settings, once per authorized page.
 * Null in a dated revision explicitly clears the rest day or break override. */
export async function getWorkerSettingsByDate(
  db: Pick<PolicyClient, "select">,
  defaults: WorkerDefaults[],
  dates: string[],
  preloaded?: {
    hours: (typeof workerPolicyHours.$inferSelect)[];
    overtime: (typeof workerOvertimePolicies.$inferSelect)[];
    moves: (typeof workPolicyRestMoves.$inferSelect)[];
  },
) {
  const result = new Map<number, {
    overtime: Map<string, WorkerOvertimePolicy>;
    compensated: Set<string>;
    required: Map<string, number>;
    restDays: Map<string, number | null>;
    breakOverrides: Map<string, number | null>;
  }>();
  if (!defaults.length || !dates.length) return result;
  const days = [...dates].sort();
  const lastDay = days[days.length - 1];
  type Revision = WorkerDefaults & { effectiveFrom: string };
  const byWorker = new Map<number, Revision[]>();
  try {
    const rows = preloaded?.hours ?? await db.select({
      workerId: workerPolicyHours.workerId,
      effectiveFrom: workerPolicyHours.effectiveFrom,
      requiredMinutes: workerPolicyHours.requiredMinutes,
      weeklyRestDay: workerPolicyHours.weeklyRestDay,
      breakMinutes: workerPolicyHours.breakMinutes,
    }).from(workerPolicyHours).where(and(
      inArray(workerPolicyHours.workerId, defaults.map(row => row.workerId)),
      lte(workerPolicyHours.effectiveFrom, lastDay),
    )).orderBy(asc(workerPolicyHours.workerId), asc(workerPolicyHours.effectiveFrom), asc(workerPolicyHours.id));
    for (const row of rows) {
      const history = byWorker.get(row.workerId) ?? [];
      history.push(row);
      byWorker.set(row.workerId, history);
    }
  } catch (error) {
    if (!isPolicySchemaMissing(error)) throw error;
    if (await getPolicyForDate(lastDay)) throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: "سجل ساعات العامل المؤرخ غير مهيأ رغم وجود سياسة نافذة",
    });
  }
  const policies = await overtimeHistory(db,defaults.map(row=>row.workerId),lastDay,preloaded?.overtime);
  const weeklyIds = [...policies].filter(([,rows])=>rows.some(r=>r.mode==="weekly")).map(([id])=>id);
  const compensation = await compensationDates(db,weeklyIds,days[0],lastDay,preloaded?.moves);
  for (const fallback of defaults) {
    const overtime = new Map<string,WorkerOvertimePolicy>();
    const required = new Map<string, number>();
    const restDays = new Map<string, number | null>();
    const breakOverrides = new Map<string, number | null>();
    const history = byWorker.get(fallback.workerId) ?? [];
    let current = fallback;
    let next = 0;
    for (const day of days) {
      while (next < history.length && history[next].effectiveFrom <= day)
        current = history[next++];
      const policy = policyForWeek(policies.get(fallback.workerId),day);
      if (policy) overtime.set(day,policy);
      required.set(day, current.requiredMinutes);
      restDays.set(day, current.weeklyRestDay);
      breakOverrides.set(day, current.breakMinutes);
    }
    result.set(fallback.workerId, { overtime, compensated:compensation.get(fallback.workerId)??new Set<string>(), required, restDays, breakOverrides });
  }
  return result;
}

export async function getEffectiveWorkerMinutesByDate(workerId: number, dates: string[], fallbackMinutes: number, client?: PolicyClient) {
  const result = new Map<string, number>();
  if (!dates.length) return result;
  const db = client ?? await getDb();
  if (!db) { for (const day of dates) result.set(day, fallbackMinutes); return result; }
  try {
    const rows = await db.select().from(workerPolicyHours).where(and(eq(workerPolicyHours.workerId, workerId), lte(workerPolicyHours.effectiveFrom, [...dates].sort().at(-1)!))).orderBy(asc(workerPolicyHours.effectiveFrom), asc(workerPolicyHours.id));
    for (const day of dates) result.set(day, rows.filter((row) => row.effectiveFrom <= day).at(-1)?.requiredMinutes ?? fallbackMinutes);
    return result;
  } catch (error) {
    if (!isPolicySchemaMissing(error)) throw error;
    if (await getPolicyForDate([...dates].sort().at(-1)!)) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "سجل ساعات العامل المؤرخ غير مهيأ رغم وجود سياسة نافذة" });
    for (const day of dates) result.set(day, fallbackMinutes);
    return result;
  }
}

export async function getWorkerHoursForRange(workerId: number, fromDate: string, toDate: string, fallbackMinutes: number, client?: PolicyClient) {
  if (toDate < fromDate || toDate > addCalendarDays(fromDate, 366)) throw new TRPCError({ code: "BAD_REQUEST", message: "اختر مدة لا تزيد على سنة" });
  const dates: string[] = [];
  for (let day = fromDate; day <= toDate; day = addCalendarDays(day, 1)) dates.push(day);
  return getEffectiveWorkerMinutesByDate(workerId, dates, fallbackMinutes, client);
}

/** The worker's usual rest weekday is effective-dated alongside their required hours.
 * Explicit null means no fixed rest weekday; it must not fall back to a newer setting. */
export async function getEffectiveWorkerRestDaysByDate(workerId: number, dates: string[], fallbackRestDay: number | null, client?: PolicyClient) {
  const result = new Map<string, number | null>();
  if (!dates.length) return result;
  const db = client ?? await getDb();
  if (!db) { for (const day of dates) result.set(day, fallbackRestDay); return result; }
  try {
    const rows = await db.select().from(workerPolicyHours).where(and(eq(workerPolicyHours.workerId, workerId), lte(workerPolicyHours.effectiveFrom, [...dates].sort().at(-1)!))).orderBy(asc(workerPolicyHours.effectiveFrom), asc(workerPolicyHours.id));
    for (const day of dates) {
      const row = rows.filter((value) => value.effectiveFrom <= day).at(-1);
      result.set(day, row?.weeklyRestDay === undefined ? fallbackRestDay : row.weeklyRestDay);
    }
    return result;
  } catch (error) {
    if (!isPolicySchemaMissing(error)) throw error;
    if (await getPolicyForDate([...dates].sort().at(-1)!)) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "سجل أيام الراحة المؤرخ غير مهيأ رغم وجود سياسة نافذة" });
    for (const day of dates) result.set(day, fallbackRestDay);
    return result;
  }
}

/** Null is a dated choice to use that day's policy break, never a newer card override. */
export async function getEffectiveWorkerBreakMinutesByDate(workerId:number,dates:string[],fallbackBreak:number|null,client?:PolicyClient){
  const result=new Map<string,number|null>();if(!dates.length)return result;
  const db=client??await getDb();
  if(!db){for(const day of dates)result.set(day,fallbackBreak);return result;}
  try{
    const rows=await db.select().from(workerPolicyHours).where(and(eq(workerPolicyHours.workerId,workerId),lte(workerPolicyHours.effectiveFrom,[...dates].sort().at(-1)!))).orderBy(asc(workerPolicyHours.effectiveFrom),asc(workerPolicyHours.id));
    for(const day of dates){const row=rows.filter(value=>value.effectiveFrom<=day).at(-1);result.set(day,row?.breakMinutes===undefined?fallbackBreak:row.breakMinutes);}
    return result;
  }catch(error){
    if(!isPolicySchemaMissing(error))throw error;
    if(await getPolicyForDate([...dates].sort().at(-1)!))throw new TRPCError({code:"PRECONDITION_FAILED",message:"سجل استراحة العامل المؤرخ غير مهيأ رغم وجود سياسة نافذة"});
    for(const day of dates)result.set(day,fallbackBreak);return result;
  }
}

/** Caller may supply its worker-settings transaction. The baseline is captured before that settings row changes. */
export async function recordWorkerHoursChange(input: { workerId: number; previousMinutes: number; requiredMinutes: number; previousRestDay?: number | null; weeklyRestDay?: number | null; previousHoursIncludeBreak?:boolean;hoursIncludeBreak?:boolean;previousBreakMinutes?:number|null;breakMinutes?:number|null;effectiveFrom: string; createdBy: number; reason: string }, client?: PolicyClient) {
  if (input.effectiveFrom <= operationalDate()) throw new TRPCError({ code: "BAD_REQUEST", message: "تعديل الساعات الأساسية يسري من يوم وظيفي قادم فقط" });
  if (!Number.isInteger(input.requiredMinutes) || input.requiredMinutes < 30 || input.requiredMinutes > 1440 || !Number.isInteger(input.previousMinutes) || input.previousMinutes < 1) throw new TRPCError({ code: "BAD_REQUEST", message: "ساعات العمل اليومية غير صالحة" });
  if (input.reason.trim().length < 3) throw new TRPCError({ code: "BAD_REQUEST", message: "اكتب سبب تعديل الساعات" });
  for (const restDay of [input.previousRestDay, input.weeklyRestDay]) if (restDay !== undefined && restDay !== null && (!Number.isInteger(restDay) || restDay < 0 || restDay > 6)) throw new TRPCError({ code: "BAD_REQUEST", message: "يوم الراحة الأسبوعية غير صالح" });
  for(const minutes of [input.previousBreakMinutes,input.breakMinutes])if(minutes!==undefined&&minutes!==null&&(!Number.isInteger(minutes)||minutes<0||minutes>120))throw new TRPCError({code:"BAD_REQUEST",message:"دقائق الاستراحة يجب أن تكون بين 0 و120"});
  const save = async (tx: PolicyClient) => {
    // Lock the existing worker, so first-change baseline capture is safe across instances.
    const [worker] = await tx.select({ id: workers.id }).from(workers).where(eq(workers.id, input.workerId)).for("update");
    if (!worker) throw new TRPCError({ code: "NOT_FOUND", message: "العامل غير موجود" });
    const [history] = await tx.select().from(workerPolicyHours).where(eq(workerPolicyHours.workerId, input.workerId)).orderBy(desc(workerPolicyHours.effectiveFrom), desc(workerPolicyHours.id)).limit(1);
    if (!history) await tx.insert(workerPolicyHours).values({ workerId: input.workerId, effectiveFrom: "1000-01-01", requiredMinutes: input.previousMinutes, weeklyRestDay: input.previousRestDay ?? null,hoursIncludeBreak:input.previousHoursIncludeBreak??false,breakMinutes:input.previousHoursIncludeBreak?(input.previousBreakMinutes??30):null, createdBy: input.createdBy, reason: "حفظ ساعات العامل ويوم راحته السابقين قبل أول تعديل مؤرخ" });
    const nextRestDay = input.weeklyRestDay !== undefined ? input.weeklyRestDay : input.previousRestDay !== undefined ? input.previousRestDay : history?.weeklyRestDay ?? null;
    const includeBreak=input.hoursIncludeBreak??input.previousHoursIncludeBreak??history?.hoursIncludeBreak??false;
    const nextBreak=input.breakMinutes!==undefined?input.breakMinutes:input.previousBreakMinutes!==undefined?input.previousBreakMinutes:history?.breakMinutes??null;
    const [revision] = await tx.insert(workerPolicyHours).values({ workerId: input.workerId, effectiveFrom: input.effectiveFrom, requiredMinutes: input.requiredMinutes, weeklyRestDay: nextRestDay,hoursIncludeBreak:includeBreak,breakMinutes:includeBreak?(nextBreak??30):null, createdBy: input.createdBy, reason: input.reason.trim() }).$returningId();
    await queuePolicyAction({ workerId: input.workerId, workDate: input.effectiveFrom, action: "refresh_worker_balances", eventKey: policyContentHash({ action: "refresh_worker_balances", hoursRevisionId: revision.id, workerId: input.workerId }), payload: { workerId: input.workerId, fromDate: input.effectiveFrom, hoursRevisionId: revision.id } }, tx);
  };
  if (client) return save(client);
  const db = await requirePolicyDb();
  return db.transaction(save);
}

export type EvaluationIssue = { code: string; kind: PolicyReviewKind; minutes: number; note: string; periodId?: number };
export function reviewEvidenceHash(issues: EvaluationIssue[], policyVersionId: number, evidence: unknown) {
  // Closure attribution must not reopen a settled late arrival or break.
  function originalPeriod(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(originalPeriod);
    if (!value || typeof value !== "object" || !("closureMinutes" in value)) return value;
    const { closureMinutes: _minutes, beforeClosure, ...raw } = value as Record<string,unknown>;
    return beforeClosure && typeof beforeClosure === "object" ? {...raw,...beforeClosure} : value;
  }
  if (!issues.some(i=>i.kind==="early")) evidence=originalPeriod(evidence);
  // Preserve existing decisions when only the new break display fields changed.
  function stablePeriod(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(stablePeriod);
    if (!value || typeof value !== "object") return value;
    const clean = {...value} as Record<string, unknown>;
    for (const key of ["observedBreakMinutes","paidBreakMinutes","breakWorkCandidateMinutes","breakWorkEvidenceIds"]) delete clean[key];
    return clean;
  }
  return policyContentHash({
    issues:[...issues].sort((a,b)=>a.code.localeCompare(b.code)),policyVersionId,
    evidence: issues.some(i => i.kind === "break_second" || i.kind === "break_unplanned")
      ? evidence : stablePeriod(evidence),
  });
}
export type EvaluationRecordInput = {
  workerId: number; workDate: string; policyVersionId: number;
  expectedPeriods?: import("./policy-engine").PolicySimulationInput["periods"];
  input: Record<string, unknown>;
  result: { issues?: EvaluationIssue[]; cancelEveningPeriodIds?: number[]; [key: string]: unknown };
};

/** Persists immutable evidence/results. Actions are queued; this method never performs them. */
export async function recordEvaluation(input: EvaluationRecordInput, client?: PolicyClient) {
  const save = async (tx: PolicyClient) => {
    const [worker] = await tx.select({ id: workers.id }).from(workers).where(and(eq(workers.id, input.workerId),visibleDuring(input.workDate))).for("update");
    if (!worker) return { stale:true, changed:false, evaluationId:null, contentHash:"", reviewCount:0 };
    const stableInput = { ...input.input }; delete stableInput.now;
    const contentHash = policyContentHash({ input: stableInput, result: input.result });
    // Deduplicate consecutive observations only. A -> B -> A is a new immutable
    // observation; reusing the first A would leave B as the latest decision.
    const [latestEvaluation] = await tx.select().from(workPolicyEvaluations).where(and(eq(workPolicyEvaluations.workerId, input.workerId), eq(workPolicyEvaluations.workDate, input.workDate))).orderBy(desc(workPolicyEvaluations.createdAt)).limit(1);
    const existingEvaluation = latestEvaluation?.contentHash === contentHash && latestEvaluation.policyVersionId === input.policyVersionId ? latestEvaluation : undefined;
    // Punch matching precedes the worker lock. Do not commit an old result
    // if a supervisor changed or cancelled the underlying shifts meanwhile.
    if (!existingEvaluation && input.expectedPeriods) {
      const actual = await tx.select({
        id:shiftAssignments.id, status:shiftAssignments.status, supervisorId:shiftAssignments.supervisorId,
        startTime:shiftAssignments.startTime, endTime:shiftAssignments.endTime, breakMinutes:shiftAssignments.breakMinutes,
      }).from(shiftAssignments).where(and(
        eq(shiftAssignments.workerId,input.workerId),
        eq(shiftAssignments.workDate,new Date(input.workDate+"T00:00:00Z")),
        inArray(shiftAssignments.status,["planned","confirmed","completed"]),
      )).for("update");
      const expected = new Map(input.expectedPeriods.map(p=>[p.id,p]));
      if (actual.length !== expected.size || actual.some(row=>{
        const p=expected.get(row.id);
        return !p || row.status==="planned" || row.supervisorId!==p.supervisorId ||
          row.startTime.slice(0,5)!==p.startTime || row.endTime.slice(0,5)!==p.endTime ||
          (row.breakMinutes??0)!==(p.breakMinutes??0);
      })) return { stale:true, changed:false, evaluationId:null, contentHash, reviewCount:0 };
    }
    const evaluationId = existingEvaluation?.id ?? randomUUID();
    if (!existingEvaluation) await tx.insert(workPolicyEvaluations).values({ id: evaluationId, workerId: input.workerId, workDate: input.workDate, policyVersionId: input.policyVersionId, contentHash, inputSnapshot: { ...input.input }, resultSnapshot: input.result });
    const current = await tx.select().from(workPolicyReviews).where(and(eq(workPolicyReviews.workerId, input.workerId), eq(workPolicyReviews.workDate, input.workDate))).for("update");
    const seen = new Set<string>();
    // One review per kind/period, even if the engine emits several diagnostic codes.
    const grouped = new Map<string, EvaluationIssue[]>();
    for (const issue of input.result.issues ?? []) {
      if (!POLICY_REVIEW_KINDS.includes(issue.kind)) continue;
      const caseKey = policyContentHash({ workerId: input.workerId, workDate: input.workDate, kind: issue.kind, periodId: issue.periodId ?? null });
      grouped.set(caseKey, [...(grouped.get(caseKey) ?? []), issue]);
    }
    for (const [caseKey, issues] of grouped) {
      seen.add(caseKey);
      const issue = issues[0], note = Array.from(new Set(issues.map((item) => item.note))).join("؛ "), minutes = Math.max(...issues.map((item) => item.minutes));
      const periodEvidence = Array.isArray(input.result.periods) ? (issue.periodId === undefined ? input.result.periods : input.result.periods.find((period: { id?: number; periodId?: number }) => (period.periodId ?? period.id) === issue.periodId)) : undefined;
      const issueHash = reviewEvidenceHash(issues, input.policyVersionId, periodEvidence);
      const previous = current.find((row) => row.caseKey === caseKey);
      const nextStatus = ["missing_punch", "break_issue", "break_second"].includes(issue.kind) ? "awaiting_hr" : "awaiting_explanation";
      if (previous?.issueHash === issueHash && previous.status !== "withdrawn") continue;
      const id = previous?.id ?? randomUUID();
      const next = { workerId: input.workerId, workDate: input.workDate, periodId: issue.periodId ?? null, kind: issue.kind, minutes, note, status: nextStatus, evaluationId, issueHash, explanation: null, attendanceClaim: null, departureAuthorization: null, explainedBy: null, explainedAt: null, resolution: null, resolutionNote: null, resolvedBy: null, resolvedAt: null, updatedAt: new Date() };
      if (previous) await tx.update(workPolicyReviews).set(next).where(eq(workPolicyReviews.id, id));
      else await tx.insert(workPolicyReviews).values({ id, caseKey, ...next });
      await tx.insert(workPolicyReviewEvents).values({ id: randomUUID(), reviewId: id, action: previous ? "evidence_changed" : "created", beforeSnapshot: previous ? { ...previous } : null, afterSnapshot: next, reason: note });
    }
    for (const previous of current) {
      // An outage is not evidence that a known break discrepancy was corrected.
      if (previous.kind.startsWith("break_") &&
          (input.input.biometricComplete === false || input.input.biometricAvailable === false) &&
          Array.isArray(input.input.periods) &&
          input.input.periods.some(p => p?.id === previous.periodId)) continue;
      if (seen.has(previous.caseKey) || !["awaiting_explanation", "awaiting_hr", "awaiting_settlement"].includes(previous.status)) continue;
      await tx.update(workPolicyReviews).set({ status: "withdrawn", updatedAt: new Date() }).where(eq(workPolicyReviews.id, previous.id));
      await tx.insert(workPolicyReviewEvents).values({ id: randomUUID(), reviewId: previous.id, action: "withdrawn", beforeSnapshot: { ...previous }, afterSnapshot: { status: "withdrawn", evaluationId }, reason: "زالت الحالة بعد وصول دليل جديد أو تصحيح معتمد" });
    }
    for (const periodId of input.result.cancelEveningPeriodIds ?? []) await queuePolicyAction({ workerId: input.workerId, workDate: input.workDate, action: "cancel_evening_period", eventKey: policyContentHash({ action: "cancel_evening_period", workerId: input.workerId, workDate: input.workDate, periodId, policyVersionId: input.policyVersionId, evaluationId }), payload: { periodId, evaluationId, policyVersionId: input.policyVersionId } }, tx);
    return { evaluationId, contentHash, reviewCount: grouped.size, changed: !existingEvaluation, stale:false };
  };
  if (client) return save(client);
  const db = await requirePolicyDb();
  return db.transaction(save);
}

export type PolicyActionInput = { workerId: number; workDate: string; action: string; eventKey: string; payload: Record<string, unknown> };
const actionKey = (key: string) => /^[a-f0-9]{64}$/.test(key) ? key : policyContentHash(key);

/** For callers that don't need individual IDs, let the unique key deduplicate in one write. */
export async function queuePolicyActions(inputs: PolicyActionInput[], db: PolicyClient) {
  if (!inputs.length) return;
  await db.insert(workPolicyOutbox)
    .values(inputs.map(input => ({ ...input, id: randomUUID(), eventKey: actionKey(input.eventKey) })))
    .onDuplicateKeyUpdate({ set: { eventKey: sql`${workPolicyOutbox.eventKey}` } });
}

export async function queuePolicyAction(input: PolicyActionInput, client?: PolicyClient) {
  const db = client ?? await requirePolicyDb();
  const key = actionKey(input.eventKey);
  const [existing] = await db.select({ id: workPolicyOutbox.id }).from(workPolicyOutbox).where(eq(workPolicyOutbox.eventKey, key)).limit(1);
  if (existing) return existing.id;
  const id = randomUUID();
  await db.insert(workPolicyOutbox).values({ id, ...input, eventKey: key }).onDuplicateKeyUpdate({ set: { eventKey: sql`${workPolicyOutbox.eventKey}` } });
  return id;
}

export async function workerPolicyHoursState(workerId:number,fallbackMinutes:number,fallbackRestDay:number|null,fallbackDuty:{hoursIncludeBreak?:boolean;breakMinutes?:number|null}={}){
  const db=await getDb();if(!db)return null;
  try{
    const rows=await db.select().from(workerPolicyHours).where(eq(workerPolicyHours.workerId,workerId)).orderBy(asc(workerPolicyHours.effectiveFrom),asc(workerPolicyHours.id));
    if(!rows.length)return null;
    const today=operationalDate(),current=rows.filter(row=>row.effectiveFrom<=today).at(-1);
    const currentDuty=reconstructWorkerDuty({requiredMinutes:current?.requiredMinutes??fallbackMinutes,hoursIncludeBreak:current?.hoursIncludeBreak??fallbackDuty.hoursIncludeBreak,breakMinutes:current?.breakMinutes===undefined?fallbackDuty.breakMinutes:current.breakMinutes});
    return {currentMinutes:currentDuty.requiredMinutes,currentRestDay:current?current.weeklyRestDay:fallbackRestDay,currentHoursIncludeBreak:currentDuty.hoursIncludeBreak,currentBreakMinutes:currentDuty.breakMinutes,currentEnteredMinutes:currentDuty.enteredMinutes,currentEnteredHours:currentDuty.enteredHours,scheduled:rows.filter(row=>row.effectiveFrom>today).map(row=>({id:row.id,effectiveFrom:row.effectiveFrom,...reconstructWorkerDuty({requiredMinutes:row.requiredMinutes,hoursIncludeBreak:row.hoursIncludeBreak,breakMinutes:row.breakMinutes}),weeklyRestDay:row.weeklyRestDay,reason:row.reason}))};
  }catch(error){if(isPolicySchemaMissing(error))return null;throw error;}
}
