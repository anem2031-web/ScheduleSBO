import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { getTableName } from "drizzle-orm";
import { decideRestMove, requestRestMove, restMoveTiming } from "./policy-rest";

const mocks = vi.hoisted(() => ({ db: null as any, scope: vi.fn() }));
vi.mock("../../shared/db", () => ({ getDb: async () => mocks.db }));
vi.mock("../../shared/worker-scope", () => ({ assertWorkerInScope: (...args: any[]) => mocks.scope(...args), getScopedWorkerIdsInRange: async () => undefined }));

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

const supervisor = { id: 5, role: "supervisor" as const };
const hr = { id: 2, role: "hr_admin" as const };
const person = { id: 12, isActive: true, nameAr: "عامل", employeeId: "1012" };
const settings = { weeklyRestDay: 5, branch: null };
const request = { workerId: 12, originalDate: "2026-12-04", replacementDate: "2026-12-05", reason: "تغطية العمل ونقل الراحة" };

beforeEach(() => { mocks.db = null; mocks.scope.mockResolvedValue(undefined); vi.useFakeTimers(); vi.setSystemTime(new Date("2026-12-03T12:00:00Z")); });
afterEach(() => { vi.useRealTimers(); vi.clearAllMocks(); vi.unstubAllEnvs(); });

describe("Rest-transfer timing and authority", () => {
  it("allows a same-week move immediately and marks a next-week move pending", () => {
    expect(restMoveTiming("2026-12-04", "2026-12-05", "2026-12-03")).toBe("approved");
    expect(restMoveTiming("2026-12-04", "2026-12-08", "2026-12-03")).toBe("pending");
    expect(restMoveTiming("2026-12-04", "2026-12-06", "2026-12-03")).toBe("pending");
  });
  it("rejects past original/rest days, identical dates, later original weeks and more than one-week carryover", () => {
    expect(() => restMoveTiming("2026-12-02", "2026-12-05", "2026-12-03")).toThrow();
    expect(() => restMoveTiming("2026-12-04", "2026-12-02", "2026-12-03")).toThrow();
    expect(() => restMoveTiming("2026-12-04", "2026-12-04", "2026-12-03")).toThrow();
    expect(() => restMoveTiming("2026-12-06", "2026-12-08", "2026-12-03")).toThrow();
    expect(() => restMoveTiming("2026-12-04", "2026-12-13", "2026-12-03")).toThrow();
  });
  it("does not allow a supervisor to approve a next-week move", async () => {
    await expect(decideRestMove(supervisor, { id: "x", approved: true, reason: "اعتماد" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(mocks.db).toBeNull();
  });
  it("respects explicitly revoked schedule permissions on supervisors", async () => {
    await expect(requestRestMove({ ...supervisor, permissions: ["schedule:read"] }, request)).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
  it("checks the worker's scope before starting a transfer transaction", async () => {
    mocks.db = fakeDb(); mocks.scope.mockRejectedValueOnce(new Error("out of scope"));
    await expect(requestRestMove(supervisor, request)).rejects.toThrow("out of scope");
    expect(mocks.db.transaction).not.toHaveBeenCalled();
  });
});

describe("Rest-transfer execution and retained evidence", () => {
  it("executes the explicitly enabled admin import for a past replacement date without bypassing completed-work protection", async () => {
    vi.setSystemTime(new Date("2026-12-10T10:00:00Z"));
    vi.stubEnv("REST_IMPORT_20261206_ENABLED","true");
    const input={...request,originalDate:"2026-12-07",replacementDate:"2026-12-06"};
    mocks.db=fakeDb([[person],[{...settings,weeklyRestDay:1}],[],[],[],[],[{id:1}],[{id:2}],[],[],[],[],[],[]]);
    await expect(requestRestMove({id:1,role:"admin"},input)).resolves.toMatchObject({status:"approved"});
    expect(mocks.db.writes.filter((w:any)=>w.table==="worker_calendar")).toHaveLength(2);
    mocks.db=fakeDb([[person],[{...settings,weeklyRestDay:1}],[],[],[],[{id:1,periodId:1,status:"completed",startTime:"08:00",endTime:"17:00"}]]);
    await expect(requestRestMove({id:1,role:"admin"},input)).rejects.toMatchObject({code:"CONFLICT"});
    expect(mocks.db.writes.some((w:any)=>w.table==="worker_calendar")).toBe(false);
  });
  it("uses the dated rest weekday rather than the next setting already displayed on the worker card", async () => {
    mocks.db = fakeDb([[person], [{ ...settings, weeklyRestDay: 1 }], [{ id: 1, effectiveFrom: "1000-01-01", weeklyRestDay: 5 }, { id: 2, effectiveFrom: "2026-12-07", weeklyRestDay: 1 }], [], [], []]);
    const result = await requestRestMove(supervisor, { ...request, replacementDate: "2026-12-08" });
    expect(result.status).toBe("pending");
    const move = mocks.db.writes.find((write: any) => write.table === "work_policy_rest_moves").values;
    expect(move.originalSnapshot).toMatchObject({ originalRestDay: 5, replacementRestDay: 1 });
  });
  it("does not change any day/assignment while a next-week request waits for HR", async () => {
    mocks.db = fakeDb([[person], [settings], [], [], [], []]);
    const result = await requestRestMove(supervisor, { ...request, replacementDate: "2026-12-08" });
    expect(result.status).toBe("pending");
    expect(mocks.db.writes.map((write: any) => write.table)).toEqual(["work_policy_rest_moves", "audit_logs"]);
  });
  it("rejects a target which is already the worker's usual rest day", async () => {
    mocks.db = fakeDb([[person], [settings], []]);
    await expect(requestRestMove(supervisor, { ...request, replacementDate: "2026-12-11" })).rejects.toMatchObject({ code: "CONFLICT" });
    expect(mocks.db.writes).toEqual([]);
  });
  it("does not overwrite annual leave on either transfer date", async () => {
    mocks.db = fakeDb([[person], [settings], [], [{ entry: { id: 4, date: new Date("2026-12-04T00:00:00Z") }, code: "ANNUAL_LEAVE" }]]);
    await expect(requestRestMove(supervisor, request)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(mocks.db.writes).toEqual([]);
  });
  it("appends two dated calendar decisions and queues scoped notifications without deleting history", async () => {
    mocks.db = fakeDb([[person], [settings], [], [], [], [], [{ id: 1 }], [{ id: 2 }], [], [{ id: 2, role: "hr_admin" }], [], [{ id: 5 }], [], []]);
    const result = await requestRestMove(supervisor, request);
    expect(result.status).toBe("approved");
    const calendar = mocks.db.writes.filter((write: any) => write.table === "worker_calendar");
    expect(calendar).toHaveLength(2);
    expect(calendar.map((write: any) => write.operation)).toEqual(["insert", "insert"]);
    expect(calendar.map((write: any) => write.values.dayTypeId)).toEqual([1, 2]);
    expect(calendar[0].values.date.toISOString()).toBe("2026-12-04T00:00:00.000Z");
    expect(calendar[1].values.date.toISOString()).toBe("2026-12-05T00:00:00.000Z");
    expect(mocks.db.writes.filter((write: any) => write.table === "work_policy_outbox" && write.values.action === "notify_supervisor").map((write: any) => write.values.payload.recipientId).sort()).toEqual([2, 5]);
    expect(mocks.db.writes.find((write: any) => write.table === "work_policy_outbox" && write.values.action === "refresh_worker_balances")?.values.payload.dates).toEqual(["2026-12-04", "2026-12-05"]);
    expect(mocks.db.writes.some((write: any) => write.operation === "delete")).toBe(false);
  });
  it("rejects moving a replacement day after its shift already started", async () => {
    mocks.db = fakeDb([[person], [{ weeklyRestDay: 5 }], [], [], [], [{ id: 1, periodId: 1, status: "planned", startTime: "08:00", endTime: "17:00" }]]);
    // The transaction sees a future original Friday rest; Thursday's shift has begun.
    await expect(requestRestMove(supervisor, { ...request, replacementDate: "2026-12-03" })).rejects.toMatchObject({ code: "CONFLICT" });
    // A real database rolls back the preceding pending-row insert; no calendar/shift update occurs.
    expect(mocks.db.writes.some((write: any) => write.table === "worker_calendar" || write.table === "shift_assignments")).toBe(false);
  });
  it("lets HR reject a stale pending request without changing its now-conflicting calendar", async () => {
    const pending = { id: "r1", ...request, replacementDate: "2026-12-08", status: "pending", requestedBy: 5, requestedAt: new Date(), decidedBy: null, decidedAt: null, decisionNote: null, originalSnapshot: {}, history: [] };
    mocks.db = fakeDb([[pending], [person], [settings], [], [{ entry: { id: 4, date: new Date("2026-12-04T00:00:00Z") }, code: "ANNUAL_LEAVE" }], [pending], [], [] , []]);
    const result = await decideRestMove(hr, { id: pending.id, approved: false, reason: "أصبحت هناك إجازة معتمدة" });
    expect(result.status).toBe("rejected");
    expect(mocks.db.writes.some((write: any) => write.table === "worker_calendar" || write.table === "shift_assignments")).toBe(false);
    expect(mocks.db.writes.find((write: any) => write.table === "work_policy_rest_moves").values.history[0].action).toBe("rejected");
  });
});
