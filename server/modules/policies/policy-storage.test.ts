import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { getTableName } from "drizzle-orm";
import { DEFAULT_POLICY_RULES } from "../../../shared/work-policy";
import { getWorkerSettingsByDate } from "./policy-storage";
import { getEffectiveWorkerBreakMinutesByDate,getEffectiveWorkerMinutes, getEffectiveWorkerMinutesByDate, getEffectiveWorkerRestDaysByDate, getPolicyForDate, policyContentHash, recordEvaluation, recordWorkerHoursChange,workerPolicyHoursState } from "./policy-storage";
import { explainPolicyReview, loadPolicyState, resolvePolicyReview } from "./policies.service";

const mocks = vi.hoisted(() => ({ db: null as any, scope: vi.fn(), scopedIds: vi.fn() }));
vi.mock("../../shared/db", () => ({ getDb: async () => mocks.db }));
vi.mock("../../shared/worker-scope", () => ({ assertWorkerInScope: (...args: any[]) => mocks.scope(...args), getScopedWorkerIdsInRange: (...args: any[]) => mocks.scopedIds(...args) }));

const admin = { id: 1, role: "admin" as const };
const supervisor = { id: 5, role: "supervisor" as const };
const day = "2026-12-03";

function fakeDb(results: any[][] = []) {
  const writes: { table: string; operation: string; values: any }[] = [];
  const db: any = {
    writes,
    select: vi.fn(() => {
      const result = results.shift() ?? [];
      const chain: any = { then: (resolve: any, reject: any) => Promise.resolve(result).then(resolve, reject) };
      for (const method of ["from", "where", "orderBy", "limit", "for", "innerJoin"]) chain[method] = () => chain;
      return chain;
    }),
    insert: (table: any) => ({ values: (values: any) => {
      writes.push({ table: getTableName(table), operation: "insert", values });
      const result: any = { then: (resolve: any) => Promise.resolve(undefined).then(resolve), $returningId: async () => [{ id: 77 }] };
      result.onDuplicateKeyUpdate = () => result;
      return result;
    } }),
    update: (table: any) => ({ set: (values: any) => ({ where: async () => { writes.push({ table: getTableName(table), operation: "update", values }); } }) }),
    transaction: vi.fn(async (work: (tx: any) => any) => work(db)),
  };
  return db;
}

const review = (extra: Record<string, unknown> = {}) => ({
  id: "0f8bb87b-f212-4f4e-87e0-8d3bc33221ae", caseKey: "a".repeat(64), workerId: 12, workDate: day, periodId: null,
  kind: "possible_absence", minutes: 0, note: "غياب محتمل", status: "awaiting_hr", evaluationId: "eval-1", issueHash: "b".repeat(64),
  explanation: "العامل حضر ولم يبصم", attendanceClaim: "present", explainedBy: 5, explainedAt: new Date(), resolution: null, resolutionNote: null, resolvedBy: null, resolvedAt: null, createdAt: new Date(), updatedAt: new Date(), ...extra,
});

beforeEach(() => { mocks.db = null; mocks.scope.mockResolvedValue(undefined); mocks.scopedIds.mockResolvedValue(undefined); vi.useFakeTimers(); vi.setSystemTime(new Date("2026-12-03T12:00:00Z")); });
afterEach(() => { vi.useRealTimers(); vi.clearAllMocks(); });

describe("Effective policy and required-hour storage", () => {
  it("canonicalizes key order and absent optional fields for stable evidence hashes", () => {
    expect(policyContentHash({ b: 2, a: { d: 4, c: 3 }, absent: undefined })).toBe(policyContentHash({ a: { c: 3, d: 4 }, b: 2 }));
    expect(policyContentHash({ minutes: 5 })).not.toBe(policyContentHash({ minutes: 5 + 1 / 60 }));
  });
  it("does not activate or synthesize policies when the database is not configured", async () => {
    expect(await getPolicyForDate(day)).toBeNull();
    expect(await getEffectiveWorkerMinutes(12, day, 540)).toBe(540);
    expect((await loadPolicyState(admin)).ready).toBe(false);
  });
  it("does not hide connection failures as a legacy fallback", async () => {
    mocks.db = { select: () => { throw Object.assign(new Error("down"), { code: "ECONNRESET" }); } };
    await expect(getPolicyForDate(day)).rejects.toMatchObject({ code: "ECONNRESET" });
    await expect(getEffectiveWorkerMinutes(12, day, 540)).rejects.toMatchObject({ code: "ECONNRESET" });
  });
  it("refuses to reinterpret an active day with current hours if the history table is missing", async () => {
    let reads = 0;
    const db = fakeDb([[{ id: 1, effectiveFrom: "2026-12-01", name: "سياسة", engineVersion: "wardia-policy-v1", rules: DEFAULT_POLICY_RULES }]]);
    const original = db.select;
    db.select = () => { if (reads++ === 0) throw Object.assign(new Error("missing"), { code: "ER_NO_SUCH_TABLE" }); return original(); };
    mocks.db = db;
    await expect(getEffectiveWorkerMinutes(12, day, 540)).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
  });
  it("uses one batched query per settings table across workers, respects same-day revisions, explicit nulls and zero breaks", async () => {
    const db = fakeDb([[
      { workerId: 12, effectiveFrom: "2026-12-04", requiredMinutes: 480, weeklyRestDay: 2, breakMinutes: 15 },
      { workerId: 12, effectiveFrom: "2026-12-04", requiredMinutes: 510, weeklyRestDay: null, breakMinutes: 0 },
      { workerId: 13, effectiveFrom: "2026-12-01", requiredMinutes: 420, weeklyRestDay: 0, breakMinutes: null },
    ], [
      {workerId:12, effectiveFrom:"2026-11-29", mode:"weekly",weeklyMinutes:3420},
      {workerId:12, effectiveFrom:"2026-11-29", mode:"daily",weeklyMinutes:3420},
      {workerId:13, effectiveFrom:"2026-11-29", mode:"daily",weeklyMinutes:3780},
    ]]);
    const defaults = [12, 13, 14].map(workerId => ({
      workerId, requiredMinutes: 540, weeklyRestDay: 5, breakMinutes: 30,
    }));
    const rows = await getWorkerSettingsByDate(db, defaults, ["2026-12-04", "2026-12-03"]);
    expect(db.select).toHaveBeenCalledTimes(2);
    expect(rows.get(12)!.overtime.get("2026-12-04")).toEqual({mode:"daily",weeklyMinutes:3420});
    expect(rows.get(14)!.overtime.size).toBe(0);
    expect([...rows.get(12)!.required.values()]).toEqual([540, 510]);
    expect([...rows.get(12)!.restDays.values()]).toEqual([5, null]);
    expect([...rows.get(12)!.breakOverrides.values()]).toEqual([30, 0]);
    expect([...rows.get(13)!.breakOverrides.values()]).toEqual([null, null]);
    expect([...rows.get(13)!.restDays.values()]).toEqual([0, 0]);
    expect([...rows.get(14)!.required.values()]).toEqual([540, 540]);
  });
  it("resolves each day from its historical hours, including a later revision for the same future date", async () => {
    mocks.db = fakeDb([[{ id: 1, effectiveFrom: "1000-01-01", requiredMinutes: 540 }, { id: 2, effectiveFrom: "2026-12-04", requiredMinutes: 480 }, { id: 3, effectiveFrom: "2026-12-04", requiredMinutes: 510 }]]);
    const result = await getEffectiveWorkerMinutesByDate(12, ["2026-12-03", "2026-12-04", "2026-12-05"], 600);
    expect([...result.entries()]).toEqual([["2026-12-03", 540], ["2026-12-04", 510], ["2026-12-05", 510]]);
  });
  it("preserves the previous rest weekday and respects an explicit no-fixed-rest revision", async () => {
    mocks.db = fakeDb([[{ id: 1, effectiveFrom: "1000-01-01", weeklyRestDay: 5 }, { id: 2, effectiveFrom: "2026-12-04", weeklyRestDay: 1 }, { id: 3, effectiveFrom: "2026-12-06", weeklyRestDay: null }]]);
    const result = await getEffectiveWorkerRestDaysByDate(12, ["2026-12-03", "2026-12-04", "2026-12-06"], 1);
    expect([...result.entries()]).toEqual([["2026-12-03", 5], ["2026-12-04", 1], ["2026-12-06", null]]);
  });
  it("blocks retroactive basic-hour updates before any write", async () => {
    mocks.db = fakeDb();
    await expect(recordWorkerHoursChange({ workerId: 12, previousMinutes: 540, requiredMinutes: 480, effectiveFrom: day, createdBy: 1, reason: "تعديل الساعات" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(mocks.db.writes).toEqual([]);
  });
  it("preserves a dated null policy-break choice rather than falling back to a future card override",async()=>{
    mocks.db=fakeDb([[{id:1,effectiveFrom:"1000-01-01",breakMinutes:null},{id:2,effectiveFrom:"2026-12-04",breakMinutes:45},{id:3,effectiveFrom:"2026-12-06",breakMinutes:0}]]);
    const result=await getEffectiveWorkerBreakMinutesByDate(12,["2026-12-03","2026-12-04","2026-12-06"],60);
    expect([...result]).toEqual([["2026-12-03",null],["2026-12-04",45],["2026-12-06",0]]);
  });
  it("captures inclusion metadata in the immutable baseline and appends metadata-only revisions",async()=>{
    mocks.db=fakeDb([[{id:12}],[]]);
    await recordWorkerHoursChange({workerId:12,previousMinutes:540,requiredMinutes:540,previousHoursIncludeBreak:false,previousBreakMinutes:null,hoursIncludeBreak:true,breakMinutes:45,effectiveFrom:"2026-12-04",createdBy:1,reason:"الساعات تشمل الاستراحة"});
    const values=mocks.db.writes.filter((write:any)=>write.table==="worker_policy_hours").map((write:any)=>write.values);
    expect(values).toMatchObject([{requiredMinutes:540,hoursIncludeBreak:false,breakMinutes:null},{requiredMinutes:540,hoursIncludeBreak:true,breakMinutes:45}]);
  });
  it("reconstructs current and scheduled entered hours from each row's own metadata",async()=>{
    mocks.db=fakeDb([[{id:1,effectiveFrom:"1000-01-01",requiredMinutes:540,weeklyRestDay:5,hoursIncludeBreak:false,breakMinutes:null},{id:2,effectiveFrom:"2026-12-04",requiredMinutes:540,weeklyRestDay:5,hoursIncludeBreak:true,breakMinutes:45,reason:"تعديل قادم"}]]);
    const state=await workerPolicyHoursState(12,540,5,{hoursIncludeBreak:true,breakMinutes:45});
    expect(state).toMatchObject({currentMinutes:540,currentHoursIncludeBreak:false,currentBreakMinutes:null,currentEnteredMinutes:540,scheduled:[{requiredMinutes:540,hoursIncludeBreak:true,breakMinutes:45,enteredMinutes:585,enteredHours:9.75}]});
  });
  it("captures the previous-hours baseline before appending the first future hours", async () => {
    mocks.db = fakeDb([[{ id: 12 }], []]);
    await recordWorkerHoursChange({ workerId: 12, previousMinutes: 540, requiredMinutes: 480, previousRestDay: 5, weeklyRestDay: 1, effectiveFrom: "2026-12-04", createdBy: 1, reason: "تعديل دوام العامل" });
    const hours = mocks.db.writes.filter((write: any) => write.table === "worker_policy_hours");
    expect(hours.map((write: any) => write.values.requiredMinutes)).toEqual([540, 480]);
    expect(hours.map((write: any) => write.values.effectiveFrom)).toEqual(["1000-01-01", "2026-12-04"]);
    expect(hours.map((write: any) => write.values.weeklyRestDay)).toEqual([5, 1]);
    expect(mocks.db.writes.find((write: any) => write.table === "work_policy_outbox")?.values).toMatchObject({ action: "refresh_worker_balances", payload: { workerId: 12, fromDate: "2026-12-04" } });
  });
  it("appends a revision without altering the baseline when history already exists", async () => {
    mocks.db = fakeDb([[{ id: 12 }], [{ id: 1 }]]);
    await recordWorkerHoursChange({ workerId: 12, previousMinutes: 480, requiredMinutes: 510, effectiveFrom: "2026-12-04", createdBy: 1, reason: "تصحيح الساعات القادمة" });
    expect(mocks.db.writes.filter((write: any) => write.table === "worker_policy_hours")).toHaveLength(1);
    expect(mocks.db.writes[0]).toMatchObject({ operation: "insert", values: { requiredMinutes: 510 } });
  });
});

describe("Evaluation evidence and review lifecycle", () => {
  it("discards a scan completed after a shift was cancelled or replaced", async () => {
    const expectedPeriods = [{id:9,supervisorId:12,startTime:"08:00",endTime:"16:00",approvedSchedule:true}];
    for(const current of [[],[{...expectedPeriods[0],status:"planned"}],
        [{...expectedPeriods[0],status:"confirmed",startTime:"08:30:00"}]]) {
      mocks.db = fakeDb([[{id:12}],[],current]);
      const result=await recordEvaluation({workerId:12,workDate:day,policyVersionId:1,
        expectedPeriods,input:{periods:expectedPeriods},result:{issues:[]}});
      expect(result.stale).toBe(true);
      expect(mocks.db.writes).toEqual([]);
    }
  });
  it("retains the evaluation clock for replay while deduplicating an unchanged result across clock ticks", async () => {
    const evaluate = async (now: number) => {
      mocks.db = fakeDb([[{ id: 12 }], [], []]);
      const result = await recordEvaluation({ workerId: 12, workDate: day, policyVersionId: 1, input: { periods: [], now }, result: { issues: [] } });
      const snapshot = mocks.db.writes.find((write: any) => write.table === "work_policy_evaluations").values.inputSnapshot;
      return { result, snapshot };
    };
    const first = await evaluate(99), second = await evaluate(100);
    expect(first.result.contentHash).toBe(second.result.contentHash);
    expect(first.snapshot.now).toBe(99);
    expect(second.snapshot.now).toBe(100);
  });
  it("can queue a newer cancellation after an older decision became stale, without duplicating identical evidence keys", async () => {
    const observe = async (source: string, previous?: Record<string, unknown>) => {
      mocks.db = fakeDb([[{ id: 12 }], previous ? [previous] : [], []]);
      await recordEvaluation({ workerId: 12, workDate: day, policyVersionId: 1, input: { source }, result: { issues: [], cancelEveningPeriodIds: [2] } });
      return {
        key: mocks.db.writes.find((write: any) => write.table === "work_policy_outbox").values.eventKey,
        evaluation: mocks.db.writes.find((write: any) => write.table === "work_policy_evaluations")?.values ?? previous,
      };
    };
    const first = await observe("old-checkout"), second = await observe("verified-new-checkout", first.evaluation), same = await observe("verified-new-checkout", second.evaluation);
    expect(second.key).not.toBe(first.key);
    expect(same.key).toBe(second.key);
    expect(mocks.db.writes.some((write: any) => write.table === "work_policy_evaluations")).toBe(false);
    // Returning to A after B is a new decision, rather than resurrecting an old
    // snapshot whose timestamp and already-processed outbox action are stale.
    const returned = await observe("old-checkout", second.evaluation);
    expect(returned.evaluation.contentHash).toBe(first.evaluation.contentHash);
    expect(returned.evaluation.id).not.toBe(first.evaluation.id);
    expect(returned.key).not.toBe(first.key);
  });
  it("does not duplicate a snapshot or reopen an already explained case for unchanged evidence", async () => {
    const issue = { code: "late", kind: "late" as const, minutes: 12, note: "تأخير", periodId: 1 };
    const issueHash = policyContentHash({ issues: [issue], policyVersionId: 1 });
    const caseKey = policyContentHash({ workerId: 12, workDate: day, kind: "late", periodId: 1 });
    const current = review({ kind: "late", periodId: 1, caseKey, issueHash, explanation: "ازدحام" });
    const contentHash = policyContentHash({ input: { periods: [] }, result: { issues: [issue] } });
    mocks.db = fakeDb([[{ id: 12 }], [{ id: "same-snapshot", contentHash, policyVersionId: 1 }], [current]]);
    const result = await recordEvaluation({ workerId: 12, workDate: day, policyVersionId: 1, input: { now: 99, periods: [] }, result: { issues: [issue] } });
    expect(result.evaluationId).toBe("same-snapshot");
    expect(mocks.db.writes).toEqual([]);
  });
  it("does not withdraw a break case during a biometric outage, but accepts a verified correction", async () => {
    for (const available of [false,true]) {
      const current=review({kind:"break_excess",periodId:1,status:"awaiting_settlement"});
      mocks.db=fakeDb([[{id:12}],[],[current]]);
      await recordEvaluation({workerId:12,workDate:day,policyVersionId:1,
        input:{periods:[{id:1}],biometricComplete:available,biometricAvailable:available},result:{issues:[]}});
      const changes=mocks.db.writes.filter((w:any)=>w.table==="work_policy_reviews");
      expect(changes).toHaveLength(available?1:0);
      if(available) expect(changes[0].values.status).toBe("withdrawn");
    }
  });
  it("keeps fractional-minute evidence and opens a missing-punch review directly for HR", async () => {
    mocks.db = fakeDb([[{ id: 12 }], [], []]);
    await recordEvaluation({ workerId: 12, workDate: day, policyVersionId: 1, input: { now: 99, periods: [] }, result: { issues: [{ code: "missing", kind: "missing_punch", minutes: 5 + 1 / 60, note: "بصمة ناقصة", periodId: 1 }] } });
    const row = mocks.db.writes.find((write: any) => write.table === "work_policy_reviews");
    expect(row.values.status).toBe("awaiting_hr");
    expect(row.values.minutes).toBeCloseTo(5.0166666);
    expect(mocks.db.writes.find((write: any) => write.table === "work_policy_evaluations").values.inputSnapshot.now).toBe(99);
  });
  it("requires the supervisor's present/absent choice for a whole-day absence explanation", async () => {
    mocks.db = fakeDb([[review({ status: "awaiting_explanation" })]]);
    await expect(explainPolicyReview(supervisor, { id: review().id, reason: "لم يسجل بصمة" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(mocks.db.writes).toEqual([]);
  });
  it("moves a supervisor explanation to HR without manufacturing attendance", async () => {
    const row = review({ status: "awaiting_explanation", explanation: null });
    mocks.db = fakeDb([[row], [row]]);
    await explainPolicyReview(supervisor, { id: row.id, reason: "العامل موجود ولم يبصم", attendanceClaim: "present" });
    expect(mocks.db.writes.some((write: any) => write.table === "attendance")).toBe(false);
    expect(mocks.db.writes.find((write: any) => write.table === "work_policy_reviews").values).toMatchObject({ status: "awaiting_hr", attendanceClaim: "present" });
  });
  it.each([undefined, "نص سابق"])("forwards early closure to HR without saving a reason (%s)", async reason => {
    const row = review({ kind: "early", periodId: 8, status: "awaiting_explanation", explanation: null });
    mocks.db = fakeDb([[row], [{ supervisorId: supervisor.id }], [row]]);
    await explainPolicyReview(supervisor, { id: row.id, reason, departureAuthorization: "early_closure" });
    const next = { status: "awaiting_hr", departureAuthorization: "early_closure", explanation: null };
    expect(mocks.db.writes).toMatchObject([
      { table: "work_policy_reviews", values: next },
      { table: "work_policy_review_events", values: { afterSnapshot: next, reason: null } },
    ]);
  });
  it.each(["authorized", "unauthorized"] as const)("still requires a reason for %s", async departureAuthorization => {
    const row = review({ kind: "early", status: "awaiting_explanation" });
    mocks.db = fakeDb([[row]]);
    await expect(explainPolicyReview(supervisor, { id: row.id, departureAuthorization, reason: "  " }))
      .rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(mocks.db.writes).toEqual([]);
  });
  it("does not exempt a late arrival from explaining by submitting an early closure", async () => {
    const row = review({ kind: "late", status: "awaiting_explanation" });
    mocks.db = fakeDb([[row]]);
    await expect(explainPolicyReview(supervisor, { id: row.id, departureAuthorization: "early_closure" }))
      .rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(mocks.db.writes).toEqual([]);
  });
  it("does not let a shared worker's morning supervisor explain another supervisor's evening-period case", async () => {
    const row = review({ kind: "early", periodId: 8, status: "awaiting_explanation" });
    mocks.db = fakeDb([[row], [{ supervisorId: 9 }]]);
    await expect(explainPolicyReview(supervisor, { id: row.id, reason: "تفسير خروج العامل", departureAuthorization: "authorized" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(mocks.db.transaction).not.toHaveBeenCalled();
  });
  it("does not allow HR to bypass the supervisor explanation stage", async () => {
    const row = review({ status: "awaiting_explanation" });
    mocks.db = fakeDb([[row], [{ id: 12 }], [row]]);
    await expect(resolvePolicyReview(admin, { id: row.id, decision: "unauthorized_absence", reason: "تم التحقق من غيابه" })).rejects.toMatchObject({ code: "CONFLICT" });
    expect(mocks.db.writes).toEqual([]);
  });
  it("does not turn a present explanation into approved hours without a correction", async () => {
    const row = review();
    mocks.db = fakeDb([[row], [{ id: 12 }], [row]]);
    await expect(resolvePolicyReview(admin, { id: row.id, decision: "confirmed", reason: "المشرف قال حاضر" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(mocks.db.writes).toEqual([]);
  });
  it("stores a verified missing attendance correction and its approved before/after audit atomically", async () => {
    const row = review({ periodId: 1 });
    mocks.db = fakeDb([[row], [{ id: 12 }], [row], [{ inputSnapshot: { periods: [{ id: 1, startTime: "08:00", endTime: "17:30" }] } }], []]);
    await resolvePolicyReview(admin, { id: row.id, decision: "corrected", reason: "تم التحقق من تسجيل الكاميرات", checkInTime: "2026-12-03T05:00:00Z", checkOutTime: "2026-12-03T14:30:00Z" });
    const correction = mocks.db.writes.find((write: any) => write.table === "attendance_corrections").values;
    expect(correction).toMatchObject({ attendanceId: 77, approvedBy: 1, correctedBy: 1, originalCheckIn: null, originalCheckOut: null });
    expect(correction.correctedCheckIn.toISOString()).toBe("2026-12-03T05:00:00.000Z");
    expect(mocks.db.writes.find((write: any) => write.table === "work_policy_reviews").values.status).toBe("resolved");
    expect(mocks.db.writes.some((write: any) => write.table === "audit_logs")).toBe(true);
    expect(mocks.db.writes.find((write: any) => write.table === "work_policy_outbox")?.values).toMatchObject({ action: "refresh_worker_balances", payload: { dates: [day], reviewId: row.id, decision: "corrected" } });
  });
  it.each(["unauthorized_absence", "excused"] as const)("queues historical recomputation for %s inside the resolution transaction without contacting a provider", async (decision) => {
    const oldDate = "2026-11-10", row = review({ workDate: oldDate, kind: decision === "excused" ? "early" : "possible_absence" });
    mocks.db = fakeDb([[row], [{ id: 12 }], [row], []]);
    let insideTransaction = false;
    const insert = mocks.db.insert;
    mocks.db.insert = (table: any) => {
      if (getTableName(table) === "work_policy_outbox") expect(insideTransaction).toBe(true);
      return insert(table);
    };
    mocks.db.transaction = vi.fn(async (work: (tx: any) => Promise<unknown>) => { insideTransaction = true; try { return await work(mocks.db); } finally { insideTransaction = false; } });
    const provider = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("Provider calls are not allowed in this test"));
    try {
      await resolvePolicyReview(admin, { id: row.id, decision, reason: "قرار إداري بعد التحقق" });
      const action = mocks.db.writes.find((write: any) => write.table === "work_policy_outbox").values;
      const event = mocks.db.writes.find((write: any) => write.table === "work_policy_review_events").values;
      expect(action).toMatchObject({ workDate: oldDate, action: "refresh_worker_balances", payload: { workerId: 12, dates: [oldDate], reviewId: row.id, decision, resolutionEventId: event.id } });
      expect(provider).not.toHaveBeenCalled();
    } finally { provider.mockRestore(); }
  });
  it("fails the resolution transaction when its required recomputation action cannot be persisted", async () => {
    const row = review({ kind: "early" });
    mocks.db = fakeDb([[row], [{ id: 12 }], [row], []]);
    const insert = mocks.db.insert;
    mocks.db.insert = (table: any) => {
      if (getTableName(table) === "work_policy_outbox") throw new Error("outbox write failed");
      return insert(table);
    };
    await expect(resolvePolicyReview(admin, { id: row.id, decision: "excused", reason: "قرار الشؤون الإدارية" })).rejects.toThrow("outbox write failed");
    expect(mocks.db.transaction).toHaveBeenCalledTimes(1);
  });
  it("refuses to choose an arbitrary record in a split day with ambiguous attendance", async () => {
    const row = review();
    mocks.db = fakeDb([[row], [{ id: 12 }], [row], [{ inputSnapshot: { periods: [] } }], [{ id: 2 }, { id: 3 }]]);
    await expect(resolvePolicyReview(admin, { id: row.id, decision: "corrected", reason: "تصحيح الحضور", checkInTime: "2026-12-03T05:00:00Z", checkOutTime: "2026-12-03T14:00:00Z" })).rejects.toMatchObject({ code: "CONFLICT" });
    expect(mocks.db.writes).toEqual([]);
  });
  it("rejects a scoped HR correction before opening a transaction for an out-of-scope worker", async () => {
    mocks.db = fakeDb([[review()]]);
    mocks.scope.mockRejectedValueOnce(new Error("out of scope"));
    await expect(resolvePolicyReview({ id: 3, role: "hr_admin", permissions: ["attendance:approve"], accessScope: { costCenterIds: [2] } }, { id: review().id, decision: "corrected", reason: "تصحيح" })).rejects.toThrow("out of scope");
    expect(mocks.db.transaction).not.toHaveBeenCalled();
  });
});
