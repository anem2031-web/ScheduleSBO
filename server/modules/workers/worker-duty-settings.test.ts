import { beforeEach, describe, expect, it, vi } from "vitest";
import { getTableName } from "drizzle-orm";
import { saveDutySettings } from "./workers.repository";
import { workerDutySettingsSchema } from "./workers.validation";

const mocks = vi.hoisted(() => ({
  db: null as any,
  record: vi.fn(),
  sync: vi.fn(),
  getDb: vi.fn(),
}));
vi.mock("../../shared/db", () => ({
  getDb: (...args: any[]) => mocks.getDb(...args),
}));
vi.mock("../policies/weekly-target", () => ({
  syncWeeklyTarget: (...args: any[]) => mocks.sync(...args),
}));
vi.mock("../policies/policy-storage", () => ({
  recordWorkerHoursChange: (...args: any[]) => mocks.record(...args),
}));
function setup(existing: any) {
  const writes: { table: string; values: any }[] = [],
    events: string[] = [];
  let inTransaction = false;
  const db: any = {
    select: () => {
      const q: any = {
        then: (resolve: any) =>
          Promise.resolve(existing ? [existing] : []).then(resolve),
      };
      for (const m of ["from", "where", "limit"]) q[m] = () => q;
      return q;
    },
    update: (table: any) => ({
      set: (values: any) => ({
        where: async () => {
          events.push("save");
          writes.push({ table: getTableName(table), values });
        },
      }),
    }),
    insert: (table: any) => ({
      values: async (values: any) => {
        events.push("save");
        writes.push({ table: getTableName(table), values });
      },
    }),
    transaction: async (work: any) => {
      inTransaction = true;
      try {
        return await work(db);
      } finally {
        inTransaction = false;
      }
    },
  };
  mocks.db = db;
  mocks.getDb.mockResolvedValue(db);
  mocks.record.mockImplementation(async () => {
    expect(inTransaction).toBe(true);
    events.push("revision");
  });
  return { writes, events };
}
beforeEach(() => vi.clearAllMocks());
const prior = {
  requiredHoursPerDay: "9.00",
  weeklyRestDay: 5,
  branch: null,
  maxDailyHours: "9.00",
  hoursIncludeBreak: false,
  breakMinutes: null,
};
const future = {
  effectiveFrom: "2099-01-01",
  changedBy: 1,
  changeReason: "تعديل الساعات المستقبلية",
};
describe("Worker duty settings preserve net canonical storage and dated inclusion metadata", () => {
  it("normalizes a newly created setting inside the shared save path", async () => {
    const result = setup(undefined);
    await saveDutySettings(
      12,
      {
        requiredDailyHours: 10,
        hoursIncludeBreak: true,
        weeklyRestDay: 5,
        branch: null,
      },
      9.5,
    );
    expect(result.writes).toEqual([
      {
        table: "worker_schedule_settings",
        values: expect.objectContaining({
          workerId: 12,
          requiredHoursPerDay: "9.50",
          hoursIncludeBreak: true,
          breakMinutes: 30,
          maxDailyHours: "9.5",
        }),
      },
    ]);
  });
  it("records a metadata-only revision before changing the card even if net minutes stay the same", async () => {
    const result = setup(prior);
    await saveDutySettings(
      12,
      {
        requiredDailyHours: 9.5,
        hoursIncludeBreak: true,
        breakMinutes: 30,
        weeklyRestDay: 5,
        branch: null,
        ...future,
      },
      9,
    );
    expect(mocks.record).toHaveBeenCalledWith(
      expect.objectContaining({
        previousMinutes: 540,
        requiredMinutes: 540,
        previousHoursIncludeBreak: false,
        previousBreakMinutes: null,
        hoursIncludeBreak: true,
        breakMinutes: 30,
        effectiveFrom: future.effectiveFrom,
      }),
      mocks.db,
    );
    expect(mocks.sync).toHaveBeenCalledWith(mocks.db,expect.objectContaining({
      workerId:12, effectiveFrom:future.effectiveFrom, duty:expect.objectContaining({enteredMinutes:570}),
    }));
    expect(result.events).toEqual(["revision", "save"]);
    expect(result.writes[0].values).toMatchObject({
      requiredHoursPerDay: "9.00",
      hoursIncludeBreak: true,
      breakMinutes: 30,
    });
  });
  it("restores a null policy-break override when inclusion is disabled without changing net hours", async () => {
    const result = setup({
      ...prior,
      hoursIncludeBreak: true,
      breakMinutes: 30,
    });
    await saveDutySettings(
      12,
      {
        requiredDailyHours: 9,
        hoursIncludeBreak: false,
        weeklyRestDay: 5,
        branch: null,
        ...future,
      },
      9,
    );
    expect(mocks.record).toHaveBeenCalledWith(
      expect.objectContaining({
        previousHoursIncludeBreak: true,
        previousBreakMinutes: 30,
        hoursIncludeBreak: false,
        breakMinutes: null,
        requiredMinutes: 540,
      }),
      mocks.db,
    );
    expect(result.writes[0].values.breakMinutes).toBeNull();
  });
  it("appends a revision when only the included break duration changes",async()=>{
    setup({...prior,hoursIncludeBreak:true,breakMinutes:30});
    await saveDutySettings(12,{requiredDailyHours:9.75,hoursIncludeBreak:true,breakMinutes:45,weeklyRestDay:5,branch:null,...future},9);
    expect(mocks.record).toHaveBeenCalledWith(expect.objectContaining({previousMinutes:540,requiredMinutes:540,previousBreakMinutes:30,breakMinutes:45,hoursIncludeBreak:true}),mocks.db);
  });
  it("does not subtract a custom break again after decimal hours round-trip", async () => {
    const result = setup({
      ...prior,
      requiredHoursPerDay: "8.58",
      hoursIncludeBreak: true,
      breakMinutes: 25,
    });
    await saveDutySettings(
      12,
      {
        requiredDailyHours: 9,
        hoursIncludeBreak: true,
        breakMinutes: 25,
        weeklyRestDay: 5,
        branch: null,
        ...future,
      },
      515 / 60,
    );
    expect(result.writes[0].values.requiredHoursPerDay).toBe("8.58");
    expect(mocks.record).not.toHaveBeenCalled();
    expect(mocks.sync).not.toHaveBeenCalled();
  });
  it("rejects a sub-half-hour net budget before a database call", async () => {
    await expect(
      saveDutySettings(
        12,
        {
          requiredDailyHours: 0.5,
          hoursIncludeBreak: true,
          breakMinutes: 30,
          weeklyRestDay: 5,
          branch: null,
        },
        0.5,
      ),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(mocks.getDb).not.toHaveBeenCalled();
  });
  it("validates the API contract without changing legacy false semantics", () => {
    const base = {
      workerId: 12,
      requiredDailyHours: 9,
      weeklyRestDay: 5,
      branch: null,
    };
    expect(workerDutySettingsSchema.parse(base)).toEqual(base);
    expect(
      workerDutySettingsSchema.safeParse({
        ...base,
        requiredDailyHours: 1,
        hoursIncludeBreak: true,
        breakMinutes: 31,
      }).success,
    ).toBe(false);
    expect(
      workerDutySettingsSchema.safeParse({
        ...base,
        hoursIncludeBreak: true,
        breakMinutes: 120,
      }).success,
    ).toBe(true);
  });
});
