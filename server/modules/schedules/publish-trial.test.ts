import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getTableName } from "drizzle-orm";
import { MySqlDialect } from "drizzle-orm/mysql-core";
vi.mock("../overtime/schedule-excess", () => ({
  syncScheduleExcess: vi.fn(async () => {}),
}));
const mocks = vi.hoisted(() => ({
  getDb: vi.fn(),
  policy: vi.fn(),
  hours: vi.fn(),
  rest: vi.fn(),
  breaks: vi.fn(),
  findPeriod: vi.fn(),
}));
vi.mock("../../shared/db", () => ({ getDb: mocks.getDb }));
vi.mock("../policies/policy-storage", () => ({
  getPolicyForDate: mocks.policy,
  getEffectiveWorkerMinutesByDate: mocks.hours,
  getEffectiveWorkerRestDaysByDate: mocks.rest,
  getEffectiveWorkerBreakMinutesByDate: mocks.breaks,
}));
vi.mock("../overtime/approved-overtime", () => ({
  approvedOvertimeForWorkers: async () => new Map(),
}));
vi.mock("../../shared/audit", () => ({ createAuditLog: async () => {} }));
vi.mock("./schedules.repository", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./schedules.repository")>()),
  findPeriodById: mocks.findPeriod,
}));
import { publishPeriod } from "./schedules.service";

function fixture(rest: number, work = 540, daily = "9") {
  const rows: unknown[][] = [
    [
      {
        id: 3,
        status: "draft",
        startDate: "2026-10-17",
        endDate: "2026-10-23",
      },
    ],
    [
      {
        workerId: 7,
        workDate: "2026-10-17",
        plannedMinutes: work,
        breakMinutes: rest,
      },
    ],
    [{ workerId: 7, maxDailyHours: daily, requiredHoursPerDay: daily }],
  ];
  const writes: unknown[] = [];
  const tx = {
    select: () => {
      const result = rows.shift() ?? [];
      const q: any = {
        from: () => q,
        innerJoin: () => q,
        where: () => q,
        for: async () => result,
        then: (a: any, b: any) => Promise.resolve(result).then(a, b),
      };
      return q;
    },
    update: () => ({
      set: (v: unknown) => ({
        where: async () => {
          writes.push(v);
        },
      }),
    }),
  };
  mocks.getDb.mockResolvedValue({ transaction: async (fn: any) => fn(tx) });
  return writes;
}
describe("weekly approval validates daily work and separate breaks", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.policy.mockResolvedValue(null);
    mocks.breaks.mockImplementation(
      async (_id: number, dates: string[], fallback: number | null) =>
        new Map(dates.map((day) => [day, fallback])),
    );
    mocks.rest.mockImplementation(
      async (_id: number, dates: string[], fallback: number | null) =>
        new Map(dates.map((day) => [day, fallback])),
    );
    mocks.findPeriod.mockResolvedValue({ id: 3, status: "published" });
    mocks.hours.mockImplementation(
      async (_id: number, dates: string[], fallback: number) =>
        new Map(dates.map((day) => [day, fallback])),
    );
  });
  afterEach(() => vi.useRealTimers());
  it("publishes only a supervisor's current/future assignments and leaves other supervisors and past plans unapproved", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-03T12:00:00Z"));
    mocks.policy.mockResolvedValue({ id: 1, rules: { breakMinutes: 30 } });
    mocks.findPeriod.mockResolvedValue({ id: 3, status: "draft" });
    const rows: unknown[][] = [
      [
        {
          id: 3,
          status: "draft",
          startDate: "2026-11-29",
          endDate: "2026-12-05",
        },
      ],
      [
        {
          id: 1,
          workerId: 7,
          supervisorId: 12,
          workDate: "2026-12-02",
          plannedMinutes: 120,
          breakMinutes: 0,
          status: "planned",
          costCenterId: 1,
        },
        {
          id: 2,
          workerId: 7,
          supervisorId: 12,
          workDate: "2026-12-03",
          plannedMinutes: 120,
          breakMinutes: 0,
          status: "planned",
          costCenterId: 1,
        },
        {
          id: 3,
          workerId: 8,
          supervisorId: 99,
          workDate: "2026-12-03",
          plannedMinutes: 120,
          breakMinutes: 0,
          status: "planned",
          costCenterId: 2,
        },
      ],
      [
        {
          workerId: 7,
          maxDailyHours: "9",
          requiredHoursPerDay: "9",
          branch: "MAIN",
        },
      ],
    ];
    const changes: { table: string; values: unknown }[] = [];
    const conditions: unknown[][] = [];
    const tx = {
      select: () => {
        const result = rows.shift() ?? [],
          query: any = {
            from: () => query,
            where: () => query,
            innerJoin: () => query,
            for: async () => result,
            then: (a: any, b: any) => Promise.resolve(result).then(a, b),
          };
        return query;
      },
      update: (table: any) => ({
        set: (values: unknown) => ({
          where: async (condition: any) => {
            conditions.push(new MySqlDialect().sqlToQuery(condition).params);
            changes.push({ table: getTableName(table), values });
          },
        }),
      }),
    };
    mocks.getDb.mockResolvedValue({
      transaction: async (work: any) => work(tx),
    });
    const result = await publishPeriod({
      periodId: 3,
      publishedBy: 12,
      actor: {
        id: 12,
        role: "supervisor",
        accessScope: { costCenterIds: [1] },
      },
    });
    expect(result).toMatchObject({
      supervisorPublished: true,
      status: "draft",
    });
    expect(changes).toEqual([
      {
        table: "shift_assignments",
        values: { status: "confirmed", updatedBy: 12 },
      },
    ]);
    expect(conditions).toEqual([[2, 12, "planned"]]);
  });
  it("publishes 540 minutes work plus 30 minutes rest", async () => {
    const writes = fixture(30);
    await publishPeriod({ periodId: 3, publishedBy: 1 });
    expect(writes).toEqual([
      expect.objectContaining({ status: "published", publishedBy: 1 }),
    ]);
  });
  it("publishes the canonical 555 net minutes with a worker-specific 45-minute break under a global 30-minute policy", async () => {
    mocks.policy.mockResolvedValue({ id: 1, rules: { breakMinutes: 30 } });
    mocks.breaks.mockResolvedValue(new Map([["2026-10-17", 45]]));
    const writes = fixture(45, 555, "9.25");
    await publishPeriod({ periodId: 3, publishedBy: 1 });
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({ status: "published" });
    fixture(30, 555, "9.25");
    await expect(
      publishPeriod({ periodId: 3, publishedBy: 1 }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });
  it("blocks a full work day without its break before changing approval", async () => {
    const writes = fixture(0);
    await expect(
      publishPeriod({ periodId: 3, publishedBy: 1 }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(writes).toEqual([]);
  });
  it("blocks duplicate daily breaks but permits planned excess for separate review", async () => {
    fixture(60);
    await expect(
      publishPeriod({ periodId: 3, publishedBy: 1 }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    fixture(30, 570);
    await publishPeriod({ periodId: 3, publishedBy: 1 });
  });
  it("supports customized 8-hour administrative workers", async () => {
    const writes = fixture(30, 480, "8");
    await publishPeriod({ periodId: 3, publishedBy: 1 });
    expect(writes).toHaveLength(1);
  });
});
