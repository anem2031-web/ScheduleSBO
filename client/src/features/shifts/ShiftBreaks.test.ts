import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getShiftBreakHistory } from "@shared/shift-break-history";
import type {
  ShiftDayView,
  ShiftMovementView,
  ShiftPeriodView,
  ShiftsBoardView,
  ShiftsWorkerView,
} from "@shared/shifts";
import { ShiftBreaks } from "./ShiftBreaks";

const sources: ShiftsBoardView["sources"] = {
  biometric: "ready",
  attendance: "ready",
  overtime: "restricted",
};
const time = (hour: string) =>
  new Date(
    "2026-12-" + (hour < "04:30" ? "17" : "16") + "T" + hour + ":00+03:00",
  ).toISOString();
const at = (hour: string) => Date.parse(time(hour));
const punch = (
  eventType: ShiftMovementView["eventType"],
  hour: string,
): ShiftMovementView => ({
  eventType,
  eventTimeUtc: time(hour),
  id: eventType + "-" + hour,
});
const out = (hour: string) => punch("break_out", hour);
const back = (hour: string) => punch("break_in", hour);
const period = (
  id = 1,
  startTime = "15:00",
  endTime = "00:30",
  breakMinutes = 30,
): ShiftPeriodView =>
  ({
    id,
    startTime,
    endTime,
    breakMinutes,
    attendance: {
      source: "biometric",
      status: "active",
      checkInUtc: time(startTime),
      checkOutUtc: null,
      issues: [],
      lateMinutes: 0,
      extraMinutes: null,
      actualMinutes: null,
      earlyMinutes: null,
    },
  }) as ShiftPeriodView;
const day = (...movements: ShiftMovementView[]): ShiftDayView => ({
  date: "2026-12-16",
  kind: "work",
  periods: [period()],
  movements,
  permissions: [],
  calendarCode: null,
  annualLeaveDay: null,
  label: null,
  unmatchedPunches: 0,
  biometricLinked: true,
});
const history = (value: ShiftDayView, now = "18:15") =>
  getShiftBreakHistory(value, sources, at(now));
afterEach(() => vi.unstubAllGlobals());

describe("supervisor break history from original punches", () => {
  it("retains the outing and actual return half an hour later and after checkout", () => {
    const value = day(out("17:20"));
    expect(history(day())).toMatchObject({ active: false, status: "unused" });
    expect(history(value, "17:32")).toMatchObject({
      active: true,
      status: "out",
      entries: [{ minutes: 12, allowedMinutes: 30, inUtc: null }],
    });
    value.movements!.unshift(back("17:45"));
    const expected = {
      status: "back",
      active: false,
      entries: [
        {
          outUtc: time("17:20"),
          inUtc: time("17:45"),
          minutes: 25,
          excessMinutes: 0,
        },
      ],
    };
    expect(history(value)).toMatchObject(expected);
    value.periods[0].attendance.checkOutUtc = time("00:30");
    expect(history(value, "01:00")).toMatchObject(expected);
  });
  it("keeps an overrun visible when the employee returns, without continuing its timer", () => {
    const value = day(out("17:30"));
    expect(history(value)).toMatchObject({
      status: "excess",
      active: true,
      excessMinutes: 15,
    });
    value.movements!.push(back("18:20"));
    expect(history(value, "20:20")).toMatchObject({
      status: "excess",
      active: false,
      excessMinutes: 20,
    });
  });
  it("uses the scheduled allowance for each period, never duplicating it within the same period", () => {
    const value = day(out("10:05"), back("10:25"), out("17:30"), back("17:55"));
    const first = period(2, "07:00", "14:00", 20);
    first.attendance.checkOutUtc = time("14:00");
    value.periods.push(first);
    expect(history(value)).toMatchObject({
      status: "back",
      entries: [
        { periodId: 2, minutes: 20, allowedMinutes: 20 },
        { periodId: 1, minutes: 25, allowedMinutes: 30 },
      ],
    });
    value.movements!.push(out("18:00"), back("18:10"));
    expect(history(value)?.entries.at(-1)).toMatchObject({
      periodId: 1,
      allowedMinutes: 0,
      minutes: 10,
      excessMinutes: 10,
    });
  });
  it("handles Riyadh midnight and duplicate transport ids", () => {
    const value = day(back("00:10"), out("23:50"), out("23:50"));
    expect(history(value, "00:20")).toMatchObject({
      status: "back",
      entries: [{ minutes: 20 }],
    });
  });
  it("does not infer a return or keep counting after checkout, period end, or a missing movement", () => {
    const value = day(out("17:05"));
    expect(history(value, "01:45")).toMatchObject({
      status: "incomplete",
      active: false,
    });
    value.movements!.push(punch("check_out", "17:55"));
    expect(history(value)).toMatchObject({
      status: "incomplete",
      active: false,
      entries: [{ inUtc: null, minutes: null }],
    });
    expect(history(day(back("17:20")))).toMatchObject({
      status: "incomplete",
      active: false,
      entries: [{ outUtc: null }],
    });
    expect(history(day(out("17:00"), out("17:20")))).toMatchObject({
      status: "incomplete",
      active: false,
    });
  });
  it("does not join a morning exit to an evening return", () => {
    const value = day(out("12:15"), back("15:30"));
    value.periods.push(period(2, "07:00", "14:00"));
    expect(history(value)).toMatchObject({
      status: "incomplete",
      entries: [{ inUtc: null }, { outUtc: null }],
    });
  });
  it("withholds unverified live states and suppresses restricted or unlinked data", () => {
    const value = day(out("17:50"));
    expect(
      getShiftBreakHistory(
        value,
        { ...sources, biometric: "partial" },
        at("18:15"),
      ),
    ).toMatchObject({ status: "incomplete", active: false });
    for (const biometric of [
      "unavailable",
      "restricted",
      "not_configured",
    ] as const) {
      expect(
        getShiftBreakHistory(value, { ...sources, biometric }, at("18:15")),
      ).toBeNull();
    }
    expect(history({ ...value, movementCount: 200 })).toMatchObject({
      status: "incomplete",
      active: false,
    });
    expect(history({ ...value, biometricLinked: false })).toBeNull();
    value.periods[0].attendance.issues = ["attendance_out_of_scope"];
    expect(history(value)).toBeNull();
    expect(history({ ...value, periods: [] })).toBeNull();
    const absent = day();
    absent.periods[0].attendance.checkInUtc = null;
    expect(history(absent)).toBeNull();
  });
  it("labels the self-contained dialog trigger for keyboard and screen-reader use", () => {
    vi.stubGlobal("React", React);
    const html = renderToStaticMarkup(
      React.createElement(ShiftBreaks, {
        worker: { id: 11, name: "كريم" } as ShiftsWorkerView,
        day: day(out("17:20"), back("17:45")),
        sources,
        now: at("18:15"),
        language: "ar",
      }),
    );
    expect(html).toContain('aria-haspopup="dialog"');
    expect(html).toContain('data-status="back"');
    expect(html).toContain("17:45");
    expect(html).toContain("كريم");
  });
});
