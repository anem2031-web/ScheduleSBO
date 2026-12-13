import { describe, it, expect, vi } from "vitest";
import {
  breakPolicyInput,
  remainingBreaks,
  resolveBreakPlan,
  type BreakRule,
} from "../../../shared/paid-breaks";
import { breakBook, freezeBreakPlan, saveBreakPolicy } from "./break-plans";
import { listBreakReport } from "./break-report";
import { workBreakDays } from "../../../drizzle/schema";

const base = { breakMinutes: 30, breakGraceMinutes: 5 };
const profile = { workerId: 1, departmentId: 2, centerId: 3 };
const date = "2026-12-13";
const rule = (
  id: number,
  scope: BreakRule["scope"],
  targetId: number,
  slots: number[] | null,
  effectiveFrom = date,
): BreakRule => ({
  id,
  scope,
  targetId,
  slots,
  effectiveFrom,
  graceMinutes: 4,
});
const rules = [
  rule(1, "organization", 0, [30, 20]),
  rule(2, "center", 3, [25]),
  rule(3, "department", 2, [40]),
  rule(4, "worker", 1, [10, 20]),
];
describe("daily paid break policy", () => {
  it("shares a single default allowance even between different supervisors", () => {
    const plan = resolveBreakPlan([], date, profile, base);
    expect(plan.slots).toEqual([30]);
    expect(
      remainingBreaks(plan.slots, [{ breakMinutes: 0 }, { breakMinutes: 30 }]),
    ).toEqual([]);
    expect(
      remainingBreaks(plan.slots, [{ breakMinutes: 30 }, { breakMinutes: 30 }]),
    ).toBeNull();
    expect(
      remainingBreaks([30, 15], [{ breakMinutes: 15 }, { breakMinutes: 30 }]),
    ).toEqual([]);
    expect(
      remainingBreaks([30, 15], [{ breakMinutes: 30 }, { breakMinutes: 30 }]),
    ).toBeNull();
    expect(
      remainingBreaks([30, 30], [{ breakMinutes: 30 }, { breakMinutes: 30 }]),
    ).toEqual([]);
  });
  it("uses dated scopes with inheritance and an explicit off switch", () => {
    expect(
      resolveBreakPlan(rules, date, { ...profile, override: 45 }, base).slots,
    ).toEqual([10, 20]);
    expect(
      resolveBreakPlan(rules, date, { ...profile, workerId: 9 }, base).slots,
    ).toEqual([40]);
    expect(
      resolveBreakPlan(rules, date, { workerId: 9, centerId: 3 }, base).slots,
    ).toEqual([25]);
    expect(resolveBreakPlan(rules, date, { workerId: 9 }, base).slots).toEqual([
      30, 20,
    ]);
    expect(resolveBreakPlan(rules, "2026-12-12", profile, base).slots).toEqual([
      30,
    ]);
    const inherit = rule(5, "worker", 1, null, "2026-12-14");
    expect(
      resolveBreakPlan([...rules, inherit], "2026-12-14", profile, base).slots,
    ).toEqual([40]);
    expect(
      resolveBreakPlan(
        [...rules, rule(6, "worker", 1, [])],
        date,
        profile,
        base,
      ).slots,
    ).toEqual([]);
    expect(
      resolveBreakPlan([], date, { ...profile, override: 0 }, base).slots,
    ).toEqual([]);
  });
  it("freezes the day at first approval without overwriting prior snapshots", async () => {
    const insert = vi.fn();
    const tx = { insert: vi.fn(() => ({ values: insert })) };
    const plan = breakBook(rules, [], [profile]).plan(1, date, null, base);
    await freezeBreakPlan(tx as never, 1, date, plan, 12);
    expect(tx.insert).toHaveBeenCalledWith(workBreakDays);
    const snapshot = insert.mock.calls[0][0];
    expect(snapshot).toMatchObject({
      workerId: 1,
      workDate: date,
      approvedBy: 12,
      slots: [10, 20],
      graceMinutes: 4,
      ruleId: 4,
    });
    const frozen = breakBook([], [snapshot]).plan(1, date, 45, base);
    expect(frozen).toEqual({ ...plan, frozen: true });
    await freezeBreakPlan(tx as never, 1, date, frozen, 13);
    expect(insert).toHaveBeenCalledTimes(1);
  });
  it("rejects invalid allowances, unscoped targets and unauthorized writes before database access", async () => {
    const valid = {
      scope: "organization",
      targetId: 0,
      slots: [30],
      graceMinutes: 5,
      reason: "تعديل مؤرخ",
      effectiveFrom: "2027-02-01",
    } as const;
    for (const invalid of [
      { slots: [0] },
      { slots: [121] },
      { slots: Array(7).fill(30) },
      { scope: "worker" },
      { targetId: 9 },
      { effectiveFrom: "2027-02-30" },
    ])
      expect(breakPolicyInput.safeParse({ ...valid, ...invalid }).success).toBe(
        false,
      );
    const actor = {
      id: 44,
      role: "supervisor" as const,
      permissions: ["attendance:read", "workers:update"],
    };
    await expect(
      saveBreakPolicy(actor, { ...valid, slots: [30] }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      saveBreakPolicy(
        { ...actor, role: "hr_admin", accessScope: { costCenterIds: [1] } },
        { ...valid, slots: [30] },
      ),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      listBreakReport(
        { ...actor, permissions: ["schedule:read"] },
        { fromDate: date, toDate: date },
      ),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});
