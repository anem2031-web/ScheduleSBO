import { beforeEach, describe, expect, it, vi } from "vitest";
import { getTableName } from "drizzle-orm";
const mocks = vi.hoisted(() => ({ evaluate: vi.fn() }));
vi.mock("../policies/policy-evaluation", () => ({
  evaluateWorkersForRange: mocks.evaluate,
}));
vi.mock("../policies/policy-storage", () => ({
  policyContentHash: (value: unknown) => JSON.stringify(value),
}));
import {
  settlementEvidence,
  createActualSettlement,
  assertSettlementCurrent,
} from "./actual-settlement";
const day = (actual = 600, extra = 60) =>
  ({
    result: {
      requiredMinutes: 540,
      periods: [
        {
          id: 11,
          status: "completed",
          actualMinutes: actual,
          overtimeMinutes: extra,
          plannedMinutes: 600,
          regularQuotaMinutes: 540,
          regularMinutes: Math.min(540, actual),
          checkInUtc: "2026-12-06T04:00:00Z",
          checkOutUtc: "2026-12-06T14:30:00Z",
          startTime: "07:00",
          endTime: "17:30",
          supervisorId: 3,
          excluded: false,
          isTakeoverBackup: false,
        },
      ],
    },
  }) as any;
beforeEach(() =>
  mocks.evaluate.mockImplementation(
    async () => new Map([[7, new Map([["2026-12-06", day()]])]]),
  ),
);
describe("actual overtime settlement", () => {
  it("separates the earned planned hour from a further actual hour", () => {
    expect(settlementEvidence(day(), 11)).toMatchObject({
      planned: 60,
      overrun: 0,
    });
    expect(settlementEvidence(day(660, 120), 11)).toMatchObject({
      planned: 60,
      overrun: 60,
    });
    expect(settlementEvidence(day(540, 0), 11)).toMatchObject({
      planned: 0,
      overrun: 0,
    });
    expect(settlementEvidence(day(570, 30), 11)).toMatchObject({
      planned: 30,
      overrun: 0,
    });
  });
  it("does not authorize active, ambiguous, incomplete or excluded evidence", () => {
    for (const change of [
      { status: "active" },
      { status: "needs_review" },
      { checkOutUtc: null },
      { actualMinutes: null },
      { excluded: true },
      { isTakeoverBackup: true },
    ]) {
      const value = day();
      Object.assign(value.result.periods[0], change);
      expect(settlementEvidence(value, 11)).toBeNull();
    }
  });
  it("creates only a pending zero-value actual request and blocks a duplicate part", async () => {
    const tables: Record<string, any[]> = {
      overtimes: [],
      audit_logs: [],
      overtime_reasons: [{ id: 1 }],
      notifications: [],
    };
    const tx: any = {
      select: () => {
        let table = "";
        const q: any = {
          from: (t: any) => {
            table = getTableName(t);
            return q;
          },
          where: () => q,
          for: () => q,
          then: (yes: any, no: any) =>
            Promise.resolve(tables[table] ?? []).then(yes, no),
        };
        return q;
      },
      insert: (t: any) => ({
        values: (v: any) => {
          const table = getTableName(t),
            id = tables[table].length + 1;
          if (table !== "overtime_reasons") tables[table].push({ id, ...v });
          return {
            then: (yes: any) => Promise.resolve().then(yes),
            $returningId: async () => [{ id }],
            onDuplicateKeyUpdate: async () => {},
          };
        },
      }),
    };
    const input: any = {
      assignment: {
        id: 11,
        workerId: 7,
        supervisorId: 3,
        status: "confirmed",
        workDate: new Date("2026-12-06"),
        startTime: "07:00",
        endTime: "17:30",
      },
      part: "planned",
      actorId: 1,
      reason: "مراجعة بعد الانصراف",
      sourceSnapshot: { costCenterId: 2 },
    };
    await createActualSettlement(tx, input);
    expect(tables.overtimes[0]).toMatchObject({
      overtimeKind: "actual",
      hours: "1.00",
      reviewStatus: "pending",
      status: "pending",
      totalAmount: "0",
    });
    expect(tables.notifications[0].userId).toBe(3);
    await expect(createActualSettlement(tx, input)).rejects.toThrow(
      "يوجد طلب فعلي",
    );
    const event = JSON.parse(tables.audit_logs[0].newValues);
    await expect(
      assertSettlementCurrent(tables.overtimes[0], event),
    ).resolves.toBeUndefined();
    mocks.evaluate.mockResolvedValue(
      new Map([[7, new Map([["2026-12-06", day(570, 30)]])]]),
    );
    await expect(
      assertSettlementCurrent(tables.overtimes[0], event),
    ).rejects.toThrow("تغيرت البصمة");
  });
});
