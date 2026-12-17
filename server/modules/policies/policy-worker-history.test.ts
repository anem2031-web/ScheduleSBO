import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getTableName, type SQL } from "drizzle-orm";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import { listWorkerPolicyHistory } from "./policy-worker-history";
import { listPolicyReviews, resolvePolicyReview } from "./policies.service";

const mocks = vi.hoisted(() => ({
  db: null as any,
  ready: vi.fn(),
  scope: vi.fn(),
  scheduleScope: vi.fn(),
  workerScope: vi.fn(),
}));
vi.mock("../../shared/db", () => ({ getDb: async () => mocks.db }));
vi.mock("../../shared/worker-scope", () => ({
  getScopedWorkerIdsInRange: (...args: any[]) => mocks.scope(...args),
  assertWorkerInScope: (...args: any[]) => mocks.workerScope(...args),
}));
vi.mock("../schedules/worker-scope", () => ({
  assertScheduleWorkerRead: (...args: any[]) => mocks.scheduleScope(...args),
}));
vi.mock("./policies.service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./policies.service")>()),
  loadPolicyState: (...args: any[]) => mocks.ready(...args),
}));

const admin = { id: 1, role: "admin" as const };
const supervisor = { id: 5, role: "supervisor" as const };
const input = { workerId: 12, fromDate: "2026-12-01", toDate: "2026-12-10" };
const date = (day: string) => new Date(`${day}T00:00:00Z`);
const hours = (
  id: number,
  effectiveFrom: string,
  requiredMinutes: number,
  weeklyRestDay: number | null = 5,
) => ({
  id,
  workerId: 12,
  effectiveFrom,
  requiredMinutes,
  weeklyRestDay,
  createdBy: 1,
  createdAt: date("2026-11-30"),
  reason: `تغيير ${id}`,
});
const assignment = (id: number, workDate = "2026-12-03") => ({
  id,
  workerId: 12,
  periodId: 9,
  supervisorId: 6,
  workDate: date(workDate),
  startTime: "17:00",
  endTime: "01:00",
  breakMinutes: 30,
  status: "cancelled",
});
const audit = (id: number, extra: Record<string, unknown> = {}) => ({
  id,
  entityType: "weekly_schedule",
  entityId: 9,
  action: "update",
  performedBy: 6,
  createdAt: date("2026-12-02"),
  reason: "ترتيب دوام العامل",
  oldValues: [],
  newValues: {},
  ...extra,
});

function fakeDb(tables: Record<string, any[] | any[][]> = {}) {
  const calls = new Map<string, number>();
  const reads: {
    table?: string;
    params?: unknown[];
    sql?: string;
    limit?: number;
  }[] = [];
  const writes: { table: string; values: any }[] = [];
  const db: any = {
    select: () => {
      let rows: any[] = [];
      const read: (typeof reads)[number] = {};
      reads.push(read);
      const query: any = {
        then: (resolve: any, reject: any) =>
          Promise.resolve(rows).then(resolve, reject),
      };
      query.from = (table: any) => {
        const name = getTableName(table),
          occurrence = calls.get(name) ?? 0;
        calls.set(name, occurrence + 1);
        read.table = name;
        const values = tables[name] ?? [];
        rows =
          values.length && Array.isArray(values[0])
            ? (values[occurrence] ?? [])
            : values;
        return query;
      };
      query.where = (condition: SQL) => {
        const compiled = new MySqlDialect().sqlToQuery(condition);
        read.params = compiled.params;
        read.sql = compiled.sql;
        return query;
      };
      query.limit = (limit: number) => {
        read.limit = limit;
        rows = rows.slice(0, limit);
        return query;
      };
      for (const method of ["orderBy", "for", "innerJoin", "leftJoin"])
        query[method] = () => query;
      return query;
    },
    insert: (table: any) => ({
      values: (values: any) => {
        writes.push({ table: getTableName(table), values });
        const result: any = {
          then: (resolve: any) => Promise.resolve(undefined).then(resolve),
          $returningId: async () => [{ id: 77 }],
        };
        result.onDuplicateKeyUpdate = () => result;
        return result;
      },
    }),
    update: (table: any) => ({
      set: (values: any) => ({
        where: async () => {
          writes.push({ table: getTableName(table), values });
        },
      }),
    }),
    transaction: (work: (tx: any) => any) => work(db),
  };
  mocks.db = db;
  return { db, reads, writes };
}
beforeEach(() => {
  vi.clearAllMocks();
  mocks.db = null;
  mocks.ready.mockResolvedValue({ ready: true });
  mocks.scope.mockResolvedValue(undefined);
  mocks.scheduleScope.mockResolvedValue(undefined);
  mocks.workerScope.mockResolvedValue(undefined);
  vi.stubGlobal(
    "fetch",
    vi.fn(() => {
      throw new Error("External requests are forbidden");
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

describe("Worker policy history reads real records without widening access", () => {
  it("requires worker and schedule read permissions before reading the database", async () => {
    await expect(
      listWorkerPolicyHistory(
        { id: 2, role: "modifier", permissions: ["schedule:read"] },
        input,
      ),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(mocks.ready).not.toHaveBeenCalled();
  });
  it("rejects an out-of-scope worker before reading history", async () => {
    const result = fakeDb();
    mocks.scope.mockResolvedValue([99]);
    await expect(
      listWorkerPolicyHistory(supervisor, input),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(result.reads).toEqual([]);
    expect(mocks.ready).not.toHaveBeenCalled();
  });
  it("returns not-ready without history reads when policy schemas have not been prepared", async () => {
    const result = fakeDb();
    mocks.ready.mockResolvedValue({ ready: false });
    expect(await listWorkerPolicyHistory(admin, input)).toMatchObject({
      ready: false,
      items: [],
      baseline: null,
    });
    expect(result.reads).toEqual([]);
  });
  it("preserves prior effective hours, sequential before/after values, rest changes and actor names", async () => {
    const result = fakeDb({
      worker_policy_hours: [
        [hours(1, "1000-01-01", 540)],
        [hours(3, "2026-12-05", 570, 1), hours(2, "2026-12-03", 570)],
      ],
      users: [{ id: 1, name: "الشؤون الإدارية" }],
    });
    const history = await listWorkerPolicyHistory(admin, input);
    expect(history.baseline).toEqual({
      effectiveFrom: "1000-01-01",
      requiredMinutes: 540,
      weeklyRestDay: 5,
    });
    expect(history.items.find((row) => row.id === "hours:2")).toMatchObject({
      kind: "hours",
      actor: { name: "الشؤون الإدارية" },
      before: { requiredMinutes: 540, weeklyRestDay: 5 },
      after: { requiredMinutes: 570, weeklyRestDay: 5 },
    });
    expect(history.items.find((row) => row.id === "hours:3")).toMatchObject({
      kind: "rest_day",
      before: { requiredMinutes: 570, weeklyRestDay: 5 },
      after: { requiredMinutes: 570, weeklyRestDay: 1 },
    });
    expect(result.writes).toEqual([]);
    expect(fetch).not.toHaveBeenCalled();
  });
  it("clips weekly bulk snapshots to this worker and date, including removal of every period", async () => {
    const old = [
      {
        workerId: 12,
        workDate: "2026-12-03",
        startTime: "17:00",
        endTime: "01:00",
        breakMinutes: 30,
      },
      {
        workerId: 99,
        workDate: "2026-12-03",
        startTime: "SECRET",
        endTime: "SECRET",
      },
    ];
    const next = {
      supervisorId: 6,
      changes: [
        { workerId: 12, workDate: "2026-12-03", intervals: [] },
        {
          workerId: 99,
          workDate: "2026-12-03",
          intervals: [{ startTime: "SECRET" }],
        },
        {
          workerId: 12,
          workDate: "2026-11-30",
          intervals: [{ startTime: "06:00" }],
        },
      ],
    };
    fakeDb({
      worker_policy_hours: [[], []],
      shift_assignments: [assignment(2)],
      audit_logs: [audit(80, { oldValues: old, newValues: next })],
      users: [{ id: 6, name: "المشرف الصباحي" }],
    });
    const history = await listWorkerPolicyHistory(admin, input);
    expect(history.items).toHaveLength(1);
    expect(history.items[0]).toMatchObject({
      kind: "schedule",
      actor: { name: "المشرف الصباحي" },
      before: {
        periods: [{ startTime: "17:00", endTime: "01:00", breakMinutes: 30 }],
      },
      after: { periods: [] },
    });
    expect(JSON.stringify(history)).not.toContain("SECRET");
  });
  it("shows the exact entered duration from saved metadata without inventing it for legacy entries",async()=>{
    fakeDb({worker_policy_hours:[[{...hours(1,"1000-01-01",570),hoursIncludeBreak:false,breakMinutes:null}],[{...hours(2,"2026-12-03",570),hoursIncludeBreak:true,breakMinutes:30}]],users:[{id:1,name:"الإدارة"}]});
    const history=await listWorkerPolicyHistory(admin,input);
    expect(history.items[0]).toMatchObject({before:{requiredMinutes:570,hoursIncludeBreak:false,breakMinutes:null,enteredMinutes:570},after:{requiredMinutes:570,hoursIncludeBreak:true,breakMinutes:30,enteredMinutes:600,enteredHours:10}});
    expect(history.baseline).toMatchObject({hoursIncludeBreak:false,breakMinutes:null,enteredMinutes:570});
  });
  it("uses dated supervisor links for each event without hiding changes made by the other supervisor", async () => {
    const changes = [
      {
        workerId: 12,
        workDate: "2026-12-02",
        intervals: [{ startTime: "08:00", endTime: "12:00" }],
      },
      {
        workerId: 12,
        workDate: "2026-12-03",
        intervals: [{ startTime: "09:00", endTime: "13:00" }],
      },
    ];
    mocks.scope.mockResolvedValue([12]);
    fakeDb({
      worker_policy_hours: [[], [hours(2, "2026-12-02", 570)]],
      shift_assignments: [assignment(2, "2026-12-02"), assignment(3)],
      supervisor_assignments: [
        { effectiveFrom: date("2026-12-03"), effectiveTo: date("2026-12-03") },
      ],
      audit_logs: [
        audit(80, { performedBy: 6, newValues: { supervisorId: 6, changes } }),
      ],
      users: [{ id: 6, name: "مشرف آخر" }],
    });
    const history = await listWorkerPolicyHistory(supervisor, input);
    expect(history.items).toHaveLength(1);
    expect(history.items[0]).toMatchObject({
      date: "2026-12-03",
      actor: { id: 6, name: "مشرف آخر" },
      after: { periods: [{ startTime: "09:00", endTime: "13:00" }] },
    });
    expect(mocks.scheduleScope).toHaveBeenCalledWith(
      supervisor,
      12,
      input.fromDate,
      input.toDate,
    );
  });
  it("limits a scoped HR destination-only grant to its authorized work dates", async () => {
    const hr = {
      id: 8,
      role: "hr_admin" as const,
      accessScope: { costCenterIds: [10] },
    };
    mocks.scope.mockResolvedValue([]);
    const changes = [
      {
        workerId: 12,
        workDate: "2026-12-03",
        intervals: [{ startTime: "09:00", endTime: "13:00" }],
      },
      {
        workerId: 12,
        workDate: "2026-12-04",
        intervals: [{ startTime: "17:00", endTime: "23:00" }],
      },
    ];
    fakeDb({
      worker_policy_hours: [[], []],
      shift_assignments: [
        { ...assignment(2), status: "planned", costCenterId: 10 },
        { ...assignment(3, "2026-12-04"), status: "planned", costCenterId: 99 },
      ],
      audit_logs: [audit(82, { newValues: { supervisorId: 6, changes } })],
      users: [{ id: 6, name: "المشرف" }],
    });
    const history = await listWorkerPolicyHistory(hr, input);
    expect(history.items.map((row) => row.date)).toEqual(["2026-12-03"]);
    expect(mocks.scheduleScope).toHaveBeenCalledWith(
      hr,
      12,
      input.fromDate,
      input.toDate,
    );
  });
  it("retains unified dated history when the worker home center already grants HR access", async () => {
    const hr = {
      id: 8,
      role: "hr_admin" as const,
      accessScope: { costCenterIds: [10] },
    };
    mocks.scope.mockResolvedValue([12]);
    const changes = [
      {
        workerId: 12,
        workDate: "2026-12-04",
        intervals: [{ startTime: "17:00", endTime: "23:00" }],
      },
    ];
    fakeDb({
      worker_policy_hours: [[], []],
      shift_assignments: [
        { ...assignment(3, "2026-12-04"), status: "planned", costCenterId: 99 },
      ],
      audit_logs: [audit(82, { newValues: { supervisorId: 6, changes } })],
      users: [{ id: 6, name: "المشرف" }],
    });
    expect(
      (await listWorkerPolicyHistory(hr, input)).items.map((row) => row.date),
    ).toEqual(["2026-12-04"]);
  });
  it("reads serialized legacy audit JSON without inventing historical times from the current assignment", async () => {
    fakeDb({
      worker_policy_hours: [[], []],
      shift_assignments: [assignment(2)],
      audit_logs: [
        audit(81, {
          entityType: "shift_assignment",
          entityId: 2,
          oldValues: JSON.stringify(JSON.stringify({ status: "planned" })),
          newValues: JSON.stringify({ status: "cancelled" }),
        }),
      ],
      users: [{ id: 6, name: "المشرف" }],
    });
    const history = await listWorkerPolicyHistory(admin, input);
    expect(history.items[0]).toMatchObject({
      before: {
        periods: [{ startTime: null, endTime: null, status: "planned" }],
      },
      after: {
        periods: [{ startTime: null, endTime: null, status: "cancelled" }],
      },
    });
  });
  it("limits large history responses and identifies the omitted records", async () => {
    const changes = Array.from({ length: 201 }, (_, i) =>
      hours(i + 1, "2026-12-03", 540 + i),
    ).reverse();
    const result = fakeDb({
      worker_policy_hours: [[], changes],
      users: [{ id: 1, name: "الإدارة" }],
    });
    const history = await listWorkerPolicyHistory(admin, input);
    expect(history.items).toHaveLength(200);
    expect(history.truncated).toBe(true);
    expect(history.limit).toBe(200);
    expect(
      result.reads.find(
        (row) => row.table === "worker_policy_hours" && row.limit === 201,
      ),
    ).toBeDefined();
  });
  it("treats a missing history table as not-ready but propagates an ordinary database failure", async () => {
    const { db } = fakeDb();
    db.select = () => {
      throw Object.assign(new Error("missing"), { code: "ER_NO_SUCH_TABLE" });
    };
    expect((await listWorkerPolicyHistory(admin, input)).ready).toBe(false);
    db.select = () => {
      throw Object.assign(new Error("down"), { code: "ECONNRESET" });
    };
    await expect(listWorkerPolicyHistory(admin, input)).rejects.toMatchObject({
      code: "ECONNRESET",
    });
  });
  it("rejects invalid or oversized ranges without reading history", async () => {
    const result = fakeDb();
    await expect(
      listWorkerPolicyHistory(admin, { ...input, toDate: "2028-01-01" }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(result.reads).toEqual([]);
  });
});

describe("Policy review worker context and correction evidence", () => {
  it("intersects a requested worker with the existing scope instead of broadening it", async () => {
    const result = fakeDb();
    mocks.scope.mockResolvedValue([99]);
    expect((await listPolicyReviews(supervisor, { ...input })).items).toEqual(
      [],
    );
    expect(result.reads).toEqual([]);
  });
  it("adds the worker predicate while retaining date, scope and period ownership predicates", async () => {
    const result = fakeDb();
    mocks.scope.mockResolvedValue([12, 99]);
    await listPolicyReviews(supervisor, { ...input });
    const query = result.reads.find(
      (row) => row.table === "work_policy_reviews",
    )!;
    expect(query.sql).toContain("`work_policy_reviews`.`worker_id` = ?");
    expect(query.sql).toContain("policy_owned_assignment");
    expect(query.sql).toContain("policy_owned_assignment.workerId = `work_policy_reviews`.`worker_id`");
    expect(query.sql).toContain("`supervisor_assignments`.`effectiveFrom` <= `work_policy_reviews`.`work_date`");
    expect(query.sql).toContain("`supervisor_assignments`.`effectiveTo` >= `work_policy_reviews`.`work_date`");
    expect(query.params).toEqual(
      expect.arrayContaining([
        12,
        99,
        supervisor.id,
        input.fromDate,
        input.toDate,
      ]),
    );
  });
  it("stores genuine before and after punch times inside the resolution history snapshot", async () => {
    const review = {
      id: "0f8bb87b-f212-4f4e-87e0-8d3bc33221ae",
      workerId: 12,
      workDate: "2026-12-03",
      periodId: null,
      evaluationId: "eval-1",
      kind: "missing_punch",
      status: "awaiting_hr",
    };
    const beforeIn = new Date("2026-12-03T05:00:00Z"),
      afterOut = "2026-12-03T14:30:00Z";
    const result = fakeDb({
      work_policy_reviews: [[review], [review]],
      workers: [{ id: 12 }],
      work_policy_evaluations: [{ inputSnapshot: { periods: [] } }],
      attendance: [
        { id: 77, workerId: 12, checkInTime: beforeIn, checkOutTime: null },
      ],
    });
    await resolvePolicyReview(admin, {
      id: review.id,
      decision: "corrected",
      reason: "تحقق إداري من الانصراف",
      checkOutTime: afterOut,
    });
    const event = result.writes.find(
      (row) => row.table === "work_policy_review_events",
    )!;
    expect(event.values.afterSnapshot.correction).toMatchObject({
      attendanceId: 77,
      beforeCheckInTime: beforeIn.toISOString(),
      beforeCheckOutTime: null,
      checkInTime: beforeIn.toISOString(),
      checkOutTime: new Date(afterOut).toISOString(),
    });
    expect(fetch).not.toHaveBeenCalled();
  });
});
