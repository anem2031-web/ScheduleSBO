import { beforeEach, describe, expect, it, vi } from "vitest";
import { getTableName } from "drizzle-orm";
import { DEFAULT_POLICY_RULES } from "../../../shared/work-policy";
import { operationalDayBounds } from "../../../shared/operational-day";
import { evaluateWorkersForRange } from "./policy-evaluation";

const mocks = vi.hoisted(() => ({
  tables: {} as Record<string, any[]>,
  records: [] as any[],
  evidence: {} as any,
  hours: new Map<string, number>(),
  restDays: new Map<string, number | null>(),
  breaks: new Map<string, number | null>(),
  hoursLookup: vi.fn(),
  writes: vi.fn(),
}));
vi.mock("../../shared/db", () => ({
  getDb: async () => ({
    select: () => {
      let rows: any[] = [];
      const query: any = {
        then: (resolve: any) => Promise.resolve(rows).then(resolve),
      };
      query.from = (table: any) => {
        rows = mocks.tables[getTableName(table)] ?? [];
        return query;
      };
      for (const method of ["where", "innerJoin", "leftJoin", "orderBy", "limit"])
        query[method] = () => query;
      return query;
    },
    insert: mocks.writes,
    update: mocks.writes,
  }),
}));
vi.mock("../attendance/attendance.read-model", () => ({
  listAttendanceForWorkers: async () => mocks.records,
  readShiftsBiometricEvidence: async () => mocks.evidence,
}));
vi.mock("../leaves/approved-absence", () => ({
  approvedAbsencesForWorkers: async () => new Map(),
}));
vi.mock("./policy-storage", () => ({
  getPolicyForDate: async (date: string) => ({
    id: 1,
    name: "السياسة",
    effectiveFrom: "2026-12-01",
    engineVersion: "wardia-policy-v1",
    rules: {
      breakMinutes: 30,
      lateGraceMinutes: 5,
      earlyGraceMinutes: 5,
      breakGraceMinutes: 5,
      eveningCancellationRemainingMinutes: 20,
    },
    createdBy: 1,
    createdAt: new Date("2026-12-01T00:00:00Z"),
    reason: "تفعيل",
  }),
  getWorkerSettingsByDate: async (_db: unknown, defaults: {
    workerId: number;
    requiredMinutes: number;
    weeklyRestDay: number | null;
    breakMinutes: number | null;
  }[], dates: string[]) => new Map(defaults.map((row) => {
    mocks.hoursLookup(row.workerId, dates, row.requiredMinutes);
    return [row.workerId, {
      required: new Map(dates.map((day) => [day, mocks.hours.get(day) ?? row.requiredMinutes])),
      restDays: new Map(dates.map((day) => [day, mocks.restDays.has(day) ? mocks.restDays.get(day) : row.weeklyRestDay])),
      breakOverrides: new Map(dates.map((day) => [day, mocks.breaks.has(day) ? mocks.breaks.get(day) : row.breakMinutes])),
    }];
  })),
}));

const day = "2026-12-03";
const period = (
  id: number,
  workDate: string,
  startTime: string,
  endTime: string,
  plannedMinutes: number,
  breakMinutes = 30,
) => ({
  id,
  workerId: 12,
  periodId: 1,
  workDate: new Date(`${workDate}T00:00:00Z`),
  startTime,
  endTime,
  plannedMinutes,
  breakMinutes,
  status: "planned",
  supervisorId: id === 2 ? 6 : 5,
});
const punch = (id: string, time: string, eventType: string) => ({
  id,
  employeeId: "1012",
  pin: "1012",
  nameAr: "عامل",
  nameEn: "WORKER",
  nameUr: "WORKER",
  deviceName: "الجهاز",
  eventType,
  eventTimeUtc: new Date(time).toISOString(),
});
const morningPunches = (workDate = day, prefix = "a") => [
  punch(`${prefix}-in`, `${workDate}T07:00:00+03:00`, "check_in"),
  punch(`${prefix}-break-out`, `${workDate}T13:00:00+03:00`, "break_out"),
  punch(`${prefix}-break-in`, `${workDate}T13:30:00+03:00`, "break_in"),
  punch(`${prefix}-out`, `${workDate}T16:30:00+03:00`, "check_out"),
];
const closed = (workDate = day) =>
  operationalDayBounds(workDate).endExclusive.getTime();

beforeEach(() => {
  mocks.tables = {
    workers: [{ id: 12, employeeId: "1012", nameAr: "عامل" }],
    worker_schedule_settings: [
      { workerId: 12, requiredHoursPerDay: "9", weeklyRestDay: 5 },
    ],
    shift_assignments: [
      period(1, day, "07:00", "16:30", 540),
      period(2, day, "18:00", "23:30", 300),
    ],
    worker_calendar: [],
    attendance_corrections: [],
  };
  mocks.records = [];
  mocks.evidence = {
    state: "ready",
    items: morningPunches(),
    linkedEmployeeIds: ["1012"],
  };
  mocks.hours = new Map([[day, 540]]);
  mocks.restDays = new Map();
  mocks.breaks = new Map();
  mocks.hoursLookup.mockClear();
  mocks.writes.mockClear();
});

describe("Policy read-model integration preserves evidence, decisions and effective dates", () => {
  it("uses the assigned center at checkout and recalculates when the closure is removed", async () => {
    mocks.tables.shift_assignments = [{...period(1,day,"07:00","17:00",570),status:"confirmed",costCenterId:4}];
    const read = async () => (await evaluateWorkersForRange([12],day,day,closed())).get(12)!.get(day)!.result;
    mocks.tables.center_early_closures = [{workDate:day,centerId:5,closureTime:"16:30:00"}];
    expect((await read()).earlyMinutes).toBe(30);
    mocks.tables.center_early_closures[0].centerId=4;
    expect((await read()).periods[0]).toMatchObject({closureMinutes:30,earlyMinutes:0});
    mocks.tables.center_early_closures[0].closureTime=null;
    expect((await read()).earlyMinutes).toBe(30);
  });
  it("proposes work only after approval and a complete linked scan, and removes it on a late break pair", async () => {
    mocks.tables.shift_assignments = [period(1,day,"07:00","16:30",540)];
    mocks.evidence.items = morningPunches().filter(p => p.eventType.startsWith("check_"));
    const readPeriod = async () => (await evaluateWorkersForRange([12],day,day,closed())).get(12)!.get(day)!.result.periods[0];
    expect((await readPeriod()).breakWorkCandidateMinutes).toBe(0);
    mocks.tables.shift_assignments[0].status = "confirmed";
    expect(await readPeriod()).toMatchObject({breakWorkCandidateMinutes:30,paidBreakMinutes:30,
      breakWorkEvidenceIds:["a-in","a-out"],actualMinutes:540,status:"completed",supervisorId:5});
    mocks.evidence.linkedEmployeeIds = [];
    expect((await readPeriod()).breakWorkCandidateMinutes).toBe(0);
    mocks.evidence.linkedEmployeeIds = ["1012"];
    mocks.evidence.items = morningPunches();
    expect(await readPeriod()).toMatchObject({breakWorkCandidateMinutes:0,paidBreakMinutes:30,actualMinutes:540});
    expect(mocks.writes).not.toHaveBeenCalled();
  });
  it("uses the stored net target for ten gross hours with a worker-specific 45-minute break without subtracting it twice", async () => {
    mocks.tables.worker_schedule_settings[0] = {
      workerId: 12,
      requiredHoursPerDay: "9.25",
      weeklyRestDay: null,
      hoursIncludeBreak: true,
      breakMinutes: 45,
    };
    mocks.hours.set(day, 555);
    mocks.tables.shift_assignments = [
      period(1, day, "07:00", "17:00", 555, 45),
      period(2, day, "18:00", "23:45", 300, 45),
    ];
    mocks.evidence.items = [
      punch("in", `${day}T07:00:00+03:00`, "check_in"),
      punch("bo", `${day}T13:00:00+03:00`, "break_out"),
      punch("bi", `${day}T13:45:00+03:00`, "break_in"),
      punch("out", `${day}T17:00:00+03:00`, "check_out"),
    ];
    const evaluation = (await evaluateWorkersForRange([12], day, day, closed()))
      .get(12)!
      .get(day)!;
    expect(evaluation.input).toMatchObject({
      requiredMinutes: 555,
      baseRequiredMinutes: 555,
      rules: { breakMinutes: 45 },
    });
    expect(evaluation.result).toMatchObject({
      requiredMinutes: 555,
      actualMinutes: 555,
      regularMinutes: 555,
      overtimeMinutes: 0,
      cancelEveningPeriodIds: [2],
      missingAttendance: false,
    });
    expect(evaluation.result.periods[0]).toMatchObject({
      deductedBreakMinutes: 45,
      expectedBreakMinutes: 45,
    });
    expect(evaluation.result.periods[1]).toMatchObject({
      isTakeoverBackup: true,
      expectedBreakMinutes: 0,
    });
  });

  it("keeps ten net hours when the checkbox is off and inherits the policy's 30-minute break", async () => {
    mocks.tables.worker_schedule_settings[0] = {
      workerId: 12,
      requiredHoursPerDay: "10",
      weeklyRestDay: null,
      hoursIncludeBreak: false,
      breakMinutes: null,
    };
    mocks.hours.set(day, 600);
    mocks.tables.shift_assignments = [
      period(1, day, "07:00", "17:30", 600, 30),
    ];
    mocks.evidence.items = [
      ...morningPunches().slice(0, 3),
      punch("out", `${day}T17:30:00+03:00`, "check_out"),
    ];
    const evaluation = (await evaluateWorkersForRange([12], day, day, closed()))
      .get(12)!
      .get(day)!;
    expect(evaluation.input.rules!.breakMinutes).toBe(30);
    expect(evaluation.result).toMatchObject({
      requiredMinutes: 600,
      actualMinutes: 600,
      regularMinutes: 600,
      overtimeMinutes: 0,
    });
  });

  it("applies a dated 45-minute worker break only from its effective day and preserves the old explicit null inheritance", async () => {
    const next = "2026-12-04";
    mocks.tables.worker_schedule_settings[0] = {
      workerId: 12,
      requiredHoursPerDay: "9.25",
      weeklyRestDay: null,
      hoursIncludeBreak: true,
      breakMinutes: 45,
    };
    mocks.hours = new Map([
      [day, 540],
      [next, 555],
    ]);
    mocks.breaks = new Map([
      [day, null],
      [next, 45],
    ]);
    mocks.tables.shift_assignments = [
      period(1, day, "07:00", "16:30", 540, 30),
      period(3, next, "07:00", "17:00", 555, 45),
    ];
    mocks.evidence.items = [
      ...morningPunches(day),
      punch("next-in", `${next}T07:00:00+03:00`, "check_in"),
      punch("next-bo", `${next}T13:00:00+03:00`, "break_out"),
      punch("next-bi", `${next}T13:45:00+03:00`, "break_in"),
      punch("next-out", `${next}T17:00:00+03:00`, "check_out"),
    ];
    const evaluations = (
      await evaluateWorkersForRange([12], day, next, closed(next))
    ).get(12)!;
    expect(evaluations.get(day)!.input.rules!.breakMinutes).toBe(30);
    expect(evaluations.get(day)!.result).toMatchObject({
      requiredMinutes: 540,
      actualMinutes: 540,
      overtimeMinutes: 0,
    });
    expect(evaluations.get(next)!.input.rules!.breakMinutes).toBe(45);
    expect(evaluations.get(next)!.result).toMatchObject({
      requiredMinutes: 555,
      actualMinutes: 555,
      overtimeMinutes: 0,
    });
  });

  it("produces a qualified morning cancellation but never writes or sends from a read", async () => {
    const evaluations = await evaluateWorkersForRange([12], day, day, closed());
    const result = evaluations.get(12)!.get(day)!.result;
    expect(result.cancelEveningPeriodIds).toEqual([2]);
    expect(result.regularMinutes).toBe(540);
    expect(mocks.writes).not.toHaveBeenCalled();
  });

  it("retains a stray original punch outside every shift and blocks evening cancellation", async () => {
    mocks.evidence.items.push(
      punch("unmatched-entry", "2026-12-04T01:00:00+03:00", "check_in"),
    );
    const evaluation = (await evaluateWorkersForRange([12], day, day, closed()))
      .get(12)!
      .get(day)!;
    expect(
      evaluation.input.punches.some((row) => row.id === "unmatched-entry"),
    ).toBe(true);
    expect(evaluation.result.cancelEveningPeriodIds).toEqual([]);
    expect(evaluation.result.actualMinutes).toBeNull();
    expect(
      evaluation.result.issues.some(
        (row) => row.code === "unmatched_movements",
      ),
    ).toBe(true);
  });

  it("holds a new attendance proof that conflicts with official absence and does not cancel an evening", async () => {
    mocks.records = [
      {
        id: 77,
        workerId: 12,
        attendanceDate: new Date(`${day}T00:00:00Z`),
        checkInTime: null,
        checkOutTime: null,
        status: "absent",
      },
    ];
    const result = (await evaluateWorkersForRange([12], day, day, closed()))
      .get(12)!
      .get(day)!.result;
    expect(
      result.issues.some((row) => row.code === "official_absence_conflict"),
    ).toBe(true);
    expect(result.actualMinutes).toBeNull();
    expect(result.missingAttendance).toBe(true);
    expect(result.cancelEveningPeriodIds).toEqual([]);
  });

  it("distinguishes an unavailable biometric source from a verified absence candidate", async () => {
    mocks.evidence = { state: "unavailable", items: [], linkedEmployeeIds: [] };
    const unavailable = (
      await evaluateWorkersForRange([12], day, day, closed())
    )
      .get(12)!
      .get(day)!.result;
    expect(unavailable.actualMinutes).toBeNull();
    expect(
      unavailable.issues.some((issue) => issue.kind === "possible_absence"),
    ).toBe(false);
    mocks.evidence = { state: "ready", items: [], linkedEmployeeIds: ["1012"] };
    const empty = (await evaluateWorkersForRange([12], day, day, closed()))
      .get(12)!
      .get(day)!.result;
    expect(
      empty.issues.some((issue) => issue.kind === "possible_absence"),
    ).toBe(true);
    expect(empty.actualMinutes).toBeNull();
  });

  it("does not reinterpret yesterday using the new hours currently displayed on the worker card", async () => {
    const next = "2026-12-04";
    mocks.tables.worker_schedule_settings[0].requiredHoursPerDay = "8";
    mocks.tables.worker_schedule_settings[0].weeklyRestDay = null;
    mocks.tables.shift_assignments = [
      period(1, day, "07:00", "16:30", 540),
      period(3, next, "07:00", "16:30", 540),
    ];
    mocks.hours = new Map([
      [day, 540],
      [next, 480],
    ]);
    mocks.evidence.items = [
      ...morningPunches(day),
      ...morningPunches(next, "b"),
    ];
    const result = (
      await evaluateWorkersForRange([12], day, next, closed(next))
    ).get(12)!;
    expect(result.get(day)!.result.requiredMinutes).toBe(540);
    expect(result.get(day)!.result.regularMinutes).toBe(540);
    expect(result.get(day)!.result.overtimeMinutes).toBe(0);
    expect(result.get(next)!.result.requiredMinutes).toBe(480);
    expect(result.get(next)!.result.regularMinutes).toBe(480);
    expect(result.get(next)!.result.overtimeMinutes).toBe(60);
    expect(mocks.hoursLookup).toHaveBeenCalledWith(12, [day, next], 480);
  });

  it("keeps the previous usual rest weekday when a future card setting already shows a different weekday", async () => {
    const oldFriday = "2026-12-04";
    mocks.tables.worker_schedule_settings[0].weeklyRestDay = 1;
    mocks.tables.shift_assignments = [
      period(1, oldFriday, "07:00", "16:30", 540),
    ];
    mocks.hours.set(oldFriday, 540);
    mocks.restDays.set(oldFriday, 5);
    mocks.evidence.items = morningPunches(oldFriday);
    const result = (
      await evaluateWorkersForRange(
        [12],
        oldFriday,
        oldFriday,
        closed(oldFriday),
      )
    )
      .get(12)!
      .get(oldFriday)!.result;
    expect(result.requiredMinutes).toBe(0);
    expect(result.regularMinutes).toBe(0);
    expect(result.overtimeMinutes).toBe(540);
  });

  it("does not reuse a 04:20 early entry on the previous operational day when it belongs to the next 04:30 shift", async () => {
    const next = "2026-12-04";
    mocks.tables.worker_schedule_settings[0].weeklyRestDay = null;
    mocks.tables.shift_assignments = [
      period(1, day, "17:00", "01:00", 450),
      period(3, next, "04:30", "14:00", 540),
    ];
    mocks.hours.set(next, 540);
    mocks.evidence.items = [
      punch("next-early", `${next}T04:20:00+03:00`, "check_in"),
      punch("next-out", `${next}T14:00:00+03:00`, "check_out"),
    ];
    const results = (
      await evaluateWorkersForRange([12], day, next, closed(next))
    ).get(12)!;
    expect(
      results.get(day)!.input.punches.some((row) => row.id === "next-early"),
    ).toBe(false);
    expect(
      results.get(next)!.input.punches.some((row) => row.id === "next-early"),
    ).toBe(true);
    expect(
      [...results.values()]
        .flatMap((row) => row.input.punches)
        .filter((row) => row.id === "next-early"),
    ).toHaveLength(1);
  });
});

it("uses the supplied Shifts evidence even when the external reader would produce different movements", async () => {
  const evidence = { ...mocks.evidence };
  mocks.evidence = { state: "unavailable", items: [], linkedEmployeeIds: [] };
  const result = await evaluateWorkersForRange([12], day, day, closed(), undefined, {
    records: [], biometric: evidence, attendanceAvailable: true,
  });
  expect(result.get(12)!.get(day)!.input.punches).toHaveLength(4);
});
