import { describe, expect, it } from "vitest";
import type { ShiftDayView, ShiftPeriodView } from "@shared/shifts";
import { shiftDaySnapshot } from "@shared/shift-day-snapshot";
import {
  addCalendarDays,
  directIntervalMinutes,
} from "@shared/weekly-schedule";
import type {
  BoardAssignment,
  BoardWorker,
} from "@/components/schedules/weekly-board-model";
import {
  inDropRange,
  isShiftDrop,
  quickPlan,
  quickTimeAllowed,
} from "./quick-shift-model";
import { shiftAccess } from "./shift-access";

const dates = Array.from({ length: 7 }, (_, i) =>
  addCalendarDays("2026-12-13", i),
);
const permissions = ["schedule:read", "schedule:create", "schedule:update"];
const supervisor = shiftAccess({ id: 12, role: "supervisor", permissions });
const admin = shiftAccess({ id: 50, role: "admin", permissions });

function assignment(
  id: number,
  day: number,
  startTime = "15:00",
  endTime = "00:30",
  breakMinutes = 30,
  supervisorId = 12,
) {
  return {
    id,
    workerId: 7,
    supervisorId,
    workDate: dates[day],
    startTime,
    endTime,
    breakMinutes,
    plannedMinutes:
      directIntervalMinutes({ startTime, endTime }) - breakMinutes,
    status: "confirmed",
    costCenterId: 2,
    departmentId: 3,
    locationId: 4,
    jobTitleId: 5,
  } as BoardAssignment;
}

type Input = Parameters<typeof quickPlan>[0];

function fixture(...others: BoardAssignment[]): Input {
  const assignments = [assignment(1, 0), ...others];
  const days = dates.map((date, i): ShiftDayView => {
    const periods = assignments
      .filter((a) => a.workerId === 7 && a.workDate === date)
      .map(
        (a) =>
          ({
            ...a,
            attendance: { status: "scheduled" },
            overtime: [],
          }) as ShiftPeriodView,
      );
    return {
      date,
      periods,
      kind: i === 6 ? "weekly_rest" : periods.length ? "work" : "unplanned",
      annualLeaveDay: null,
      label: null,
      calendarCode: null,
      permissions: [],
      unmatchedPunches: 0,
    };
  });
  const person = {
    id: 7,
    permissions: [],
    calendar: [],
    weeklyRestDay: 6,
    policyActiveDates: dates,
    requiredDailyMinutes: 540,
    weeklyPlan: { target: 3420, required: 3420, independent: [dates[6]] },
    supervisors: [
      {
        id: 12,
        effectiveFrom: "2026-01-01",
        effectiveTo: null,
        isActive: true,
      },
    ],
  } as BoardWorker;
  return {
    session: {
      request: {
        workerId: 7,
        periodId: 1,
        sourceDate: dates[0],
        targetDate: dates[1],
        mode: "copy",
      },
      period: days[0].periods[0],
      worker: {
        id: 7,
        employeeId: "QA-7",
        name: "QA",
        jobTitleName: "",
        departmentName: "",
        requiredDailyMinutes: 540,
        plannedMinutes: 540,
        actualMinutes: null,
        days,
      },
    },
    dates,
    person,
    assignments,
    selected: [dates[1]],
    times: { startTime: "14:30", endTime: "00:30" },
    today: dates[0],
    access: supervisor,
    language: "en",
  };
}

describe("drag and quick-edit scope", () => {
  it("uses simple confirmation only for a drop onto another day", () => {
    const { request } = fixture().session;
    expect(isShiftDrop(request)).toBe(true);
    expect(isShiftDrop({ ...request, mode: "fill" })).toBe(true);
    expect(isShiftDrop({ ...request, mode: "edit" })).toBe(false);
    expect(isShiftDrop({ ...request, targetDate: request.sourceDate })).toBe(
      false,
    );
  });

  it("copies to one day or fills inclusively in either direction without writing the source", () => {
    const drag = {
      workerId: 7,
      periodId: 1,
      sourceDate: dates[3],
      targetDate: dates[0],
    };
    expect(
      dates.filter((d) => inDropRange({ ...drag, mode: "copy" }, d)),
    ).toEqual([dates[0]]);
    expect(
      dates.filter((d) => inDropRange({ ...drag, mode: "fill" }, d)),
    ).toEqual(dates.slice(0, 3));
    expect(
      dates.filter((d) =>
        inDropRange({ ...drag, mode: "fill", targetDate: dates[6] }, d),
      ),
    ).toEqual(dates.slice(4));
    const input = fixture();
    input.selected = [dates[0], dates[2], dates[2]];
    expect(quickPlan(input).changes.map((c) => c.workDate)).toEqual([dates[2]]);
  });

  it("rejects a mismatched selected worker, period, principal, or changed source", () => {
    const input = fixture();
    const { session, person } = input;
    expect(() =>
      quickPlan({ ...input, person: { ...person, id: 77 } }),
    ).toThrow();
    for (const override of [{ workerId: 77 }, { periodId: 91 }]) {
      const request = { ...session.request, ...override };
      expect(() =>
        quickPlan({ ...input, session: { ...session, request } }),
      ).toThrow();
    }
    expect(() =>
      quickPlan({ ...input, access: { ...supervisor, supervisorId: 99 } }),
    ).toThrow();
    input.assignments[0].endTime = "01:00";
    expect(() => quickPlan(input)).toThrow();
  });

  it("does not resurrect a destination removed after the roster was opened", () => {
    const input = fixture(assignment(2, 1, "16:00"));
    input.assignments.pop();
    const plan = quickPlan(input);
    expect(plan.changes).toHaveLength(0);
    expect(plan.rows[0].blocked).toBeTruthy();
  });

  it("blocks leave, holidays, unplanned punches, past dates and protected rest", () => {
    const input = fixture();
    const days = input.session.worker.days;
    input.today = dates[2];
    days[2].kind = "leave";
    days[3].kind = "holiday";
    days[4].movementCount = 1;
    days[5].movements = [
      {
        id: "x",
        eventType: "break_out",
        eventTimeUtc: dates[5] + "T10:00:00Z",
      },
    ];
    input.person.policyActiveDates = dates.slice(0, 6);
    input.selected = dates.slice(1);
    const plan = quickPlan(input);
    expect(plan.changes).toHaveLength(0);
    expect(plan.rows.every((row) => !!row.blocked)).toBe(true);
  });

  it.each([
    { checkInUtc: "2026-12-14T12:01:00Z" },
    { checkOutUtc: "2026-12-14T21:30:00Z" },
    { eventIds: ["break"] },
    { status: "completed" as const },
    { isTakeoverBackup: true },
  ])("guards marked periods in both quick edit and copy %o", (attendance) => {
    const input = fixture(assignment(2, 1, "16:00"));
    const day = input.session.worker.days[1];
    const target = day.periods[0];
    Object.assign(target.attendance, attendance);
    expect(quickTimeAllowed(admin, day, target, input.today)).toBe(false);
    expect(quickPlan(input).changes).toHaveLength(0);
  });

  it("allows a past punched period only while the server enables the supervisor exception", () => {
    const day = fixture(assignment(2,1,"16:00")).session.worker.days[1];
    const p = day.periods[0];
    p.attendance.checkInUtc = "2026-12-14T13:00:00Z";
    expect(quickTimeAllowed(supervisor, day, p, dates[2])).toBe(false);
    const enabled = {...supervisor,temporaryPunchEdit:true};
    expect(quickTimeAllowed(enabled, day, p, dates[2])).toBe(true);
    expect(quickTimeAllowed(enabled, day, {...p,supervisorId:99}, dates[2])).toBe(false);
    expect(quickTimeAllowed(enabled, day, {...p,status:"completed"}, dates[2])).toBe(true);
  });

  it("respects different permissions for adding, replacing and other owners' periods", () => {
    const input = fixture(
      assignment(2, 2, "16:00"),
      assignment(3, 3, "17:00", "23:00", 0, 99),
    );
    input.selected = dates.slice(1, 4);
    const targets = (access: Input["access"]) =>
      quickPlan({ ...input, access }).changes.map((c) => c.workDate);
    expect(targets({ ...supervisor, copyCreate: false })).toEqual([dates[2]]);
    expect(targets({ ...supervisor, update: false })).toEqual([dates[1]]);
    input.person.supervisors[0].effectiveTo = dates[1];
    expect(targets(supervisor)).toEqual([dates[1]]);
  });
});

describe("targeted quick shift preview", () => {
  it("sends one replacement, snapshots both owners and counts preserved siblings even when filtered", () => {
    const morning = assignment(2, 1, "06:00", "09:00", 0);
    const hidden = assignment(3, 1, "10:00", "11:00", 0, 99);
    const old = assignment(4, 1, "16:00", "22:00", 0);
    const input = fixture(old, morning, hidden, {
      ...hidden,
      id: 88,
      workerId: 42,
    });
    input.session.worker.days[1].periods =
      input.session.worker.days[1].periods.filter((p) => p.id !== hidden.id);
    const plan = quickPlan(input);
    expect(plan.changes).toEqual([
      {
        workerId: 7,
        workDate: dates[1],
        targetPeriodId: 4,
        expectedPeriods: shiftDaySnapshot([old, morning, hidden]),
        intervals: [
          {
            startTime: "15:00",
            endTime: "00:30",
            breakMinutes: 30,
            costCenterId: 2,
            departmentId: 3,
            locationId: 4,
            jobTitleId: 5,
            preserveEndTime: true,
          },
        ],
      },
    ]);
    expect(plan.planned).toBe(570 * 2 + 240);
  });

  it("adds an evening alongside another owner's morning without targeting it", () => {
    const morning = assignment(2, 1, "06:00", "09:00", 0, 99);
    const plan = quickPlan(fixture(morning));
    expect(plan.changes[0]).toMatchObject({
      targetPeriodId: null,
      expectedPeriods: shiftDaySnapshot([morning]),
    });
    expect(plan.planned).toBe(570 * 2 + 180);
  });

  it("skips unchanged, ambiguous, overlapping, hidden, and over-break destinations", () => {
    const input = fixture(
      assignment(2, 1),
      assignment(3, 2, "13:00", "14:00", 0),
      assignment(4, 2, "16:00", "23:00"),
      assignment(5, 3, "11:00", "16:00", 0),
      assignment(6, 4, "16:00", "22:00"),
      assignment(7, 5, "07:00", "11:00", 30, 99),
    );
    input.session.worker.days[4].periods = [];
    input.selected = dates.slice(1, 6);
    expect(quickPlan(input).changes).toHaveLength(0);
    input.person.policyBreakSlotsByDate = { [dates[5]]: [30, 30] };
    expect(quickPlan(input).changes.map((c) => c.workDate)).toEqual([dates[5]]);
  });

  it("keeps an explicitly chosen overnight end when moving the start earlier", () => {
    const input = fixture();
    input.session.request.mode = "edit";
    const plan = quickPlan(input);
    expect(plan.changes).toMatchObject([
      {
        workDate: dates[0],
        targetPeriodId: 1,
        intervals: [{ ...input.times, preserveEndTime: true }],
      },
    ]);
    expect(plan.planned).toBe(600);
    input.times.endTime = "04:31";
    expect(quickPlan(input).changes).toHaveLength(0);
  });

  it("blocks a full morning that would put an already punched evening on standby", () => {
    const input = fixture(assignment(2, 0, "06:00", "10:00"));
    const { worker, request } = input.session;
    const [evening, morning] = worker.days[0].periods;
    input.session.period = morning;
    input.session.request = { ...request, mode: "edit", periodId: morning.id };
    input.times = { startTime: "06:00", endTime: "15:30" };
    expect(quickPlan(input).rows[0].warning).toBeTruthy();
    evening.attendance.checkInUtc = "2026-12-13T12:00:00Z";
    expect(quickPlan(input).changes).toHaveLength(0);
  });

  it("flags eligible rest for confirmation and accounts for its hours separately", () => {
    const input = fixture();
    input.session.request.targetDate = input.session.request.sourceDate; // Manual picker.
    input.selected = [dates[6]];
    const plan = quickPlan(input);
    expect(plan.rows.find((r) => r.date === dates[6])).toMatchObject({
      rest: true,
      change: { workDate: dates[6] },
    });
    expect(plan).toMatchObject({
      planned: 570,
      independentMinutes: 570,
      remaining: 2850,
      extra: 0,
    });
  });

  it("uses the worker's weekly target and counts each paid break once", () => {
    const input = fixture();
    input.selected = dates.slice(1, 6);
    expect(quickPlan(input)).toMatchObject({
      required: 3420,
      planned: 3420,
      extra: 0,
      remaining: 0,
    });
    input.person.weeklyPlan = {
      target: 3060,
      required: 3060,
      independent: [dates[6]],
    };
    expect(quickPlan(input)).toMatchObject({
      required: 3060,
      planned: 3420,
      extra: 360,
      remaining: 0,
    });
  });

  it("keeps daily excess and shortfall independent of each other", () => {
    const input = fixture();
    input.person.weeklyPlan = undefined;
    input.person.requiredMinutesByDate = { [dates[0]]: 480, [dates[1]]: 600 };
    input.selected = dates.slice(1, 6);
    expect(quickPlan(input)).toMatchObject({
      required: 3240,
      planned: 3240,
      extra: 60,
      remaining: 60,
    });
  });

  it("keeps daily rest-day work out of the ordinary planned balance", () => {
    const input = fixture();
    input.session.request.targetDate = input.session.request.sourceDate;
    input.person.weeklyPlan = undefined;
    input.selected = [dates[6]];
    expect(quickPlan(input)).toMatchObject({
      planned: 540,
      independentMinutes: 540,
      remaining: 2700,
      extra: 0,
    });
  });

  it("swaps a rest day with all periods of a workday, preserving the split and break", () => {
    const input = fixture(assignment(2, 1, "07:00","11:00",0), assignment(3,1));
    input.session.request = {...input.session.request, sourceDate: dates[1], periodId:2, targetDate:dates[6]};
    input.session.period = input.session.worker.days[1].periods[0];
    input.selected = [dates[6]];
    const plan = quickPlan(input);
    expect(plan.changes).toEqual([]);
    expect(plan.swap).toEqual({workerId:7, workDate:dates[1], restDate:dates[6],
      periods:shiftDaySnapshot(input.assignments.slice(1))});
    input.session.worker.days[1].periods.pop();
    expect(() => quickPlan(input)).toThrow(/Schedule changed/);
  });
  it("permits a retroactive Sunday swap even after Monday check-in, without permitting ordinary past edits", () => {
    const input = fixture();
    input.today = dates[1];
    input.person.weeklyRestDay = 1;
    const [sun, mon] = input.session.worker.days;
    mon.kind = "weekly_rest";
    mon.movementCount = 1;
    expect(quickPlan(input).swap).toMatchObject({ workDate: sun.date, restDate: mon.date });
    sun.movementCount = 1;
    expect(quickPlan(input).swap).toBeDefined(); // server checks for review
    expect(quickTimeAllowed(supervisor, sun, sun.periods[0], input.today)).toBe(false);
    mon.periods.push(sun.periods[0]);
    expect(() => quickPlan(input)).toThrow(/Schedule changed/);
  });
  it("skips rest and leave during fill even though manual rest work is allowed", () => {
    const input = fixture();
    input.session.request.mode = "fill";
    input.session.request.targetDate = dates[6];
    input.session.worker.days[3].kind = "leave";
    input.selected = dates.slice(1);
    const plan = quickPlan(input);
    expect(plan.swap).toBeUndefined();
    expect(plan.changes.map(c => c.workDate)).toEqual([dates[1], dates[2], dates[4], dates[5]]);
  });
  it.each(["planned","confirmed"] as const)("copies onto a %s future shift without replacing the source", status => {
    const input = fixture({...assignment(3, 3, "16:00"),status});
    input.today = "2026-11-12";
    input.selected = [dates[3]];
    input.session.request.targetDate = dates[3];
    expect(quickPlan(input).changes).toMatchObject([{workDate:dates[3],targetPeriodId:3}]);
  });
  it("swaps confirmed future work and rest but rejects a day with punches", () => {
    const input = fixture();
    input.today = "2026-11-12";
    input.session.request.targetDate = dates[6];
    expect(quickPlan(input).swap).toMatchObject({workDate:dates[0],restDate:dates[6]});
    input.session.worker.days[6].movementCount = 1;
    expect(() => quickPlan(input)).toThrow(/editing scope/);
  });
  it("previews a 15-minute extension of a confirmed shift next week", () => {
    const input = fixture();
    input.today = "2026-12-09";
    input.session.request.mode = "edit";
    Object.assign(input.assignments[0], {startTime:"13:30",endTime:"23:00"});
    Object.assign(input.session.period, {startTime:"13:30",endTime:"23:00"});
    input.times = {startTime:"13:30",endTime:"23:15"};
    expect(quickPlan(input).changes).toMatchObject([{
      targetPeriodId:1, intervals:[{startTime:"13:30",endTime:"23:15",breakMinutes:30}],
    }]);
    expect(quickPlan({...input,today:"2026-12-05"}).changes).toHaveLength(1);
  });
  it("limits current supervisor saves to one day and includes confirmed future shifts in drag-fill", () => {
    const input = fixture(assignment(3, 3, "16:00"));
    input.session.request.mode = "fill";
    input.selected = dates.slice(1, 4);
    expect(quickPlan(input).perDay).toBe(true);
    expect(quickPlan({ ...input, access: admin }).perDay).toBe(false);
    const future = quickPlan({ ...input, today: "2026-12-12" });
    expect(future.perDay).toBe(false);
    expect(future.changes.map((c) => c.workDate)).toEqual(dates.slice(1, 4));
    expect(future.changes[2].targetPeriodId).toBe(3);
  });
});
