import { afterEach, describe, expect, it, vi } from "vitest";
import {
  changedStarts,
  guardStartChanges,
  startRestriction,
} from "./start-change";
import type { PolicyClient } from "../policies/policy-storage";

const workDate = "2026-12-14";
const before = [{ startTime: "15:00:00", endTime: "01:00:00" }];
const after = [{ startTime: "15:30", endTime: "01:30" }];
const punch = {
  employeeId: "1001",
  eventType: "check_in" as const,
  eventTimeUtc: "2026-12-14T12:30:00Z",
};
const now = Date.parse("2026-12-14T13:00:00Z");
const source = {
  state: "ready" as const,
  linkedEmployeeIds: ["1001"],
  items: [punch],
};
const check = (intervals = before) =>
  startRestriction(workDate, intervals, "1001", source, [], now);
afterEach(() => vi.useRealTimers());
describe("protection of the scheduled start", () => {
  it("covers replacement, deletion and recreation without locking a later shift or end-only edits", () => {
    expect(check(changedStarts({ before, after }))).toBe("checked_in");
    expect(check(changedStarts({ before, after: [] }))).toBe("checked_in");
    expect(check(changedStarts({ before: [], after }))).toBe("checked_in");
    expect(
      check(
        changedStarts({
          before,
          after: [{ startTime: "15:00", endTime: "02:00" }],
        }),
      ),
    ).toBeNull();
    expect(check([{ startTime: "19:00", endTime: "02:00" }])).toBeNull();
    expect(
      startRestriction(
        workDate,
        before,
        "1001",
        source,
        [],
        Date.parse("2026-12-14T11:50:00Z"),
      ),
    ).toBeNull();
  });
  it("recognizes local and after-midnight punches and avoids false clearance during outages", () => {
    expect(
      startRestriction(
        workDate,
        before,
        "1001",
        null,
        [new Date(punch.eventTimeUtc)],
        now,
      ),
    ).toBe("checked_in");
    expect(startRestriction(workDate, before, "1001", null, [], now)).toBe(
      "unverified",
    );
    expect(
      startRestriction(
        workDate,
        before,
        "1001",
        { ...source, items: [], state: "partial" },
        [],
        now,
      ),
    ).toBe("unverified");
    expect(
      startRestriction(
        workDate,
        before,
        "1001",
        { ...source, items: [{ ...punch, employeeId: "1002" }] },
        [],
        now,
      ),
    ).toBeNull();
    const midnight = new Date("2026-12-15T00:15:00+03:00");
    expect(
      startRestriction(
        workDate,
        before,
        "1001",
        null,
        [midnight],
        midnight.getTime(),
      ),
    ).toBe("checked_in");
  });
  it("requires an administrator's own documented correction even if a supervisor supplies a reason", async () => {
    vi.useFakeTimers().setSystemTime(now);
    const tx = {
      select: () => ({
        from: () => ({
          where: () => ({
            for: async () => [
              { workerId: 1, time: new Date(punch.eventTimeUtc) },
            ],
          }),
        }),
      }),
    } as unknown as PolicyClient;
    const run = (role: string, reason: string) =>
      guardStartChanges(
        tx,
        role,
        reason,
        [{ workerId: 1, workDate, before, after }],
        [{ id: 1, employeeId: "1001" }],
        null,
      );
    await expect(run("supervisor", "تعديل")).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(run("hr_admin", "  ")).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    await expect(run("hr_admin", "تصحيح موثق")).resolves.toEqual([
      { workerId: 1, workDate, restriction: "checked_in" },
    ]);
  });
});
