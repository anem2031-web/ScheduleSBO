import { describe, expect, it, vi } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ShiftRoster } from "./ShiftRoster";
import { plannedDifference } from "./shifts-format";
import type {
  ShiftAttendanceView,
  ShiftDayView,
  ShiftPeriodView,
  ShiftWeekView,
  ShiftsWorkerView,
} from "@shared/shifts";
import {
  balanceTime,
  facts,
  latestPunchPair,
  plannedSpan,
  remainingShift,
  rosterTotals,
  safeCSV,
  summaryRows,
  weekProgress,
  type Sources,
} from "./roster-model";

const date = "2026-12-16";
const stamp = (clock: string, next = false) =>
  new Date((next ? "2026-12-17" : date) + "T" + clock + "+03:00").toISOString();
const now = Date.parse(stamp("18:00"));
const sources: Sources = {
  biometric: "ready",
  attendance: "ready",
  overtime: "restricted",
};

function shift(changes: Partial<ShiftAttendanceView> = {}): ShiftPeriodView {
  return {
    id: 9,
    supervisorId: 1,
    supervisorName: "مشرف",
    startTime: "15:00",
    endTime: "01:00",
    breakMinutes: 30,
    plannedMinutes: 570,
    status: "approved",
    costCenterId: null,
    locationId: null,
    departmentId: null,
    jobTitleId: null,
    costCenter: "",
    locationName: "",
    departmentName: "",
    jobTitleName: null,
    overtime: [],
    attendance: {
      status: "active",
      source: "biometric",
      checkInUtc: stamp("15:30"),
      checkOutUtc: null,
      actualMinutes: null,
      extraMinutes: null,
      lateMinutes: null,
      earlyMinutes: null,
      issues: [],
      ...changes,
    },
  };
}

function day(changes: Partial<ShiftDayView> = {}): ShiftDayView {
  return {
    date,
    kind: "work",
    label: null,
    calendarCode: null,
    annualLeaveDay: null,
    periods: [shift()],
    permissions: [],
    unmatchedPunches: 0,
    movements: [],
    biometricLinked: true,
    ...changes,
  };
}

it("renders one signed daily difference, never a midnight offset", () => {
  vi.stubGlobal("React", React);
  try {
    const render = (daily: boolean, minutes: number, split = false) => {
      const periods = [{ ...shift(), startTime: "14:30", endTime: "00:00" }];
      if (split) periods.unshift({ ...shift(), id: 8, startTime: "07:00", endTime: "08:00" });
      const worker: ShiftsWorkerView = {
        id: 1, name: "Marco", employeeId: "1", departmentName: "", jobTitleName: "",
        requiredDailyMinutes: 540, plannedMinutes: 540, actualMinutes: null,
        days: [day({ periods, plannedDifferenceMinutes: minutes })],
      };
      return renderToStaticMarkup(React.createElement(ShiftRoster, {
        daily, dates: [date], selected: date, workers: [worker], pickDay: vi.fn(),
        actions: { language: "ar", photos: {}, now, today: date, sources, detailed: !daily,
          attendance: false, openWorker: vi.fn(), select: vi.fn(), hasDay: () => false, editWorkerId: null },
      }));
    };
    for (const daily of [true, false]) {
      const equal = render(daily, 0);
      expect(equal).toContain("14:30–00:00");
      expect(equal).not.toContain("(+1)");
      expect(equal).not.toContain("sv-difference");
      expect(render(daily, -30)).toContain(">-0.5</bdi>");
      const split = render(daily, 60, true);
      expect(split.match(/sv-difference over/g)).toHaveLength(1);
      expect(split).toContain(">+1</bdi>");
    }
    expect(plannedDifference(15, "en")?.text).toBe("+0.25");
    expect(plannedDifference(-90, "ur")?.text).toBe("-1.5");
    expect(plannedDifference(undefined, "ar")).toBeNull();
  } finally {
    vi.unstubAllGlobals();
  }
});

it("counts shown periods with paid breaks once and excludes backup shifts", () => {
  const rows = [
    {
      days: [
        day({
          periods: [
            shift({ actualMinutes: 565 }),
            shift({ isTakeoverBackup: true, actualMinutes: 60 }),
          ],
        }),
        day({
          date: "2026-12-17",
          periods: [
            shift(),
            { ...shift(), startTime: "07:00", endTime: "12:00" },
          ],
        }),
      ],
    },
  ];
  expect(rosterTotals(rows)).toEqual({ planned: 1500, recorded: 565 });
  expect(rosterTotals(rows, date)).toEqual({ planned: 600, recorded: 565 });
  expect(rosterTotals(rows, "2026-12-17")).toEqual({
    planned: 900,
    recorded: null,
  });
  expect(
    rosterTotals([{ days: [day({ periods: [shift({ actualMinutes: 0 })] })] }])
      .recorded,
  ).toBe(0);
});

function worker(id: number, ...days: ShiftDayView[]): ShiftsWorkerView {
  return {
    id,
    employeeId: String(1000 + id),
    name: "عامل",
    departmentName: "",
    jobTitleName: "",
    requiredDailyMinutes: 570,
    plannedMinutes: 570,
    actualMinutes: null,
    days,
  };
}

describe("supervisor shift times", () => {
  it("shows the latest started shift's own pair, never a previous exit", () => {
    const morning = shift({
      checkInUtc: stamp("07:00"),
      checkOutUtc: stamp("14:00"),
      status: "completed",
    });
    const evening = shift({ checkInUtc: stamp("17:40") });
    const split = day({ periods: [evening, morning] });
    expect(latestPunchPair(split, Date.parse(stamp("14:30")))).toEqual({
      first: stamp("07:00"),
      last: stamp("14:00"),
    });
    expect(latestPunchPair(split, Date.parse(stamp("18:15")))).toEqual({
      first: stamp("17:40"),
      last: null,
    });
    evening.attendance.checkOutUtc = stamp("23:30");
    expect(latestPunchPair(split, Date.parse(stamp("23:45")))).toEqual({
      first: stamp("17:40"),
      last: stamp("23:30"),
    });
  });
  it("includes the paid break once, excludes split-shift gaps and crosses Riyadh midnight", () => {
    expect(plannedSpan(shift())).toBe(600);
    const morning = plannedSpan({ startTime: "07:00", endTime: "14:00" });
    const evening = plannedSpan({ startTime: "17:30", endTime: "00:00" });
    expect(balanceTime(morning + evening)).toBe("13:30");
    expect(plannedSpan({ startTime: "00:30", endTime: "04:30" })).toBe(240);
  });

  it("keeps the approved end time even when an employee arrives half an hour late", () => {
    const period = shift();
    expect(remainingShift(period, date, Date.parse(stamp("15:15")))).toBeNull();
    expect(remainingShift(period, date, now)).toEqual({
      minutes: 420,
      percent: 30,
    });
    expect(
      remainingShift(period, date, Date.parse(stamp("00:30", true))),
    ).toEqual({
      minutes: 30,
      percent: 95,
    });
    expect(
      remainingShift(period, date, Date.parse(stamp("01:00", true))),
    ).toBeNull();
  });

  it("places a shift starting after midnight on the next civil day", () => {
    const period = {
      ...shift({ checkInUtc: stamp("00:45", true) }),
      startTime: "00:30",
      endTime: "03:00",
    };
    const night = Date.parse(stamp("01:00", true));
    expect(remainingShift(period, date, night)).toEqual({
      minutes: 120,
      percent: 20,
    });
    expect(facts(day({ periods: [period] }), sources, night).late).toBe(true);
  });

  it("hides the countdown without reliable open attendance", () => {
    for (const period of [
      shift({ status: "scheduled", checkInUtc: null }),
      shift({ status: "completed", checkOutUtc: stamp("17:45") }),
      shift({ status: "unavailable" }),
      shift({ status: "needs_review", issues: ["recorded_absence_conflict"] }),
    ]) {
      expect(remainingShift(period, date, now)).toBeNull();
    }
  });
});

describe("supervisor attendance flags", () => {
  it.each([
    "check_out",
    "break_in",
    "break_out",
    "overtime_in",
    "overtime_out",
  ] as const)(
    "counts a lone %s on a workday without inventing a check-in",
    (eventType) => {
      const eventTimeUtc = stamp("17:30");
      const p = {
        ...shift({
          status: "incomplete",
          checkInUtc: null,
          checkOutUtc: eventType === "check_out" ? eventTimeUtc : null,
        }),
        status: "confirmed",
      };
      const d = day({
        periods: [p],
        movements: [{ id: "a", eventType, eventTimeUtc }],
      });
      expect(facts(d, sources, now)).toMatchObject({
        present: true,
        review: true,
        closed: false,
        break: false,
        late: false,
      });
      expect(latestPunchPair(d, now)).toEqual({ first: null, last: null });
      expect(remainingShift(p, date, now)).toBeNull();
    },
  );

  it("keeps partial evidence visible, skips unlinked or future punches and respects scope", () => {
    const p = {
      ...shift({ checkInUtc: null, status: "not_recorded" }),
      status: "completed",
    };
    const d = day({
      periods: [p],
      recordedDayStates: [{ id: 1, status: "absent" }],
      movements: [
        { id: "b", eventType: "break_in", eventTimeUtc: stamp("17:45") },
      ],
    });
    expect(facts(d, { ...sources, biometric: "partial" }, now)).toMatchObject({
      present: true,
      review: true,
      absent: false,
    });
    expect(facts(d, sources, Date.parse(stamp("17:35"))).present).toBe(false);
    expect(facts({ ...d, biometricLinked: false }, sources, now).present).toBe(
      false,
    );
    expect(
      facts(d, { ...sources, attendance: "restricted" }, now).present,
    ).toBe(false);
    expect(facts(d, { ...sources, biometric: "restricted" }, now).present).toBe(
      false,
    );
    for (const kind of [
      "weekly_rest",
      "leave",
      "unplanned",
      "holiday",
    ] as const)
      expect(facts({ ...d, kind }, sources, now).present).toBe(false);
    const draft = { ...d, periods: [{ ...p, status: "planned" }] };
    expect(facts(draft, sources, now).present).toBe(true);
    expect(facts({ ...draft, movements: [] }, sources, now).present).toBe(false);
  });

  it("estimates late arrival for open attendance only and respects a settled zero", () => {
    expect(facts(day({displayLate: 0}), sources, now).late).toBe(false);
    expect(facts(day({displayLate: 15, provisionalLate: true}), sources, now).late).toBe(true);
    expect(facts(day(), sources, now)).toMatchObject({
      present: true,
      late: true,
    });
    expect(
      facts(
        day({ periods: [shift({ checkInUtc: stamp("15:00:59") })] }),
        sources,
        now,
      ).late,
    ).toBe(false);
    const settled = shift({
      status: "completed",
      lateMinutes: 0,
      checkOutUtc: stamp("17:40"),
    });
    expect(facts(day({ periods: [settled] }), sources, now)).toMatchObject({
      closed: true,
      late: false,
    });
    expect(
      facts(day({ periods: [settled, shift()] }), sources, now).closed,
    ).toBe(false);
  });

  it("does not infer absence from rest, leave, an approved permission or missing attendance", () => {
    const permission = {
      id: 1,
      startTime: "15:00",
      endTime: "16:00",
      mode: "excused" as const,
      minutes: 60,
    };
    for (const d of [
      day({ kind: "weekly_rest", periods: [] }),
      day({ kind: "leave", periods: [], calendarCode: "SICK_LEAVE" }),
      day({ periods: [], permissions: [permission] }),
      day({ periods: [shift({ status: "not_recorded", checkInUtc: null })] }),
    ]) {
      expect(facts(d, sources, now)).toMatchObject({
        absent: false,
        present: false,
        late: false,
      });
    }
    expect(facts(day({ kind: "weekly_rest" }), sources, now).present).toBe(
      true,
    );
  });

  it("distinguishes administrative absence from a conflicting punch and from a review", () => {
    const d = day({
      periods: [],
      recordedDayStates: [{ id: 2, status: "absent" }],
    });
    expect(facts(d, sources, now)).toMatchObject({
      absent: true,
      present: false,
    });
    d.movements!.push({
      id: "a",
      eventType: "check_in",
      eventTimeUtc: stamp("15:10"),
    });
    expect(facts(d, sources, now)).toMatchObject({
      present: true,
      absent: false,
      review: true,
    });
    expect(facts(day({ unmatchedPunches: 1 }), sources, now).review).toBe(true);
  });

  it("keeps a future-dated check-in out of the attendance count pending review", () => {
    const eventTimeUtc = stamp("19:30");
    const d = day({
      periods: [
        shift({
          checkInUtc: eventTimeUtc,
          status: "needs_review",
          issues: ["future_movement"],
        }),
      ],
      movements: [{ id: "pending", eventType: "check_in", eventTimeUtc }],
    });
    expect(facts(d, sources, now)).toMatchObject({
      present: false,
      review: true,
      late: false,
    });
  });

  it("counts a worker on break once and keeps tasks independent of attendance access", () => {
    const d = day({
      movements: [
        { id: "b", eventType: "break_out", eventTimeUtc: stamp("17:55") },
      ],
    });
    const workers = [worker(5, day({ date: "2026-12-15" }), d), worker(6)];
    const tasks = new Set([5]);
    const rows = summaryRows(workers, date, sources, now, tasks);
    expect(rows.map((r) => r.flags)).toEqual([
      {
        all: true,
        present: true,
        late: true,
        absent: false,
        break: true,
        todo: true,
      },
      {
        all: true,
        present: false,
        late: false,
        absent: false,
        break: false,
        todo: false,
      },
    ]);
    const restricted = summaryRows(
      workers,
      date,
      { ...sources, attendance: "restricted" },
      now,
      tasks,
    );
    expect(restricted[0].flags).toEqual({
      all: true,
      present: false,
      late: false,
      absent: false,
      break: false,
      todo: true,
    });
    expect(
      facts(d, { ...sources, biometric: "unavailable" }, now).pause,
    ).toBeNull();
  });
});

describe("supervisor weekly balance", () => {
  const week: ShiftWeekView = {
    targetMinutes: 57 * 60,
    mode: "weekly",
    status: "live",
    plannedMinutes: 57 * 60,
    plannedExtraMinutes: 0,
    creditedMinutes: 54 * 60,
    actualMinutes: 54 * 60,
    leaveMinutes: 0,
    compensationMinutes: 0,
    remainingMinutes: 3 * 60,
    extraMinutes: 0,
    lateMinutes: 0,
    asOfUtc: stamp("18:00"),
  };

  it("uses the individual target, caps only the bar and labels provisional progress", () => {
    expect(weekProgress(week)?.percent).toBeCloseTo(94.74);
    expect(weekProgress(week)?.tone).toBe("near");
    const more = { ...week, creditedMinutes: 60 * 60 };
    expect(weekProgress(more)).toEqual({ percent: 100, tone: "over" });
    expect(weekProgress({ ...more, status: "partial" })?.tone).toBe("partial");
    expect(balanceTime(more.creditedMinutes)).toBe("60:00");
    expect(balanceTime(57 * 60 + 30)).toBe("57:30");
  });

  it("does not turn unavailable values into a zero balance or show a weekly bar for daily workers", () => {
    expect(weekProgress()).toBeNull();
    expect(weekProgress({ ...week, mode: "daily" })).toBeNull();
    expect(weekProgress({ ...week, targetMinutes: 0 })).toBeNull();
    expect(weekProgress({ ...week, status: "unavailable" })).toBeNull();
    expect(weekProgress({ ...week, creditedMinutes: null })).toBeNull();
    expect(balanceTime(null)).toBe("—");
    expect(balanceTime(NaN)).toBe("—");
    expect(balanceTime(0)).toBe("00:00");
  });
});

it("exports Arabic CSV with BOM, escapes quotes and protects spreadsheet formula prefixes", () => {
  expect(
    safeCSV([
      ['عامل, "أ"', 17],
      ["=1", "  +2", "-3", "\t@4", "A\nB"],
    ]),
  ).toEqual(
    '\uFEFF"عامل, ""أ""","17"\r\n"\'=1","\'  +2","\'-3","\'\t@4","A\nB"',
  );
});
