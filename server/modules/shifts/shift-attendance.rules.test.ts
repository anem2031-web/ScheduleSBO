import { describe, expect, it } from "vitest";
import {
  matchShiftAttendance,
  type ObservedPunch,
  type PlannedShift,
} from "./shift-attendance.rules";
const date = "2026-11-29",
  now = Date.parse("2026-12-01T12:00:00Z");
const period: PlannedShift = {
  id: 1,
  startTime: "08:30",
  endTime: "18:00",
  breakMinutes: 30,
};
const instant = (clock: string, day = date) =>
  new Date(`${day}T${clock}:00+03:00`).toISOString();
const punch = (
  id: string,
  type: ObservedPunch["eventType"],
  clock: string,
  day = date,
): ObservedPunch => ({
  id,
  eventType: type,
  eventTimeUtc: instant(clock, day),
});
const options = {
  now,
  biometricComplete: true,
  biometricAvailable: true,
  attendanceAvailable: true,
};
const run = (
  events: ObservedPunch[],
  periods = [period],
  records: Parameters<typeof matchShiftAttendance>[3] = [],
  changes: Partial<typeof options> = {},
) =>
  matchShiftAttendance(date, periods, events, records, {
    ...options,
    ...changes,
  });

describe("operational shift attendance evidence", () => {
  it("keeps planned hours separate from observed presence and measures early/late", () => {
    const result = run([
      punch("in", "check_in", "08:35"),
      punch("out", "check_out", "15:00"),
    ]).periods.get(1)!;
    expect(result).toMatchObject({
      status: "completed",
      source: "biometric",
      actualMinutes: 385,
      lateMinutes: 5,
      earlyMinutes: 180,
      extraMinutes: 0,
      eventIds: ["in", "out"],
    });
    expect(period.endTime).toBe("18:00");
  });
  it("subtracts only observed paired break movements", () => {
    const view = run([
      punch("in", "check_in", "08:30"),
      punch("b1", "break_out", "12:00"),
      punch("b2", "break_in", "12:30"),
      punch("out", "check_out", "18:00"),
    ]).periods.get(1)!;
    expect(view).toMatchObject({ status: "completed", actualMinutes: 540 });
  });
  it("ignores a repeated immutable source ID", () => {
    const input = punch("in", "check_in", "08:30");
    expect(
      run([input, input, punch("out", "check_out", "18:00")]).periods.get(1)
        ?.status,
    ).toBe("completed");
  });
  it("does not arbitrarily choose among duplicate entry movements", () => {
    expect(
      run([
        punch("i1", "check_in", "08:30"),
        punch("i2", "check_in", "08:31"),
        punch("out", "check_out", "18:00"),
      ]).periods.get(1),
    ).toMatchObject({
      status: "needs_review",
      actualMinutes: null,
      issues: ["multiple_movements"],
    });
  });
  it("matches independent split shifts without recycling a movement", () => {
    const periods = [
      { ...period, endTime: "12:00" },
      { ...period, id: 2, startTime: "18:00", endTime: "22:30" },
    ];
    const result = run(
      [
        punch("i1", "check_in", "08:30"),
        punch("o1", "check_out", "12:00"),
        punch("i2", "check_in", "18:00"),
        punch("o2", "check_out", "22:30"),
      ],
      periods,
    );
    expect(result.periods.get(1)?.actualMinutes).toBe(210);
    expect(result.periods.get(2)?.actualMinutes).toBe(270);
    expect(result.periods.get(1)?.eventIds).toEqual(["i1", "o1"]);
    expect(result.periods.get(2)?.eventIds).toEqual(["i2", "o2"]);
  });
  it("does not fabricate two shift records from one all-day attendance row", () => {
    const result = run(
      [],
      [
        { ...period, endTime: "12:00" },
        { ...period, id: 2, startTime: "18:00", endTime: "22:30" },
      ],
      [
        {
          id: 7,
          checkInTime: instant("08:30"),
          checkOutTime: instant("22:30"),
        },
      ],
    );
    expect(
      Array.from(result.periods.values()).map((item) => item.status),
    ).toEqual(["needs_review", "needs_review"]);
  });
  it("supports an overnight shift with the checkout on the next civil date", () => {
    const result = run(
      [
        punch("in", "check_in", "16:00"),
        punch("out", "check_out", "01:00", "2026-11-30"),
      ],
      [{ ...period, startTime: "16:00", endTime: "01:00" }],
    );
    expect(result.periods.get(1)).toMatchObject({
      status: "completed",
      actualMinutes: 540,
    });
  });
  it("matches 04:20 early arrival to the following 04:30 operational day", () => {
    const result = run(
      [
        punch("in", "check_in", "04:20", "2026-11-30"),
        punch("out", "check_out", "12:00", "2026-11-30"),
      ],
      [
        {
          ...period,
          workDate: "2026-11-30",
          startTime: "04:30",
          endTime: "12:00",
        },
      ],
    );
    expect(result.periods.get(1)).toMatchObject({
      status: "completed",
      actualMinutes: 460,
      lateMinutes: 0,
    });
  });
  it("does not reuse a boundary checkout across adjacent operational days", () => {
    const result = run(
      [
        punch("in1", "check_in", "16:00"),
        punch("out1", "check_out", "04:40", "2026-11-30"),
        punch("in2", "check_in", "04:30", "2026-11-30"),
      ],
      [
        { ...period, startTime: "16:00", endTime: "04:00" },
        {
          ...period,
          id: 2,
          workDate: "2026-11-30",
          startTime: "04:30",
          endTime: "12:00",
        },
      ],
    );
    expect(result.unmatchedPunches).toBe(1);
    expect(
      Array.from(result.periods.values()).every(
        (view) => view.status === "needs_review",
      ),
    ).toBe(true);
  });
  it("redacts actual totals while a source scan is partial", () => {
    expect(
      run(
        [punch("in", "check_in", "08:30"), punch("out", "check_out", "18:00")],
        [period],
        [],
        { biometricComplete: false },
      ).periods.get(1),
    ).toMatchObject({
      status: "incomplete",
      actualMinutes: null,
      issues: ["partial_biometric_scan"],
    });
  });
  it("does not declare missing attendance during a partial scan, even while the shift is running", () => {
    const view = run([], [period], [], {
      biometricComplete: false,
      now: Date.parse(instant("10:00")),
    }).periods.get(1)!;
    expect(view.status).toBe("unavailable");
    expect(view.actualMinutes).toBeNull();
  });
  it("never treats unconfigured biometrics as confirmed absence", () => {
    const view = run([], [period], [], {
      biometricAvailable: false,
      biometricComplete: false,
    }).periods.get(1)!;
    expect(view.status).toBe("unavailable");
  });
  it("uses existing authoritative attendance while biometrics are unavailable", () => {
    const view = run(
      [],
      [period],
      [
        {
          id: 7,
          checkInTime: instant("08:30"),
          checkOutTime: instant("18:00"),
        },
      ],
      { biometricAvailable: false, biometricComplete: false },
    ).periods.get(1)!;
    expect(view).toMatchObject({
      status: "completed",
      source: "attendance",
      actualMinutes: 570,
      eventIds: ["attendance:7"],
    });
  });
  it("flags conflicting recorded/source times rather than combining them", () => {
    const view = run(
      [punch("in", "check_in", "09:00"), punch("out", "check_out", "18:00")],
      [period],
      [
        {
          id: 7,
          checkInTime: instant("08:30"),
          checkOutTime: instant("18:00"),
        },
      ],
    ).periods.get(1)!;
    expect(view).toMatchObject({
      status: "needs_review",
      actualMinutes: null,
      issues: ["conflicting_sources"],
    });
  });
  it("flags incomplete breaks and future/invalid movement order", () => {
    expect(
      run([
        punch("in", "check_in", "08:30"),
        punch("b", "break_out", "12:00"),
        punch("out", "check_out", "18:00"),
      ]).periods.get(1)?.issues,
    ).toContain("incomplete_break_movements");
    expect(
      run([
        punch("in", "check_in", "10:00"),
        punch("out", "check_out", "09:00"),
      ]).periods.get(1)?.issues,
    ).toContain("invalid_movement_order");
    expect(
      run(
        [punch("in", "check_in", "08:30"), punch("out", "check_out", "18:00")],
        [period],
        [],
        { now: Date.parse(instant("10:00")) },
      ).periods.get(1)?.issues,
    ).toContain("future_movement");
  });
  it("keeps an entry-only ongoing shift active and a checkout-only shift incomplete", () => {
    expect(
      run([punch("in", "check_in", "08:30")], [period], [], {
        now: Date.parse(instant("10:00")),
      }).periods.get(1)?.status,
    ).toBe("active");
    expect(
      run([punch("out", "check_out", "18:00")]).periods.get(1),
    ).toMatchObject({
      status: "incomplete",
      actualMinutes: null,
      checkInUtc: null,
    });
  });
  it("does not turn a check-in and paired break movements into a checkout", () => {
    const view = run([
      punch("in", "check_in", "08:30"),
      punch("b1", "break_out", "12:00"),
      punch("b2", "break_in", "12:30"),
    ]).periods.get(1)!;
    expect(view).toMatchObject({
      status: "incomplete",
      checkOutUtc: null,
      actualMinutes: null,
    });
  });
  it("does not interpret overtime movements as ordinary check-in/out", () => {
    expect(
      run([
        punch("ot1", "overtime_in", "17:00"),
        punch("ot2", "overtime_out", "18:00"),
      ]).periods.get(1),
    ).toMatchObject({ status: "needs_review", actualMinutes: null });
  });
  it("counts unmatched movements without inventing a planned shift", () => {
    const result = run(
      [punch("in", "check_in", "08:30"), punch("out", "check_out", "18:00")],
      [],
    );
    expect(result.periods.size).toBe(0);
    expect(result.unmatchedByDate.get(date)).toBe(2);
  });
  it("does not crash on corrupt stored timestamps", () => {
    expect(() =>
      run(
        [],
        [period],
        [{ id: 1, checkInTime: "invalid", checkOutTime: null }],
      ),
    ).not.toThrow();
  });
});
