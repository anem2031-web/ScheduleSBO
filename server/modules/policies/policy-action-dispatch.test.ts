import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getTableName } from "drizzle-orm";
import { DEFAULT_POLICY_RULES } from "../../../shared/work-policy";
import { dispatchPolicyActions, saveCompleteEvaluation } from "./policy-actions";
import type { PolicyDayEvaluation } from "./policy-evaluation";

const mocks = vi.hoisted(() => ({ db: null as any, policy: vi.fn(), queue: vi.fn(), notification: vi.fn(), recalc: vi.fn(), evaluate: vi.fn(), record: vi.fn() }));
vi.mock("../../shared/db", () => ({ getDb: async () => mocks.db }));
vi.mock("./policy-storage", () => ({ getPolicyForDate: (...args: any[]) => mocks.policy(...args), queuePolicyAction: (...args: any[]) => mocks.queue(...args), recordEvaluation: (...args: any[]) => mocks.record(...args) }));
vi.mock("../notifications/notifications.repository", () => ({ createTransactionalNotification: (...args: any[]) => mocks.notification(...args) }));
vi.mock("../schedules/assignments.service", () => ({ recalcTimeBalance: (...args: any[]) => mocks.recalc(...args) }));
vi.mock("./policy-evaluation", () => ({ evaluateWorkersForRange: (...args: any[]) => mocks.evaluate(...args) }));

const day = "2026-12-03";
const action = { id: "b70948e9-4129-4af1-8d6d-59f33e213817", workerId: 12, workDate: day, action: "cancel_evening_period", payload: { periodId: 2 }, status: "pending", attempts: 0, createdAt: new Date(`${day}T10:00:00Z`) };
const assignment = { id: 2, workerId: 12, workDate: new Date(`${day}T00:00:00Z`), startTime: "18:00", endTime: "23:30", supervisorId: 6, status: "planned" };
const evaluation = { id: "evaluation-old", policyVersionId: 7, inputSnapshot: { periods: [{ id: 2, startTime: "18:00", endTime: "23:30", supervisorId: 6 }] }, resultSnapshot: { cancelEveningPeriodIds: [2], missingAttendance: false, requiredMinutes: 540, periods: [{ role: "morning", regularMinutes: 540 }] } };

function fakeDatabase(latest: unknown[], overtime: unknown[]) {
  const results: unknown[][] = [[{ ...action }], [{ ...action }], [{ ...action, status: "processing" }], [{ ...assignment }], overtime, latest];
  const writes: { table: string; values: any; transactional: boolean }[] = [];
  const reads: { table?: string; lock?: string; transactional: boolean }[] = [];
  function client(transactional: boolean): any {
    return {
      select: () => {
        const rows = results.shift();
        if (!rows) throw new Error("Unexpected additional database read");
        const read: typeof reads[number] = { transactional }; reads.push(read);
        const query: any = { then: (resolve: any, reject: any) => Promise.resolve(rows).then(resolve, reject) };
        query.from = (table: any) => { read.table = getTableName(table); return query; };
        query.for = (lock: string) => { read.lock = lock; return query; };
        for (const method of ["where", "orderBy", "limit"]) query[method] = () => query;
        return query;
      },
      update: (table: any) => ({ set: (values: any) => ({ where: async () => { writes.push({ table: getTableName(table), values, transactional }); } }) }),
      insert: () => { throw new Error("A blocked cancellation must not create audit rows or notifications"); },
    };
  }
  const db = { ...client(false), transaction: vi.fn(async (work: (tx: any) => any) => work(client(true))) };
  mocks.db = db;
  return { db, writes, reads, remainingReads: results };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("External requests are forbidden in dispatch guard tests"); }));
  mocks.policy.mockResolvedValue({ id: 7, name: "السياسة", effectiveFrom: day, rules: DEFAULT_POLICY_RULES });
});
afterEach(() => vi.unstubAllGlobals());

it("postpones official effects until every shift on the day is approved",async ()=>{
  const scan = {sourceState:"ready",policy:{id:7},input:{periods:[
    {id:1,approvedSchedule:true},{id:2,approvedSchedule:false},
  ]},result:{periods:[]}} as unknown as PolicyDayEvaluation;
  expect(await saveCompleteEvaluation(mocks.db,12,day,scan)).toBe(true);
  expect(mocks.record).not.toHaveBeenCalled();
  scan.input.periods[1].approvedSchedule=true;
  mocks.record.mockResolvedValueOnce({changed:true,stale:false});
  expect(await saveCompleteEvaluation(mocks.db,12,day,scan)).toBe(true);
  expect(mocks.record).toHaveBeenCalledTimes(1);
  mocks.record.mockResolvedValueOnce({changed:false,stale:true});
  expect(await saveCompleteEvaluation(mocks.db,12,day,scan)).toBe(false);
});

function expectBlocked(result: ReturnType<typeof fakeDatabase>) {
  expect(result.remainingReads).toEqual([]);
  expect(result.writes.every(write => write.table === "work_policy_outbox")).toBe(true);
  expect(result.writes.at(-1)).toMatchObject({ transactional: true, values: { status: "completed", lastError: expect.stringContaining("STALE") } });
  expect(mocks.queue).not.toHaveBeenCalled();
  expect(mocks.notification).not.toHaveBeenCalled();
  expect(mocks.recalc).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
}

describe("Policy action dispatch rechecks cancellation evidence inside its transaction", () => {
  it("does not execute a prior cancellation after a shift returns to draft", async () => {
    const result=fakeDatabase([evaluation],[]);
    expect(await dispatchPolicyActions()).toEqual({processed:1});
    expectBlocked(result);
  });
  it("keeps the assignment when a queued decision is obsolete or current attendance evidence is missing", async () => {
    for (const latest of [[], [{ ...evaluation, policyVersionId: 6 }], [{ ...evaluation, resultSnapshot: { ...evaluation.resultSnapshot, missingAttendance: true } }], [{ ...evaluation, resultSnapshot: { ...evaluation.resultSnapshot, cancelEveningPeriodIds: [] } }]]) {
      const result = fakeDatabase(latest, []);
      expect(await dispatchPolicyActions()).toEqual({ processed: 1 });
      expectBlocked(result);
    }
  });

  it("keeps the assignment if approved or paid overtime appeared after the cancellation was queued", async () => {
    for (const status of ["approved", "paid"]) {
      const result = fakeDatabase([{ ...evaluation }], [{ id: 80, workerId: 12, assignmentId: 2, status }]);
      expect(await dispatchPolicyActions()).toEqual({ processed: 1 });
      expect(result.reads.find(read => read.table === "overtimes")).toMatchObject({ transactional: true, lock: "update" });
      expectBlocked(result);
    }
  });
});
