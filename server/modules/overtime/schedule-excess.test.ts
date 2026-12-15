import { describe, expect, it, vi } from "vitest";
import { getTableName } from "drizzle-orm";
import { allocateScheduleExcess } from "./schedule-excess.rules";
import { syncScheduleExcess, validateScheduleExcess } from "./schedule-excess";
vi.mock("../policies/policy-storage", () => ({
  policyContentHash: (value: unknown) => JSON.stringify(value),
  getEffectiveWorkerMinutesByDate: async () => new Map([["2026-12-06", 540]]),
}));
const input = {
  workerId: 7,
  workDate: "2026-12-06",
  requiredMinutes: 540,
  actorId: 1,
};
function fixture() {
  const tables: Record<string, any[]> = {
    shift_assignments: [
      {
        id: 11,
        workerId: 7,
        supervisorId: 3,
        costCenterId: 2,
        workDate: new Date("2026-12-06"),
        startTime: "15:00:00",
        endTime: "01:00:00",
        plannedMinutes: 570,
        breakMinutes: 30,
        status: "planned",
      },
    ],
    overtimes: [],
    audit_logs: [],
    overtime_reasons: [{ id: 1, code: "SCHEDULE_EXCESS" }],
    branches: [{ id: 2, nameAr: "المركز" }],
    users: [{ id: 3, name: "المشرف" }],
    notifications: [],
    worker_schedule_settings: [{ requiredHoursPerDay: "9" }],
  };
  const writes: any[] = [];
  const tx: any = {
    select: () => {
      let table = "";
      const chain: any = {
        from: (t: any) => {
          table = getTableName(t);
          return chain;
        },
        where: () => chain,
        orderBy: () => chain,
        for: () => chain,
        then: (yes: any, no: any) =>
          Promise.resolve(tables[table] ?? []).then(yes, no),
      };
      return chain;
    },
    insert: (t: any) => ({
      values: (v: any) => {
        const table = getTableName(t),
          id = (tables[table]?.length ?? 0) + 1;
        if (!tables[table]) tables[table] = [];
        if (table !== "overtime_reasons") tables[table].push({ id, ...v });
        writes.push({ table, v });
        const result: any = {
          then: (yes: any) => Promise.resolve().then(yes),
          $returningId: async () => [{ id }],
          onDuplicateKeyUpdate: async () => {},
        };
        return result;
      },
    }),
    update: (t: any) => ({
      set: (v: any) => ({
        where: async () => {
          Object.assign(tables[getTableName(t)][0], v);
        },
      }),
    }),
  };
  return { tx, tables, writes };
}
describe("schedule excess", () => {
  it("allocates the daily quota across periods without assigning all excess to the first supervisor", () => {
    expect(
      allocateScheduleExcess(
        [
          { id: 1, plannedMinutes: 300 },
          { id: 2, plannedMinutes: 360 },
        ],
        540,
      ),
    ).toEqual([{ period: { id: 2, plannedMinutes: 360 }, minutes: 120 }]);
    expect(
      allocateScheduleExcess([{ id: 1, plannedMinutes: 600 }], 540, 60),
    ).toEqual([]);
  });
  it("creates a pending zero-value request and supervisor notification, without duplicates", async () => {
    const f = fixture();
    await syncScheduleExcess(f.tx, input);
    expect(f.tables.overtimes[0]).toMatchObject({
      hours: "0.50",
      reviewStatus: "pending",
      status: "pending",
      hourlyRate: "0",
      totalAmount: "0",
      assignmentId: 11,
    });
    expect(f.tables.notifications[0]).toMatchObject({
      userId: 3,
      actionUrl: "/overtime",
    });
    await syncScheduleExcess(f.tx, input);
    expect(f.tables.overtimes).toHaveLength(1);
    const event = JSON.parse(f.tables.audit_logs[0].newValues);
    await expect(
      validateScheduleExcess(f.tx, f.tables.overtimes[0], event),
    ).resolves.toBeUndefined();
    f.tables.shift_assignments[0].plannedMinutes = 600;
    await expect(
      validateScheduleExcess(f.tx, f.tables.overtimes[0], event),
    ).rejects.toThrow("تغير الجدول");
  });
  it("respects a daily card at Malqa and prevents approval once switched to weekly",async()=>{
    const f=fixture();
    f.tables.branches[0].nameAr="الملقا";
    await syncScheduleExcess(f.tx,{...input,overtimeMode:"daily"});
    expect(f.tables.overtimes).toHaveLength(1);
    f.tables.worker_overtime_policies=[{workerId:7,mode:"weekly",weeklyMinutes:3420,effectiveFrom:input.workDate}];
    await expect(validateScheduleExcess(f.tx,f.tables.overtimes[0],JSON.parse(f.tables.audit_logs[0].newValues))).rejects.toThrow("أسبوعيًا");
    await syncScheduleExcess(f.tx,{...input,overtimeMode:"weekly"});
    expect(f.tables.overtimes[0].status).toBe("rejected");
    expect(f.tables.overtimes).toHaveLength(1);
  });
  it("supersedes pending requests after an edit and protects approved decisions", async () => {
    const f = fixture();
    await syncScheduleExcess(f.tx, input);
    f.tables.shift_assignments[0].plannedMinutes = 600;
    await syncScheduleExcess(f.tx, input);
    expect(f.tables.overtimes[0].status).toBe("rejected");
    expect(f.tables.overtimes[1]).toMatchObject({
      status: "pending",
      hours: "1.00",
    });
    f.tables.overtimes[1].status = "approved";
    f.tables.shift_assignments[0].plannedMinutes = 630;
    await expect(syncScheduleExcess(f.tx, input)).rejects.toThrow(
      "زيادة معتمدة",
    );
  });
});
