import { describe, expect, it } from "vitest";
import { DEFAULT_POLICY_RULES } from "../../../shared/work-policy";
import { addCalendarDays } from "../../../shared/weekly-schedule";
import type { ShiftDayView, ShiftPeriodView } from "../../../shared/shifts";
import {
  calculatePolicyDay,
  type PolicySimulationInput,
} from "../policies/policy-engine";
import type { PolicyDayEvaluation } from "../policies/policy-evaluation";
import { reviewEvidenceHash } from "../policies/policy-storage";
import { shiftWeek } from "./shift-week";

const sunday = "2026-12-13";
const timestamp = (day: string, time: string) => day + "T" + time + ":00+03:00";
const closed = Date.parse("2026-12-20T05:00:00+03:00");

type Duty = {
  paidLeave?: string;
  partialSick?: boolean;
  rest?: boolean;
  start?: string;
  end?: string;
  in?: string;
  out?: string;
  pause?: [string, string?];
  breakMinutes?: number;
  overrides?: Partial<PolicySimulationInput>;
};

function week(duties: Duty[], now = closed) {
  const days: ShiftDayView[] = [];
  const evaluations = new Map<string, PolicyDayEvaluation>();
  for (let i = 0; i < 7; i++) {
    const date = addCalendarDays(sunday, i);
    const duty: Duty = duties[i] ?? {};
    const punchTime = (time: string) =>
      timestamp(time < "04:30" ? addCalendarDays(date, 1) : date, time);
    const punches: PolicySimulationInput["punches"] = [];
    const add = (
      eventType: (typeof punches)[number]["eventType"],
      time?: string,
    ) => {
      if (time)
        punches.push({
          id: i + "." + eventType,
          eventType,
          eventTimeUtc: punchTime(time),
        });
    };
    add("check_in", duty.in);
    add("break_out", duty.pause?.[0]);
    add("break_in", duty.pause?.[1]);
    add("check_out", duty.out);
    const input: PolicySimulationInput = {
      workDate: date,
      requiredMinutes: 540,
      baseRequiredMinutes: 540,
      now,
      punches,
      rules: DEFAULT_POLICY_RULES,
      restDay: duty.rest,
      fullDayLeave: !!duty.paidLeave,
      biometricAvailable: true,
      biometricComplete: true,
      attendanceAvailable: true,
      periods:
        duty.start && duty.end
          ? [
              {
                id: i + 1,
                startTime: duty.start,
                endTime: duty.end,
                breakMinutes: duty.breakMinutes ?? 30,
                approvedSchedule: true,
              },
            ]
          : [],
      ...duty.overrides,
    };
    const result = calculatePolicyDay(input);
    evaluations.set(date, {
      input,
      result,
      policy: {
        id: 1,
        rules: DEFAULT_POLICY_RULES,
      } as PolicyDayEvaluation["policy"],
      ledger: {
        branch: null,
        centers: new Map(),
        cardMinutes: 570,
        partialSick: !!duty.partialSick,
        calendar: duty.paidLeave,
        usualRest: !!duty.rest,
      },
    });
    days.push({
      date,
      permissions: [],
      kind: duty.rest ? "weekly_rest" : duty.paidLeave ? "leave" : "work",
      annualLeaveDay: null,
      label: null,
      calendarCode: duty.paidLeave ?? null,
      periods: result.periods.map(
        (p) =>
          ({
            id: p.id,
            startTime: p.startTime,
            endTime: p.endTime,
            breakMinutes: p.expectedBreakMinutes,
            status: input.periods.find((q) => q.id === p.id)?.approvedSchedule
              ? "confirmed"
              : "planned",
            attendance: p,
          }) as ShiftPeriodView,
      ),
      movements: input.punches,
      unmatchedPunches: result.unmatchedPunches,
      biometricLinked: true,
    });
  }
  return {
    workerId: 7,
    policy: { mode: "weekly" as const, weeklyMinutes: 3420 },
    days,
    compensation: new Set<string>(),
    evaluations,
    reviews: [],
    sources: {
      biometric: "ready",
      attendance: "ready",
      overtime: "ready",
    } as const,
    now,
  };
}

const shift: Duty = {
  start: "15:00",
  end: "01:00",
  in: "15:00",
  out: "01:00",
  pause: ["18:00", "18:20"],
};

describe("operational roster credit from raw movements", () => {
  it("credits 52 of 63 scheduled hours after five days, even with a missing exit", () => {
    const long = { ...shift, start: "14:00", in: "14:00" };
    const input = week(
      [
        shift,
        long,
        shift,
        long,
        { ...shift, pause: undefined, out: undefined },
        { start: "14:00", end: "01:00" },
        { rest: true },
      ],
      Date.parse(timestamp("2026-12-18", "10:00")),
    );
    input.policy.weeklyMinutes = 63 * 60;
    expect(shiftWeek(input)).toMatchObject({
      operational: {
        attendedDays: 5,
        scheduledDays: 6,
        creditedMinutes: 52 * 60,
        remainingMinutes: 11 * 60,
        remainingScheduledMinutes: 11 * 60,
        reviewDays: 1,
      },
      status: "partial",
      actualMinutes: 42 * 60,
      remainingMinutes: null,
      extraMinutes: null,
    });
  });

  it("keeps the remaining schedule visible even after reaching an individual target", () => {
    const input = week(
      [shift, { start: "07:00", end: "10:00" }],
      Date.parse(timestamp("2026-12-14", "05:00")),
    );
    input.policy.weeklyMinutes = 570;
    expect(shiftWeek(input).operational).toMatchObject({
      creditedMinutes: 600,
      remainingMinutes: 0,
      remainingScheduledMinutes: 180,
      attendedDays: 1,
      scheduledDays: 2,
    });
  });

  it("separates paid leave and compensation from attended days and never credits a rest punch", () => {
    const input = week([
      shift,
      { ...shift, paidLeave: "ANNUAL_LEAVE" },
      { ...shift, rest: true },
      { ...shift, rest: true },
    ]);
    input.compensation.add(addCalendarDays(sunday, 2));
    expect(shiftWeek(input).operational).toMatchObject({
      creditedMinutes: 600 + 570 * 2,
      remainingMinutes: 1680,
      attendedDays: 1,
      scheduledDays: 1,
    });
    input.evaluations.delete(addCalendarDays(sunday, 1));
    expect(shiftWeek(input).operational).toMatchObject({
      creditedMinutes: 1170,
      partial: true,
    });
  });

  it.each([
    "check_in",
    "check_out",
    "break_in",
    "break_out",
    "overtime_in",
    "overtime_out",
  ] as const)(
    "counts a lone %s once, even during a partial scan",
    (eventType) => {
      const punches = [
        { id: "one", eventType, eventTimeUtc: timestamp(sunday, "16:00") },
      ];
      const input = week([
        { ...shift, overrides: { punches, biometricComplete: false } },
      ]);
      const snapshot = shiftWeek({
        ...input,
        sources: { ...input.sources, biometric: "partial" },
      });
      expect(snapshot.operational).toMatchObject({
        attendedDays: 1,
        creditedMinutes: 600,
        remainingMinutes: 47 * 60,
        partial: true,
      });
    },
  );

  it("counts mixed approved and planned periods once for provisional progress, excluding gaps", () => {
    const periods = [
      { id: 1, startTime: "06:00", endTime: "09:00", approvedSchedule: true },
      {
        id: 2,
        startTime: "16:00",
        endTime: "23:00",
        breakMinutes: 30,
        approvedSchedule: true,
      },
      { id: 3, startTime: "23:00", endTime: "01:00", approvedSchedule: false },
    ];
    const input = week(
      [{ in: "06:00", overrides: { periods } }],
      Date.parse(timestamp(sunday, "06:05")),
    );
    expect(shiftWeek(input)).toMatchObject({
      operational: { attendedDays: 1, scheduledDays: 1, creditedMinutes: 720, provisional: true },
      actualMinutes: 5,
    });
  });

  it("shows draft progress without altering attendance or settlement values", () => {
    const input = week([...Array(6).fill(shift), { ...shift, rest: true }]);
    input.policy.weeklyMinutes = 3600;
    const confirmed = shiftWeek(input);
    for (const day of input.days) for (const period of day.periods) period.status = "planned";
    const provisional = shiftWeek(input);
    expect(provisional.operational).toMatchObject({
      provisional: true, attendedDays: 6, scheduledDays: 6, creditedMinutes: 3600, remainingMinutes: 0,
    });
    expect({...provisional,operational:undefined}).toEqual({...confirmed,operational:undefined});
    input.days[5].movements = [];
    expect(shiftWeek(input).operational).toMatchObject({attendedDays:5, remainingMinutes:600});
  });

  it("does not treat a manual record, a rest day or a future punch as a worked day", () => {
    const records = [
      {
        id: 1,
        checkInTime: timestamp(sunday, "09:00"),
        checkOutTime: timestamp(sunday, "12:00"),
      },
    ];
    const input = week(
      [
        {
          start: "09:00",
          end: "12:00",
          breakMinutes: 0,
          overrides: { records },
        },
        { ...shift, rest: true },
        { start: "15:00", end: "01:00", in: "15:30" },
      ],
      Date.parse(timestamp("2026-12-15", "15:20")),
    );
    expect(shiftWeek(input)).toMatchObject({
      actualMinutes: 180,
      operational: { attendedDays: 0, scheduledDays: 2, creditedMinutes: 0 },
    });
    expect(
      shiftWeek({ ...input, policy: { ...input.policy, mode: "daily" } })
        .operational,
    ).toBeUndefined();
  });
});

describe("read-only Shifts week based on the effective worker policy", () => {
  it("counts each paid break once, midnight spans and excludes all rest-day work", () => {
    const input = week([...Array(6).fill(shift), { ...shift, rest: true }]);
    expect(shiftWeek(input)).toMatchObject({
      status: "closed",
      targetMinutes: 3420,
      plannedMinutes: 3600,
      plannedExtraMinutes: 180,
      actualMinutes: 3600,
      creditedMinutes: 3600,
      extraMinutes: 180,
      remainingMinutes: 0,
    });
    expect(
      shiftWeek({ ...input, policy: { mode: "daily", weeklyMinutes: 3420 } }),
    ).toMatchObject({
      mode: "daily",
      actualMinutes: 3600,
      remainingMinutes: null,
      extraMinutes: null,
      plannedExtraMinutes: null,
    });
  });
  it("keeps lateness and excludes unapproved makeup on the same shift", () => {
    const input = week([{ ...shift, in: "15:30", out: "01:30" }]);
    expect(shiftWeek(input)).toMatchObject({
      lateMinutes: 30,
      actualMinutes: 570,
      plannedMinutes: 600,
    });
  });
  it("estimates an open shift using elapsed attendance and only the excess over the paid allowance", () => {
    const now = Date.parse(timestamp(sunday, "18:45"));
    const active = week(
      [{ ...shift, in: "15:30", pause: ["18:00"], out: undefined }],
      now,
    );
    expect(shiftWeek(active)).toMatchObject({
      status: "live",
      actualMinutes: 180,
      lateMinutes: 30,
      remainingMinutes: 3240,
    });
    expect(
      active.evaluations.get(sunday)?.result.periods[0].actualMinutes,
    ).toBeNull();
    const returned = week(
      [{ ...shift, in: "15:30", pause: ["18:00", "18:33"], out: undefined }],
      now,
    );
    expect(shiftWeek(returned)).toMatchObject({
      status: "live",
      actualMinutes: 195,
      lateMinutes: 30,
    });
  });
  it("keeps partial subtotals and does not claim a balance if a punch never appeared", () => {
    const input = week([shift, { ...shift, out: undefined }]);
    expect(shiftWeek(input)).toMatchObject({
      status: "partial",
      actualMinutes: 600,
      remainingMinutes: null,
      extraMinutes: null,
    });
    expect(shiftWeek({ ...input, evaluations: undefined })).toMatchObject({
      status: "unavailable",
      actualMinutes: null,
      remainingMinutes: null,
    });
  });
  it("does not close a week from a single available source during an outage", () => {
    const input = week([shift]);
    input.evaluations.get(sunday)!.input.attendanceAvailable = false;
    expect(shiftWeek(input)).toMatchObject({
      status: "partial",
      creditedMinutes: 600,
      remainingMinutes: null,
      extraMinutes: null,
    });
  });
  it("credits sick leave up to the worker's daily card and compensation once", () => {
    const input = week([
      { ...shift, out: "20:00", partialSick: true },
      { paidLeave: "ANNUAL_LEAVE" },
      { rest: true },
    ]);
    input.compensation.add(addCalendarDays(sunday, 2));
    expect(shiftWeek(input)).toMatchObject({
      status: "closed",
      actualMinutes: 300,
      leaveMinutes: 840,
      compensationMinutes: 570,
      creditedMinutes: 1710,
      remainingMinutes: 1710,
    });
  });
  it("keeps six paid days separate from weekly rest and never credits a future day as worked", () => {
    const leave = [
      ...Array(6).fill({ paidLeave: "ANNUAL_LEAVE" }),
      { rest: true, paidLeave: "ANNUAL_LEAVE" },
    ];
    expect(shiftWeek(week(leave))).toMatchObject({
      status: "closed",
      actualMinutes: 0,
      leaveMinutes: 3420,
      remainingMinutes: 0,
    });
    expect(
      shiftWeek(week(leave, Date.parse(timestamp(sunday, "16:00")))),
    ).toMatchObject({
      status: "live",
      actualMinutes: 0,
      leaveMinutes: 570,
      remainingMinutes: 2850,
    });
  });
  it("excuses an excess only for the exact reviewed evidence", () => {
    const input = week([{ ...shift, pause: ["18:00", "19:00"] }]);
    const d = input.evaluations.get(sunday)!;
    const issue = d.result.issues.find((i) => i.kind === "break_excess")!;
    const issueHash = reviewEvidenceHash([issue], 1, d.result.periods[0]);
    const approved = {
      workerId: 7,
      workDate: sunday,
      periodId: 1,
      kind: issue.kind,
      issueHash,
    };
    expect(shiftWeek({ ...input, reviews: [approved] }).creditedMinutes).toBe(
      600,
    );
    expect(
      shiftWeek({ ...input, reviews: [{ ...approved, issueHash: "stale" }] })
        .creditedMinutes,
    ).toBe(570);
    expect(shiftWeek({ ...input, reviews: undefined })).toMatchObject({
      status: "partial",
      remainingMinutes: null,
    });
  });
});
