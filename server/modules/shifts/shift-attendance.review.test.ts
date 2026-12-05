import { describe, expect, it } from "vitest";
import {
  matchShiftAttendance,
  type ObservedPunch,
  type PlannedShift,
} from "./shift-attendance.rules";

const day = "2026-11-29";
const instant = (clock: string, workDate = day) =>
  new Date(`${workDate}T${clock}:00+03:00`).toISOString();
const observed = (
  id: string,
  eventType: ObservedPunch["eventType"],
  clock: string,
  workDate = day,
): ObservedPunch => ({ id, eventType, eventTimeUtc: instant(clock, workDate) });
const complete = {
  now: Date.parse("2026-12-02T00:00:00Z"),
  biometricComplete: true,
  biometricAvailable: true,
  attendanceAvailable: true,
};
const shift: PlannedShift = {
  id: 1,
  workDate: day,
  startTime: "08:30",
  endTime: "18:00",
  breakMinutes: 30,
};

describe("independent attendance reconciliation regression cases", () => {
  it("uses an approved administrative record despite duplicated raw check-ins and retains original evidence references", () => {
    const events = [
      observed("in-1", "check_in", "08:30"),
      observed("in-2", "check_in", "08:31"),
      observed("out", "check_out", "18:00"),
    ];
    const before = structuredClone(events);
    const result = matchShiftAttendance(
      day,
      [shift],
      events,
      [
        {
          id: 75,
          checkInTime: instant("08:30"),
          checkOutTime: instant("18:00"),
          policyCorrected: true,
        },
      ],
      complete,
    );
    expect(result.periods.get(1)).toMatchObject({
      status: "completed",
      source: "attendance",
      actualMinutes: 570,
    });
    expect(result.periods.get(1)?.eventIds).toEqual([
      "attendance:75",
      "in-1",
      "in-2",
      "out",
    ]);
    expect(result.assignedRecordIdsByPeriod.get(1)).toEqual([75]);
    expect(events).toEqual(before);
  });
  it("retains a uniquely assigned approved record when a raw checkout is ambiguous across the operational boundary", () => {
    const shifts = [
      { ...shift, startTime: "16:00", endTime: "04:00" },
      {
        ...shift,
        id: 2,
        workDate: "2026-11-30",
        startTime: "04:30",
        endTime: "12:00",
      },
    ];
    const result = matchShiftAttendance(
      day,
      shifts,
      [
        observed("in", "check_in", "16:00"),
        observed("ambiguous-out", "check_out", "04:40", "2026-11-30"),
      ],
      [
        {
          id: 76,
          checkInTime: instant("16:00"),
          checkOutTime: instant("03:55", "2026-11-30"),
          policyCorrected: true,
        },
      ],
      complete,
    );
    expect(result.periods.get(1)?.status).toBe("completed");
    expect(result.periods.get(2)?.status).toBe("needs_review");
    expect(result.assignedRecordIdsByPeriod.get(1)).toEqual([76]);
    expect(result.assignedPunchIdsByPeriod.get(1)).toEqual(["in"]);
    expect(result.unmatchedPunches).toBe(1);
  });
  it("matches unsorted adjacent-day evidence once, including early arrival before the operational boundary", () => {
    const shifts = [
      { ...shift, startTime: "18:00", endTime: "02:00" },
      {
        ...shift,
        id: 2,
        workDate: "2026-11-30",
        startTime: "04:30",
        endTime: "10:00",
      },
    ];
    const events = [
      observed("next-out", "check_out", "10:05", "2026-11-30"),
      observed("late-night-out", "check_out", "02:10", "2026-11-30"),
      observed("first-in", "check_in", "17:55"),
      observed("next-in", "check_in", "04:20", "2026-11-30"),
    ];
    const result = matchShiftAttendance(day, shifts, events, [], complete);
    expect(result.periods.get(1)).toMatchObject({
      status: "completed",
      actualMinutes: 495,
      extraMinutes: 10,
    });
    expect(result.periods.get(2)).toMatchObject({
      status: "completed",
      actualMinutes: 345,
      lateMinutes: 0,
      extraMinutes: 5,
    });
    const assigned = Array.from(result.periods.values()).flatMap(
      (value) => value.eventIds ?? [],
    );
    expect(new Set(assigned).size).toBe(4);
    expect(assigned).toHaveLength(4);
    expect(result.unmatchedPunches).toBe(0);
  });

  it("does not split an all-day Wardia record even when raw movements independently cover one split", () => {
    const shifts = [
      { ...shift, endTime: "12:00" },
      { ...shift, id: 2, startTime: "18:00", endTime: "22:30" },
    ];
    const result = matchShiftAttendance(
      day,
      shifts,
      [
        observed("in", "check_in", "08:30"),
        observed("out", "check_out", "12:00"),
      ],
      [
        {
          id: 70,
          checkInTime: instant("08:30"),
          checkOutTime: instant("22:30"),
        },
      ],
      complete,
    );
    for (const value of result.periods.values()) {
      expect(value.status).toBe("needs_review");
      expect(value.actualMinutes).toBeNull();
    }
  });

  it("does not label missing movements while an active period's source scan is incomplete", () => {
    const result = matchShiftAttendance(day, [shift], [], [], {
      ...complete,
      biometricComplete: false,
      now: Date.parse(instant("10:00")),
    });
    expect(result.periods.get(1)).toMatchObject({
      status: "unavailable",
      checkInUtc: null,
      checkOutUtc: null,
      actualMinutes: null,
    });
  });

  it("retains complete Wardia evidence through a partial biometric scan when observed times agree", () => {
    const result = matchShiftAttendance(
      day,
      [shift],
      [observed("in", "check_in", "08:30")],
      [
        {
          id: 71,
          checkInTime: instant("08:30"),
          checkOutTime: instant("18:00"),
        },
      ],
      { ...complete, biometricComplete: false },
    );
    expect(result.periods.get(1)).toMatchObject({
      status: "completed",
      source: "attendance",
      actualMinutes: 570,
      eventIds: ["attendance:71"],
    });
  });

  it("flags a recorded future checkout and does not include it in recorded attendance totals", () => {
    const result = matchShiftAttendance(
      day,
      [shift],
      [],
      [
        {
          id: 72,
          checkInTime: instant("08:30"),
          checkOutTime: instant("18:00"),
        },
      ],
      { ...complete, now: Date.parse(instant("12:00")) },
    );
    expect(result.periods.get(1)).toMatchObject({
      status: "needs_review",
      actualMinutes: null,
    });
    expect(result.periods.get(1)?.issues).toContain("future_movement");
  });

  it("does not combine conflicting sources into a more favorable arrival or departure", () => {
    const result = matchShiftAttendance(
      day,
      [shift],
      [
        observed("in", "check_in", "09:00"),
        observed("out", "check_out", "18:00"),
      ],
      [
        {
          id: 73,
          checkInTime: instant("08:30"),
          checkOutTime: instant("15:00"),
        },
      ],
      complete,
    );
    expect(result.periods.get(1)).toMatchObject({
      status: "needs_review",
      source: "attendance",
      checkInUtc: instant("08:30"),
      checkOutUtc: instant("15:00"),
      actualMinutes: null,
      lateMinutes: null,
      earlyMinutes: null,
    });
    expect(result.periods.get(1)?.issues).toContain("conflicting_sources");
  });

  it("keeps observed breaks with no final checkout as ongoing evidence without inventing a final checkout", () => {
    const result = matchShiftAttendance(
      day,
      [shift],
      [
        observed("in", "check_in", "08:30"),
        observed("break-out", "break_out", "12:00"),
        observed("break-in", "break_in", "12:30"),
      ],
      [],
      { ...complete, now: Date.parse(instant("13:00")) },
    );
    expect(result.periods.get(1)).toMatchObject({
      status: "active",
      checkOutUtc: null,
      actualMinutes: null,
    });
  });

  it("leaves plans, records and raw movement order unchanged while deriving observations", () => {
    const shifts = [shift];
    const events = [
      observed("out", "check_out", "18:00"),
      observed("in", "check_in", "08:30"),
    ];
    const records = [
      { id: 74, checkInTime: instant("08:30"), checkOutTime: instant("18:00") },
    ];
    const original = structuredClone({ shifts, events, records });
    matchShiftAttendance(day, shifts, events, records, complete);
    expect({ shifts, events, records }).toEqual(original);
  });
});
