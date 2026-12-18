import { describe, expect, it } from "vitest";
import { calculateShiftDay } from "./shift-day-cache";
import {
  DEFAULT_POLICY_RULES,
  countedDifference,
  reconcilePolicyBreaks,
} from "../../../shared/work-policy";
import {
  calculatePolicyDay,
  policySimulationSchema,
  type PolicySimulationInput,
} from "./policy-engine";

const day = "2026-12-03";
const at = (clock: string, date = day) =>
  new Date(
    `${date}T${clock.length === 5 ? `${clock}:00` : clock}+03:00`,
  ).toISOString();
type Punch = PolicySimulationInput["punches"][number];
const punch = (
  id: string,
  eventType: Punch["eventType"],
  clock: string,
  date = day,
): Punch => ({ id, eventType, eventTimeUtc: at(clock, date) });
const regular = () => [
  punch("in", "check_in", "15:00"),
  punch("b1", "break_out", "20:00"),
  punch("b2", "break_in", "20:30"),
  punch("out", "check_out", "01:00", "2026-12-04"),
];
const base = (): PolicySimulationInput => ({
  workDate: day,
  requiredMinutes: 570,
  periods: [
    {
      id: 1,
      startTime: "15:00",
      endTime: "01:00",
      breakMinutes: 30,
      role: "evening",
    },
  ],
  punches: regular(),
});
it("keeps memoized Shifts days equivalent at boundaries and after late punches and edits", () => {
  const input = { ...base(), punches: regular().slice(0, 1), now: Date.parse(at("16:00")) };
  const estimate = calculateShiftDay(888, input);
  estimate.issues.length = 0;
  estimate.trace.push("request-only");
  expect(calculateShiftDay(888, input)).toEqual(calculatePolicyDay(input));
  input.now = Date.parse(at("01:01", "2026-12-04"));
  expect(calculateShiftDay(888, input)).toEqual(calculatePolicyDay(input));
  input.punches = regular();
  expect(calculateShiftDay(888, input)).toEqual(calculatePolicyDay(input));
  input.periods[0].startTime = "14:30";
  expect(calculateShiftDay(888, input)).toEqual(calculatePolicyDay(input));
});
const split = (): PolicySimulationInput => ({
  workDate: day,
  requiredMinutes: 540,
  periods: [
    {
      id: 1,
      startTime: "08:00",
      endTime: "12:00",
      breakMinutes: 0,
      role: "morning",
      supervisorId: 10,
    },
    {
      id: 2,
      startTime: "17:00",
      endTime: "22:30",
      breakMinutes: 30,
      role: "evening",
      supervisorId: 20,
    },
  ],
  punches: [
    punch("i1", "check_in", "08:00"),
    punch("o1", "check_out", "12:00"),
    punch("i2", "check_in", "17:00"),
    punch("b1", "break_out", "20:00"),
    punch("b2", "break_in", "20:30"),
    punch("o2", "check_out", "22:30"),
  ],
});
const morningFull = (): PolicySimulationInput => ({
  workDate: day,
  requiredMinutes: 540,
  periods: [
    {
      id: 1,
      startTime: "08:00",
      endTime: "17:30",
      breakMinutes: 30,
      role: "morning",
      regularMinutes: 540,
    },
    {
      id: 2,
      startTime: "20:00",
      endTime: "01:30",
      breakMinutes: 30,
      role: "evening",
    },
  ],
  punches: [
    punch("in", "check_in", "08:00"),
    punch("b1", "break_out", "12:00"),
    punch("b2", "break_in", "12:30"),
    punch("out", "check_out", "17:30"),
  ],
  now: Date.parse(at("18:00")),
});

describe("versioned policy day calculation", () => {
  it.each([
    ["01:00", 0, 0],
    ["01:10", 10, 0],
    ["01:30", 30, 0],
    ["02:00", 30, 30],
  ] as const)("excludes only same-shift makeup on a 15:30 arrival leaving at %s", (out, excluded, extra) => {
    const input = base();
    input.punches[0] = punch("in", "check_in", "15:30");
    input.punches[3] = punch("out", "check_out", out, "2026-12-04");
    const day = calculatePolicyDay(input);
    expect(day).toMatchObject({lateMinutes: 30, earlyMinutes: 0, regularMinutes: 540,
      actualMinutes: 540 + extra, overtimeMinutes: extra});
    expect(day.periods[0]).toMatchObject({countedLateMinutes: 30, excludedMakeupMinutes: excluded,
      paidBreakMinutes: 30, extraMinutes: extra, checkOutUtc: input.punches[3].eventTimeUtc});
  });
  it("uses the new schedule when the shift was moved before check-in", () => {
    const input = base();
    Object.assign(input.periods[0], {startTime:"15:30",endTime:"01:30"});
    input.punches[0] = punch("in", "check_in", "15:30");
    input.punches[3] = punch("out", "check_out", "01:30", "2026-12-04");
    expect(calculatePolicyDay(input)).toMatchObject({lateMinutes:0,actualMinutes:570,overtimeMinutes:0});
  });
  it("never uses an evening overrun to cover morning lateness", () => {
    const input = split();
    input.punches[0] = punch("i1", "check_in", "08:30");
    input.punches[5] = punch("o2", "check_out", "23:00");
    const result = calculatePolicyDay(input);
    expect(result.lateMinutes).toBe(30);
    expect(result.periods[1]).toMatchObject({excludedMakeupMinutes:0,overtimeMinutes:30});
  });
  it("keeps paid rest-day work separate and honors normal daily grace", () => {
    const input = base();
    input.punches[0] = punch("in", "check_in", "15:05");
    input.punches[3] = punch("out", "check_out", "01:05", "2026-12-04");
    expect(calculatePolicyDay(input).periods[0]).toMatchObject({countedLateMinutes:0,excludedMakeupMinutes:0});
    input.punches[0] = punch("in", "check_in", "15:30");
    expect(calculatePolicyDay({...input,restDay:true}).periods[0]).toMatchObject({excludedMakeupMinutes:0, actualMinutes:545});
  });
  it("uses net daily hours, keeps overnight movements on the operational work date, and does not mutate inputs", () => {
    const input = base(),
      original = structuredClone(input);
    const result = calculatePolicyDay(input);
    expect(result).toMatchObject({
      requiredMinutes: 570,
      actualMinutes: 570,
      regularMinutes: 570,
      overtimeMinutes: 0,
      needsReview: false,
    });
    expect(result.periods[0]).toMatchObject({
      id: 1,
      periodId: 1,
      status: "completed",
      deductedBreakMinutes: 30,
    });
    expect(input).toEqual(original);
    expect(calculatePolicyDay(input)).toEqual(result);
  });
  it("never grants the unused ten minutes of a twenty-minute break as ordinary or overtime credit", () => {
    const input = base();
    input.punches[2] = punch("b2", "break_in", "20:20");
    const result = calculatePolicyDay(input);
    expect(result).toMatchObject({
      actualMinutes: 570,
      regularMinutes: 570,
      overtimeMinutes: 0,
      breakExcessMinutes: 0,
    });
  });
  it("records break excess separately without a second early-departure penalty or a later planned end", () => {
    const input = base();
    input.punches[2] = punch("b2", "break_in", "20:40");
    const result = calculatePolicyDay(input);
    expect(result).toMatchObject({
      actualMinutes: 560,
      breakExcessMinutes: 10,
      earlyMinutes: 0,
    });
    expect(result.periods[0].endTime).toBe("01:00");
    expect(
      result.issues.filter((issue) => issue.kind === "break_excess")[0].minutes,
    ).toBe(10);
    expect(result.issues.some((issue) => issue.kind === "early")).toBe(false);
  });
  it("applies five minutes of grace independently to each daily difference", () => {
    const input = base();
    input.punches[0] = punch("in", "check_in", "15:04");
    input.punches[2] = punch("b2", "break_in", "20:34");
    input.punches[3] = punch("out", "check_out", "00:56", "2026-12-04");
    const result = calculatePolicyDay(input);
    expect(result).toMatchObject({
      observedLateMinutes: 4,
      observedEarlyMinutes: 4,
      observedBreakExcessMinutes: 4,
      lateMinutes: 0,
      earlyMinutes: 0,
      breakExcessMinutes: 0,
    });
    expect(result.needsReview).toBe(false);
  });
  it("counts the entire difference once grace is exceeded rather than subtracting the grace", () => {
    expect(countedDifference(5, 5)).toBe(0);
    expect(countedDifference(6, 5)).toBe(6);
    const input = base();
    input.punches[0] = punch("in", "check_in", "15:05:01");
    expect(calculatePolicyDay(input).lateMinutes).toBeCloseTo(5 + 1 / 60, 5);
  });
  it("accumulates a cause across periods before applying its independent daily grace", () => {
    const input = split();
    input.punches[0] = punch("i1", "check_in", "08:03");
    input.punches[2] = punch("i2", "check_in", "17:03");
    const result = calculatePolicyDay(input);
    expect(result.lateMinutes).toBe(6);
    expect(
      result.issues
        .filter((issue) => issue.kind === "late")
        .map((issue) => issue.minutes),
    ).toEqual([3, 3]);
  });
  it("keeps morning and evening overtime under their respective period and supervisor", () => {
    const input = split();
    input.punches[1] = punch("o1", "check_out", "13:00");
    input.punches[5] = punch("o2", "check_out", "23:30");
    const result = calculatePolicyDay(input);
    expect(result).toMatchObject({ regularMinutes: 540, overtimeMinutes: 120 });
    expect(
      result.periods.map((period) => [
        period.regularMinutes,
        period.overtimeMinutes,
        period.supervisorId,
      ]),
    ).toEqual([
      [240, 60, 10],
      [300, 60, 20],
    ]);
    expect(result.cancelEveningPeriodIds).toEqual([]);
  });
  it("classifies working before the official start as overtime candidate while keeping regular start intact", () => {
    const input = base();
    input.punches[0] = punch("in", "check_in", "14:30");
    const result = calculatePolicyDay(input);
    expect(result).toMatchObject({
      actualMinutes: 600,
      regularMinutes: 570,
      overtimeMinutes: 30,
    });
    expect(result.periods[0].startTime).toBe("15:00");
  });
  it("moves the one daily break to a full morning assignment and recommends evening cancellation after checkout", () => {
    const result = calculatePolicyDay(morningFull());
    expect(result).toMatchObject({
      regularMinutes: 540,
      overtimeMinutes: 0,
      missingAttendance: false,
    });
    expect(result.periods[0].deductedBreakMinutes).toBe(30);
    expect(result.periods[1].deductedBreakMinutes).toBe(0);
    expect(result.cancelEveningPeriodIds).toEqual([2]);
  });
  it("keeps existing approved evening overtime after the full morning has met all ordinary hours", () => {
    const input = morningFull();
    input.approvedOvertimePeriodIds = [2];
    const result = calculatePolicyDay(input);
    expect(result.cancelEveningPeriodIds).toEqual([]);
    expect(result.periods.find((period) => period.id === 2)).toMatchObject({
      regularQuotaMinutes: 0,
      regularMinutes: 0,
      isTakeoverBackup: true,
      takeoverState: "released_with_remaining",
    });
  });
  it("cancels evening for nineteen remaining minutes but keeps the early-departure difference", () => {
    const input = morningFull();
    input.punches[3] = punch("out", "check_out", "17:11");
    const result = calculatePolicyDay(input);
    expect(result.regularMinutes).toBe(521);
    expect(result.earlyMinutes).toBe(19);
    expect(result.cancelEveningPeriodIds).toEqual([2]);
  });
  it("does not extend the less-than-twenty rule to exactly twenty remaining minutes", () => {
    const input = morningFull();
    input.punches[3] = punch("out", "check_out", "17:10");
    expect(calculatePolicyDay(input).cancelEveningPeriodIds).toEqual([]);
  });
  it("evaluates cancellation from a real morning checkout even when a delayed cycle runs after the evening end", () => {
    const input = morningFull();
    delete input.now;
    const result = calculatePolicyDay(input);
    expect(result.cancelEveningPeriodIds).toEqual([2]);
    expect(result.missingAttendance).toBe(false);
    expect(
      result.issues.some(
        (issue) =>
          issue.kind === "possible_absence" ||
          (issue.periodId === 2 && issue.kind === "missing_punch"),
      ),
    ).toBe(false);
  });
  it("never treats break-out as morning checkout or cancels evening from an unfinished period", () => {
    const input = morningFull();
    input.punches = input.punches.filter(
      (event) => event.eventType !== "check_out",
    );
    const result = calculatePolicyDay(input);
    expect(result.cancelEveningPeriodIds).toEqual([]);
    expect(result.actualMinutes).toBeNull();
  });
  it("excludes an approved whole day without creating an absence", () => {
    const input = split();
    input.fullDayLeave = true;
    input.punches = [];
    expect(calculatePolicyDay(input)).toMatchObject({
      requiredMinutes: 0,
      actualMinutes: 0,
      missingAttendance: false,
      needsReview: false,
    });
  });
  it("excludes only the requested period and leaves the other shift required", () => {
    const input = split();
    input.leavePeriodIds = [2];
    input.punches = input.punches.slice(0, 2);
    const result = calculatePolicyDay(input);
    expect(result).toMatchObject({
      requiredMinutes: 240,
      actualMinutes: 240,
      regularMinutes: 240,
      missingAttendance: false,
    });
    expect(result.periods[1].excluded).toBe(true);
  });
  it("does not invent a morning break when a whole-evening exemption leaves only four required morning hours", () => {
    const input = split();
    input.baseRequiredMinutes = 540;
    input.requiredMinutes = 240;
    input.periods = [input.periods[0]];
    input.punches = input.punches.slice(0, 2);
    const result = calculatePolicyDay(input);
    expect(result).toMatchObject({
      actualMinutes: 240,
      regularMinutes: 240,
      overtimeMinutes: 0,
      needsReview: false,
    });
    expect(result.periods[0].deductedBreakMinutes).toBe(0);
  });
  it("keeps rest-day work as overtime candidates without changing the rest-day classification", () => {
    const input = split();
    input.restDay = true;
    input.periods = [input.periods[0]];
    input.punches = input.punches.slice(0, 2);
    expect(calculatePolicyDay(input)).toMatchObject({
      requiredMinutes: 0,
      actualMinutes: 240,
      regularMinutes: 0,
      overtimeMinutes: 240,
    });
    expect(input.restDay).toBe(true);
  });
  it("creates a possible-absence review only after a complete missing day and never a final absence", () => {
    const input = base();
    input.punches = [];
    const result = calculatePolicyDay(input);
    expect(result.actualMinutes).toBeNull();
    expect(result.issues.map((issue) => issue.kind)).toEqual([
      "possible_absence",
    ]);
    expect(result.missingAttendance).toBe(true);
  });
  it("does not invent missing attendance for an ongoing day or report a future planned day as zero actual work", () => {
    const input = base();
    input.punches = [];
    input.now = Date.parse(at("16:00"));
    expect(calculatePolicyDay(input)).toMatchObject({
      actualMinutes: null,
      missingAttendance: false,
      needsReview: false,
    });
  });
  it("keeps a missing final checkout pending and never uses a break return as final checkout", () => {
    const input = base();
    input.punches = input.punches.slice(0, 3);
    const result = calculatePolicyDay(input);
    expect(result.actualMinutes).toBeNull();
    expect(result.issues.some((issue) => issue.kind === "missing_punch")).toBe(
      true,
    );
    expect(result.periods[0].checkOutUtc).toBeNull();
  });
  it("does not turn a partial or unavailable biometric source into possible absence", () => {
    const input = base();
    input.punches = [];
    input.biometricComplete = false;
    const result = calculatePolicyDay(input);
    expect(result.actualMinutes).toBeNull();
    expect(
      result.issues.some((issue) => issue.kind === "possible_absence"),
    ).toBe(false);
    expect(
      result.issues.some(
        (issue) => issue.code === "attendance_source_unavailable",
      ),
    ).toBe(true);
  });
  it("preserves a cross-day ambiguity passed by the week matcher", () => {
    const input = base();
    input.reviewPeriodIds = [1];
    const result = calculatePolicyDay(input);
    expect(result.actualMinutes).toBeNull();
    expect(result.periods[0]).toMatchObject({
      status: "needs_review",
      actualMinutes: null,
    });
    expect(
      result.issues.some((issue) => issue.code === "ambiguous_assignment"),
    ).toBe(true);
  });
  it("rejects conflicting repetitions of an immutable event ID while ignoring identical repetitions", () => {
    const input = base();
    input.punches.push({ ...input.punches[0] });
    expect(calculatePolicyDay(input).actualMinutes).toBe(570);
    input.punches.push(punch("in", "check_in", "15:01"));
    expect(calculatePolicyDay(input).actualMinutes).toBeNull();
  });
  it("does not use mismatched recorded and raw times without an approved administrative correction", () => {
    const input = base();
    input.records = [
      {
        id: 3,
        checkInTime: at("14:55"),
        checkOutTime: at("01:00", "2026-12-04"),
      },
    ];
    expect(calculatePolicyDay(input).actualMinutes).toBeNull();
    input.records[0].policyCorrected = true;
    expect(calculatePolicyDay(input)).toMatchObject({
      actualMinutes: 575,
      regularMinutes: 570,
      overtimeMinutes: 5,
    });
  });
  it("validates real calendar dates and uniquely identified periods", () => {
    expect(
      policySimulationSchema.safeParse({ ...base(), workDate: "2026-02-30" })
        .success,
    ).toBe(false);
    expect(
      policySimulationSchema.safeParse({
        ...base(),
        periods: [base().periods[0], base().periods[0]],
      }).success,
    ).toBe(false);
  });
  it("keeps a break outside corrected attendance pending instead of silently dropping its review", () => {
    const input = base();
    input.records = [
      {
        id: 8,
        checkInTime: at("20:10"),
        checkOutTime: at("01:00", "2026-12-04"),
        policyCorrected: true,
      },
    ];
    const result = calculatePolicyDay(input);
    expect(result.actualMinutes).toBeNull();
    expect(result.needsReview).toBe(true);
    expect(
      result.issues.some((issue) => issue.code === "break_outside_attendance"),
    ).toBe(true);
  });
  it("does not reinterpret conflicting duplicate check-ins as a full-day absence", () => {
    const input = base();
    input.punches.push(punch("other-in", "check_in", "15:01"));
    const result = calculatePolicyDay(input);
    expect(result.actualMinutes).toBeNull();
    expect(
      result.issues.some((issue) => issue.kind === "possible_absence"),
    ).toBe(false);
    expect(result.needsReview).toBe(true);
  });
});

describe("break interpretation retains original evidence", () => {
  const inspect = (
    events: {
      id: string;
      eventType: "break_out" | "break_in";
      eventTimeUtc: string;
    }[],
  ) =>
    reconcilePolicyBreaks({
      punches: events,
      expectedMinutes: DEFAULT_POLICY_RULES.breakMinutes,
      checkInUtc: at("15:00"),
      checkOutUtc: at("01:00", "2026-12-04"),
    });
  it.each(["break_out", "break_in"] as const)(
    "interprets two identical %s movements as out then in",
    (eventType) => {
      const events = [
          { id: "a", eventType, eventTimeUtc: at("20:00") },
          { id: "b", eventType, eventTimeUtc: at("20:40") },
        ],
        original = structuredClone(events);
      const result = inspect(events);
      expect(result).toMatchObject({
        observedMinutes: 40,
        deductedMinutes: 40,
        excessMinutes: 10,
      });
      expect(result.intervals[0]).toMatchObject({
        outSourceId: "a",
        inSourceId: "b",
        interpreted: true,
      });
      expect(result.issues).toContain(
        eventType === "break_out"
          ? "duplicate_break_out_corrected"
          : "duplicate_break_in_corrected",
      );
      expect(events).toEqual(original);
    },
  );
  it("assumes thirty minutes when both movements are missing, with no invented source IDs", () => {
    const result = inspect([]);
    expect(result.deductedMinutes).toBe(30);
    expect(result.issues).toContain("missing_break_movements");
    expect(result.intervals[0]).toMatchObject({
      outSourceId: null,
      inSourceId: null,
    });
  });
  it.each(["break_out", "break_in"] as const)(
    "infers the missing half for one %s",
    (eventType) => {
      const result = inspect([
        { id: "a", eventType, eventTimeUtc: at("20:30") },
      ]);
      expect(result.deductedMinutes).toBe(30);
      expect(result.issues).toContain("incomplete_break_movements");
      expect(result.intervals[0].inUtc).toBe(
        eventType === "break_out" ? at("21:00") : at("20:30"),
      );
    },
  );
});
