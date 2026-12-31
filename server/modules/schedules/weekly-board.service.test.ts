import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getTableName } from "drizzle-orm";
import { shiftDaySnapshot } from "../../../shared/shift-day-snapshot";
import { addCalendarDays } from "../../../shared/weekly-schedule";
import { temporaryPunchEdit } from "./punch-edit-window";
import {
  DEFAULT_POLICY_RULES,
  deriveMorningTakeover,
} from "../../../shared/work-policy";
import {
  matchShiftAttendance,
  type ObservedPunch,
} from "../shifts/shift-attendance.rules";
import { calculatePolicyDay } from "../policies/policy-engine";
import { syncScheduleExcess } from "../overtime/schedule-excess";
vi.mock("../overtime/schedule-excess", () => ({
  syncScheduleExcess: vi.fn(async () => {}),
}));
const mocks = vi.hoisted(() => ({
  evidence: vi.fn(),
  attendance: vi.fn(),
  corrections: vi.fn(),
  swapCalendar: vi.fn(),
  getDb: vi.fn(),
  policy: vi.fn(),
  hours: vi.fn(),
  rest: vi.fn(),
  breaks: vi.fn(),
  allowances: vi.fn(),
  queue: vi.fn(),
}));
vi.mock("../attendance/attendance.read-model", () => ({readShiftsBiometricEvidence:mocks.evidence}));
vi.mock("../policies/break-plans", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../policies/break-plans")>();
  return {...actual, readBreakBook: async () => actual.breakBook(mocks.allowances()??[], [], [], true)};
});
vi.mock("../../shared/db", () => ({ getDb: mocks.getDb }));
// These scripted transaction tests cover the legacy schema fallback.
// bulk-save.integration.test exercises the combined read with real MySQL.
vi.mock("./edit-snapshot", () => ({ readEditSnapshot: async () => undefined }));
vi.mock("../policies/policy-rest", () => ({ swapPlannedRest: mocks.swapCalendar }));
vi.mock("../policies/policy-storage", () => ({
  getPolicyForDate: mocks.policy,
  getWorkerSettingsByDate: async (_db:unknown, profiles: {workerId:number;requiredMinutes:number;weeklyRestDay:number|null;breakMinutes:number|null}[], dates:string[]) =>
    new Map(await Promise.all(profiles.map(async p=>[p.workerId,{
      required:await mocks.hours(p.workerId, dates, p.requiredMinutes),
      restDays:await mocks.rest(p.workerId, dates, p.weeklyRestDay),
      breakOverrides:await mocks.breaks(p.workerId, dates, p.breakMinutes)
    }] as const))),
  policyContentHash: (value: unknown) => JSON.stringify(value),
  queuePolicyAction: mocks.queue,
}));
vi.mock("../overtime/approved-overtime", () => ({
  approvedOvertimeForWorkers: async () => new Map(),
}));
vi.mock("../leaves/approved-absence", () => ({
  approvedAbsencesForWorkers: async () => new Map(),
  approvedAbsenceForRange: async () => ({
    permissions: [],
    excusedMinutesByDate: new Map(),
  }),
  permissionOverlapMinutes: () => 0,
  validateApprovedPermissionOverlap: async () => {},
}));
import { getWeeklyBoard, saveWeeklyCells, swapWeeklyRest } from "./weekly-board.service";

function query(rows: unknown[]) {
  const chain: any = {
    from: () => chain,
    where: () => chain,
    innerJoin: () => chain,
    leftJoin: () => chain,
    orderBy: () => chain,
    for: () => Promise.resolve(rows),
    then: (resolve: any, reject: any) =>
      Promise.resolve(rows).then(resolve, reject),
  };
  return chain;
}
function transactionFixture(results: unknown[][]) {
  if (results.length >= 4)
    results.splice(
      4,
      0,
      [{ id: 1, code: "MAIN", nameAr: "المركز", isActive: true }],
      [{ id: 11, code: "SITE", nameAr: "الموقع", isActive: true }],
      [{ id: 1, code: "DEPT", nameAr: "القسم", isActive: true }],
      [
        {
          id: 21,
          code: "JOB",
          titleAr: "عامل",
          departmentId: 1,
          isActive: true,
          effectiveFrom: "2020-01-01",
          effectiveTo: null,
        },
      ],
      [{ branchId: 1, locationId: 11 }],
      [{ locationId: 11, departmentId: 1 }],
    );
  const tx = {
    select: vi.fn((fields?: { time?: unknown; correctionId?: unknown; stoppedOn?:unknown }) =>
      query(fields?.stoppedOn ? [] : fields?.time ? mocks.attendance() ?? [] :
        fields?.correctionId ? mocks.corrections() ?? [] : results.shift() ?? [])),
    insert: vi.fn(),
    update: vi.fn(),
  };
  const rollback = vi.fn();
  const db = {
    transaction: vi.fn(async (work: (t: typeof tx) => Promise<unknown>) => {
      try {
        return await work(tx);
      } catch (err) {
        rollback();
        throw err;
      }
    }),
  };
  mocks.getDb.mockResolvedValue(db);
  return { tx, db, rollback };
}
const worker = {
  id: 7,
  employeeId: "QA7",
  isActive: true,
  status: "active",
  departmentId: 1,
  locationId: 11,
  jobTitleId: 21,
};
const owner = { id: 12, role: "supervisor", isActive: true };
const link = {
  workerId: 7,
  supervisorId: 12,
  effectiveFrom: "2026-01-01",
  effectiveTo: null,
};
const settings = {
  workerId: 7,
  weeklyRestDay: 6,
  branch: "1",
  requiredHoursPerDay: "9",
  maxDailyHours: "12",
  allowedShifts: null,
};

describe("scoped direct weekly scheduling", () => {
  afterEach(() => vi.useRealTimers());
  beforeEach(() => {
    vi.resetAllMocks();
    vi.useFakeTimers().setSystemTime(new Date("2026-10-17T10:00:00Z"));
    mocks.policy.mockResolvedValue(null);
    mocks.breaks.mockImplementation(
      async (_id: number, dates: string[], fallback: number | null) =>
        new Map(dates.map((day) => [day, fallback])),
    );
    mocks.rest.mockImplementation(
      async (_id: number, dates: string[], fallback: number | null) =>
        new Map(dates.map((day) => [day, fallback])),
    );
    mocks.hours.mockImplementation(
      async (_id: number, dates: string[], fallback: number) =>
        new Map(dates.map((day) => [day, fallback])),
    );
  });
  it("rejects unsupported writers before reaching the database", async () => {
    await expect(
      saveWeeklyCells(
        { id: 2, role: "modifier", permissions: ["schedule:read"] },
        {
          weekStart: "2026-10-18",
          supervisorId: 12,
          changes: [{ workerId: 7, workDate: "2026-10-18", intervals: [] }],
        },
      ),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(mocks.getDb).not.toHaveBeenCalled();
  });
  it("rejects malformed dates and duplicate cells before any transaction", async () => {
    const actor = { id: 12, role: "supervisor" },
      cell = { workerId: 7, workDate: "2026-10-18", intervals: [] };
    await expect(
      saveWeeklyCells(actor, { weekStart: "2026-10-17", changes: [cell] }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      saveWeeklyCells(actor, {
        weekStart: "2026-10-18",
        changes: [cell, cell],
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(mocks.getDb).not.toHaveBeenCalled();
  });
  it("a supervisor cannot spoof another supervisor or edit an expired worker link", async () => {
    const { tx, rollback } = transactionFixture([
      [worker],
      [owner],
      [{ ...link, effectiveTo: "2026-10-17" }],
    ]);
    await expect(
      saveWeeklyCells(
        { id: 12, role: "supervisor" },
        {
          weekStart: "2026-10-18",
          supervisorId: 99,
          changes: [
            {
              workerId: 7,
              workDate: "2026-10-18",
              intervals: [{ startTime: "06:00", endTime: "10:00" }],
            },
          ],
        },
      ),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(tx.insert).not.toHaveBeenCalled();
    expect(tx.update).not.toHaveBeenCalled();
    expect(rollback).toHaveBeenCalledOnce();
  });
  it("rejects overlap with another supervisor including the previous overnight shift before all writes", async () => {
    const existing = {
      id: 55,
      workerId: 7,
      supervisorId: 99,
      workDate: "2026-10-17",
      startTime: "22:00:00",
      endTime: "07:00:00",
      crossesMidnight: true,
      plannedMinutes: 540,
      status: "planned",
    };
    const { tx, rollback } = transactionFixture([
      [worker],
      [owner],
      [link],
      [settings],
      [],
      [existing],
      [],
    ]);
    await expect(
      saveWeeklyCells(
        { id: 12, role: "supervisor" },
        {
          weekStart: "2026-10-18",
          changes: [
            {
              workerId: 7,
              workDate: "2026-10-19",
              intervals: [{ startTime: "08:00", endTime: "10:00" }],
            },
            {
              workerId: 7,
              workDate: "2026-10-18",
              intervals: [{ startTime: "06:00", endTime: "10:00" }],
            },
          ],
        },
      ),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(tx.insert).not.toHaveBeenCalled();
    expect(tx.update).not.toHaveBeenCalled();
    expect(rollback).toHaveBeenCalledOnce();
  });
  it("blocks changing completed work and working on the weekly rest day", async () => {
    const fixture = transactionFixture([
      [worker],
      [owner],
      [link],
      [settings],
      [],
      [],
      [],
    ]);
    await expect(
      saveWeeklyCells(
        { id: 12, role: "supervisor" },
        {
          weekStart: "2026-10-18",
          changes: [
            {
              workerId: 7,
              workDate: "2026-10-24",
              intervals: [{ startTime: "06:00", endTime: "10:00" }],
            },
          ],
        },
      ),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(fixture.tx.insert).not.toHaveBeenCalled();
    transactionFixture([
      [worker],
      [owner],
      [link],
      [settings],
      [],
      [
        {
          id: 1,
          workerId: 7,
          supervisorId: 12,
          workDate: "2026-10-18",
          startTime: "06:00:00",
          endTime: "10:00:00",
          crossesMidnight: false,
          plannedMinutes: 240,
          status: "completed",
        },
      ],
    ]);
    await expect(
      saveWeeklyCells(
        { id: 12, role: "supervisor" },
        {
          weekStart: "2026-10-18",
          changes: [{ workerId: 7, workDate: "2026-10-18", intervals: [] }],
        },
      ),
    ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
  });
  it("rejects a destination outside a linked supervisor's centers before changing any records", async () => {
    const { tx, rollback } = transactionFixture([
      [worker],
      [owner],
      [link],
      [settings],
      [],
      [],
    ]);
    await expect(
      saveWeeklyCells(
        { id: 12, role: "supervisor", accessScope: { costCenterIds: [2] } },
        {
          weekStart: "2026-10-18",
          changes: [
            {
              workerId: 7,
              workDate: "2026-10-18",
              intervals: [{ startTime: "06:00", endTime: "10:00" }],
            },
          ],
        },
      ),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(tx.insert).not.toHaveBeenCalled();
    expect(tx.update).not.toHaveBeenCalled();
    expect(rollback).toHaveBeenCalledOnce();
  });
  it("commits assignments, shared-worker notifications, balances and audit in one transaction", async () => {
    const template = {
      id: 4,
      code: "MORNING",
      startTime: "06:00:00",
      endTime: "10:00:00",
      departmentId: 1,
      effectiveFrom: null,
      effectiveTo: null,
    };
    const period = {
      id: 30,
      startDate: "2026-10-18",
      endDate: "2026-10-24",
      status: "draft",
    };
    const fixture = transactionFixture([
      [worker],
      [owner],
      [link],
      [settings],
      [],
      [],
      [template],
      [period],
      [],
      [{ plannedMinutes: 240, workDate: "2026-10-18" }],
      [{ ...link, supervisorId: 99 }],
    ]);
    const writes: Array<{ table: string; values: any }> = [];
    fixture.tx.insert.mockImplementation(
      (table: any) =>
        ({
          values: (values: any) => {
            writes.push({ table: getTableName(table), values });
            return {
              then: (resolve: any) => Promise.resolve(undefined).then(resolve),
              onDuplicateKeyUpdate: () => Promise.resolve(undefined),
            };
          },
        }) as any,
    );
    const result = await saveWeeklyCells(
      { id: 12, role: "supervisor" },
      {
        weekStart: "2026-10-18",
        changes: [
          {
            workerId: 7,
            workDate: "2026-10-18",
            intervals: [{ startTime: "06:00", endTime: "10:00" }],
          },
        ],
      },
    );
    expect(fixture.db.transaction).toHaveBeenCalledOnce();
    expect(fixture.rollback).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      savedCells: 1,
      periodId: 30,
      notifiedSupervisors: 1,
    });
    expect(writes.map((w) => w.table)).toEqual([
      "shift_assignments",
      "time_balances",
      "notifications",
      "audit_logs",
    ]);
    expect(
      writes.find((w) => w.table === "shift_assignments")?.values,
    ).toMatchObject({
      supervisorId: 12,
      status: "planned",
      plannedMinutes: 240,
      costCenterId: 1,
      locationId: 11,
      departmentId: 1,
      jobTitleId: 21,
    });
    expect(
      writes.find((w) => w.table === "notifications")?.values[0].userId,
    ).toBe(99);
    expect(
      writes.find((w) => w.table === "time_balances")?.values,
    ).toMatchObject({
      requiredMinutes: 3240,
      scheduledMinutes: 240,
      remainingMinutes: 3000,
    });
  });

  it("creates the hidden week period and time template while saving direct intervals", async () => {
    const template = {
      id: 4,
      code: "DIRECT_0600_1000",
      startTime: "06:00:00",
      endTime: "10:00:00",
      departmentId: null,
      effectiveFrom: null,
      effectiveTo: null,
    };
    const period = {
      id: 30,
      startDate: "2026-10-18",
      endDate: "2026-10-24",
      status: "draft",
    };
    const fixture = transactionFixture([
      [worker],
      [owner],
      [link],
      [settings],
      [],
      [],
      [],
      [],
      [period],
      [template],
      [],
      [{ plannedMinutes: 240, workDate: "2026-10-18" }],
      [],
    ]);
    const writes: Array<{ table: string; values: any }> = [];
    fixture.tx.insert.mockImplementation(
      (table: any) =>
        ({
          values: (values: any) => {
            writes.push({ table: getTableName(table), values });
            return {
              then: (resolve: any) => Promise.resolve(undefined).then(resolve),
              onDuplicateKeyUpdate: () => Promise.resolve(undefined),
              $returningId: () => Promise.resolve([{ id: 30 }]),
            };
          },
        }) as any,
    );
    const result = await saveWeeklyCells(
      { id: 12, role: "supervisor" },
      {
        weekStart: "2026-10-18",
        changes: [
          {
            workerId: 7,
            workDate: "2026-10-18",
            intervals: [{ startTime: "06:00", endTime: "10:00" }],
          },
        ],
      },
    );
    expect(fixture.rollback).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      periodId: 30,
      savedCells: 1,
      notifiedSupervisors: 0,
    });
    expect(writes.map((w) => w.table)).toEqual([
      "schedule_periods",
      "shift_templates",
      "shift_assignments",
      "time_balances",
      "audit_logs",
    ]);
    expect(writes[0].values.name).toBe("أسبوع 2026-10-18");
    expect(writes[1].values).toMatchObject({
      code: "DIRECT_0600_1000",
      durationMinutes: 240,
      crossesMidnight: false,
    });
  });
});

describe("effective policy enforcement in actual weekly saves", () => {
  beforeEach(() => {
    vi.stubEnv("SUPERVISOR_PUNCH_EDIT_OVERRIDE","false");
    vi.resetAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-03T12:00:00Z"));
    mocks.evidence.mockResolvedValue({state:"ready",linkedEmployeeIds:["QA7"],items:[]});
    mocks.policy.mockResolvedValue({ id: 1, rules: DEFAULT_POLICY_RULES });
    mocks.breaks.mockImplementation(
      async (_id: number, dates: string[], fallback: number | null) =>
        new Map(dates.map((day) => [day, fallback])),
    );
    mocks.rest.mockImplementation(
      async (_id: number, dates: string[], fallback: number | null) =>
        new Map(dates.map((day) => [day, fallback])),
    );
    mocks.hours.mockImplementation(
      async (_id: number, dates: string[], fallback: number) =>
        new Map(dates.map((day) => [day, fallback])),
    );
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });
  const cell = (workDate = "2026-12-03") => ({
    workerId: 7,
    workDate,
    intervals: [{ startTime: "06:00", endTime: "10:00" }],
  });
  const prepare = (
    changes: { workDate: string }[],
    old: unknown[] = [],
    calendar: unknown[] = [],
    periodStart = "2026-11-29",
    setting = settings,
    templateOverride?: Record<string, unknown>,
    retroStatus?: "draft" | "published" | "locked",
    ordinaryStatus: "draft" | "published" | "locked" = "draft",
  ) =>
    transactionFixture([
      [worker],
      [owner],
      [link],
      [setting],
      ...(retroStatus ? [old, calendar] : [calendar, old]),
      [
        {
          id: 4,
          code: "MORNING",
          startTime: "06:00:00",
          endTime: "10:00:00",
          departmentId: 1,
          effectiveFrom: null,
          effectiveTo: null,
          ...templateOverride,
        },
      ],
      [
        {
          id: 30,
          startDate: periodStart,
          endDate: addCalendarDays(periodStart, 6),
          status: retroStatus ?? ordinaryStatus,
        },
      ],
      calendar,
      changes.map((change) => ({
        plannedMinutes: 240,
        workDate: change.workDate,
      })),
      [],
    ]);
  const writes = (tx: ReturnType<typeof transactionFixture>["tx"]) => {
    const saved: { table: string; values: any }[] = [];
    tx.insert.mockImplementation(
      (table: any) =>
        ({
          values: (values: any) => {
            saved.push({ table: getTableName(table), values });
            return {
              then: (resolve: any) => Promise.resolve(undefined).then(resolve),
              onDuplicateKeyUpdate: async () => undefined,
            };
          },
        }) as any,
    );
    tx.update.mockImplementation(
      (table: any) =>
        ({
          set: (values: any) => ({
            where: async () =>
              saved.push({ table: getTableName(table), values }),
          }),
        }) as any,
    );
    return saved;
  };
  it("allows Monday's first draft to include an empty Sunday without overwriting earlier schedules", async () => {
    vi.setSystemTime(new Date("2026-11-30T10:00:00Z"));
    const changes = ["2026-11-29","2026-11-30"].map(d => ({...cell(d), expectedPeriods: []}));
    const input = {weekStart:"2026-11-29", initialWeek:true, changes};
    const saved = writes(prepare(changes).tx);
    await expect(saveWeeklyCells(owner,input)).resolves.toMatchObject({savedCells:2});
    expect(saved.find(w => w.table === "audit_logs")?.values.newValues.initialWeek).toBe(true);
    expect(mocks.evidence).not.toHaveBeenCalled();
    const blocked = prepare(changes, [{workerId:7,workDate:input.weekStart,supervisorId:12,status:"cancelled"}]);
    await expect(saveWeeklyCells(owner,input)).rejects.toMatchObject({code:"CONFLICT"});
    expect(blocked.tx.update).not.toHaveBeenCalled();
  });
  it("stops a supervisor replacing a punched start before any write", async () => {
    const target = cell();
    target.intervals = [{startTime:"06:30",endTime:"10:30"}];
    const fixture = prepare([target],[{id:9,workerId:7,workDate:target.workDate,supervisorId:12,
      periodId:30,status:"confirmed",startTime:"06:00",endTime:"10:00",breakMinutes:0}]);
    mocks.evidence.mockResolvedValueOnce({state:"ready", linkedEmployeeIds:["QA7"],items:[
      {employeeId:"QA7",eventType:"check_in",eventTimeUtc:"2026-12-03T03:30:00Z"}]});
    await expect(saveWeeklyCells({id:12,role:"supervisor"},{
      weekStart:"2026-11-29", changes:[target], reason:"تغيير وقت الدوام"
    })).rejects.toMatchObject({code:"FORBIDDEN",message:expect.stringContaining("بصمة حضور")});
    expect(fixture.tx.insert).not.toHaveBeenCalled();
    expect(fixture.tx.update).not.toHaveBeenCalled();
  });
  describe("quick time edits and drag-fill", () => {
    const weekStart = "2026-11-29";
    const quick = { weekStart, quickEdit: true, supervisorId: 12 };
    const previous = (workDate = "2026-12-03", supervisorId = 12, id = 9) => ({
      id, workerId: worker.id, workDate, supervisorId, status: "confirmed", periodId: 30,
      costCenterId: 1, locationId: 11, departmentId: 1, jobTitleId: 21,
      startTime: "06:00", endTime: "09:30", breakMinutes: 0, plannedMinutes: 210,
    });
    const target = (p = previous()) => ({
      ...cell(p.workDate), targetPeriodId: p.id, expectedPeriods: shiftDaySnapshot([p]),
    });
    const add = (day: string) => ({
      ...cell(day), targetPeriodId: null, expectedPeriods: [],
    });
    const submit = () => saveWeeklyCells(owner, {
      ...quick, changes: [target()], reason: "تغيير نهاية الفترة",
    });

    describe("temporary post-punch window", () => {
      const sunday = "2026-12-20";
      beforeEach(() => {
        vi.stubEnv("SUPERVISOR_PUNCH_EDIT_OVERRIDE", undefined);
        vi.setSystemTime(new Date("2026-12-21T13:00:00Z"));
      });
      afterEach(() => { vi.unstubAllEnvs(); });
      it.each([true,false])("audits the owned Sunday period only (cancel=%s)", async cancel => {
        const shift = previous(sunday);
        const change = target(shift);
        if (cancel) change.intervals = [];
        const saved = writes(prepare([change],[shift],[],sunday).tx);
        const input = {weekStart:sunday,quickEdit:!cancel,changes:[change],reason:"تغيير الدوام بعد البصمة"};
        await expect(saveWeeklyCells(owner,input)).resolves.toMatchObject({savedCells:1});
        expect(saved.find(w=>w.table==="audit_logs")?.values.newValues.temporaryPunchEdit).toBe(true);
        expect(saved.some(w=>w.values.status==="cancelled")).toBe(true);
        expect(saved.some(w=>w.values.status==="planned")).toBe(!cancel);
        expect(mocks.evidence).not.toHaveBeenCalled();
      });
      it("edits a completed period in an earlier published week but respects locks", async () => {
        vi.setSystemTime(new Date("2026-12-29T10:00:00Z"));
        const shift = {...previous(sunday),status:"completed"};
        const change = target(shift);
        const input = {weekStart:sunday, quickEdit:true, changes:[change],reason:"تصحيح الفترة السابقة"};
        const saved = writes(prepare([change],[shift],[],sunday,settings,undefined,undefined,"published").tx);
        await expect(saveWeeklyCells(owner,input)).resolves.toMatchObject({savedCells:1,directEdit:true});
        expect(saved.some(w=>w.values.status==="confirmed")).toBe(true);
        expect(saved.some(w=>w.values.status==="draft" || w.table==="attendance")).toBe(false);
        const locked = writes(prepare([change],[shift],[],sunday,settings,undefined,undefined,"locked").tx);
        await expect(saveWeeklyCells(owner,input)).rejects.toMatchObject({code:"PRECONDITION_FAILED"});
        expect(locked).toHaveLength(0);
      });
      it("protects other owners and pending requests", async () => {
        for(const shift of [previous(sunday,99),{...previous(sunday),status:"completed"},previous(sunday)]){
          const change={...target(shift),intervals:[]};
          mocks.corrections.mockReturnValue([{correctionId:19}]);
          const f=prepare([change],[shift],[],sunday);
          await expect(saveWeeklyCells(owner,{weekStart:sunday,changes:[change],reason:"إلغاء الفترة"}))
            .rejects.toMatchObject({code:"CONFLICT"});
          expect(f.tx.update).not.toHaveBeenCalled();
        }
      });
      it("covers previous weeks, switches current week at 04:30 Riyadh and can be disabled", async () => {
        expect(temporaryPunchEdit("admin",sunday)).toBe(false);
        expect(temporaryPunchEdit("supervisor","2026-12-13")).toBe(true);
        vi.stubEnv("SUPERVISOR_PUNCH_EDIT_OVERRIDE","false");
        const shift=previous(sunday), change=target(shift);
        prepare([change],[shift],[],sunday);
        await expect(saveWeeklyCells(owner,{weekStart:sunday,changes:[change],reason:"تغيير الدوام"}))
          .rejects.toMatchObject({code:"FORBIDDEN"});
        vi.stubEnv("SUPERVISOR_PUNCH_EDIT_OVERRIDE","true");
        vi.setSystemTime(new Date("2026-12-27T01:29:59Z"));
        expect(temporaryPunchEdit("supervisor",sunday)).toBe(true);
        expect(temporaryPunchEdit("supervisor","2026-12-27")).toBe(false);
        vi.setSystemTime(new Date("2026-12-27T01:30:00Z"));
        expect(temporaryPunchEdit("supervisor",sunday)).toBe(true);
        expect(temporaryPunchEdit("supervisor","2026-12-27")).toBe(true);
      });
    });

    it("rejects unscoped, multi-worker and whole-cell writes before querying", async () => {
      for (const changes of [
        [cell()],
        [add("2026-12-03"), { ...add("2026-12-04"), workerId: 8 }],
        [{ ...target(), intervals: [] }],
        [{ ...target(), intervals: [...cell().intervals, ...cell().intervals] }],
      ]) {
        await expect(saveWeeklyCells(owner, { ...quick, changes }))
          .rejects.toMatchObject({ code: "BAD_REQUEST" });
      }
      expect(mocks.getDb).not.toHaveBeenCalled();
    });
    it.each(["check_in", "check_out", "break_out", "break_in", "overtime_in", "overtime_out"])(
      "protects end-only edits after a %s even with an administrative reason",
      async (eventType) => {
        const fixture = prepare([target()], [previous()]);
        mocks.evidence.mockResolvedValueOnce({
          state: "ready", linkedEmployeeIds: ["QA7"],
          items: [{ employeeId: "QA7", eventType, eventTimeUtc: "2026-12-03T04:30:00Z" }],
        });
        await expect(saveWeeklyCells({ id: 1, role: "hr_admin" }, {
          ...quick, changes: [target()], reason: "تعديل موعد الانصراف",
        })).rejects.toMatchObject({ code: "FORBIDDEN", message: expect.stringContaining("بصمة") });
        expect(fixture.tx.update).not.toHaveBeenCalled();
        expect(fixture.tx.insert).not.toHaveBeenCalled();
      },
    );
    it("rejects pending corrections, recorded exits, or a partial scan when a shift may have begun", async () => {
      prepare([target()], [previous()]);
      mocks.corrections.mockReturnValueOnce([{ correctionId: 1 }]);
      await expect(submit()).rejects.toMatchObject({ code: "CONFLICT" });
      prepare([target()], [previous()]);
      mocks.attendance.mockReturnValueOnce([{ time: null, checkout: new Date("2026-12-03T09:00:00+03:00") }]);
      await expect(submit()).rejects.toMatchObject({ code: "FORBIDDEN" });
      prepare([target()], [previous()]);
      mocks.evidence.mockResolvedValueOnce({ state: "partial", linkedEmployeeIds: ["QA7"], items: [] });
      await expect(submit()).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    });
    it("checks early punches across the 04:30 operational-day boundary", async () => {
      const changes = [{ ...add("2026-12-03"), intervals: [{ startTime: "04:30", endTime: "10:00" }] }];
      for (const [time, day] of [["04:25", "2026-12-02"], ["05:00", "2026-12-03"]]) {
        vi.setSystemTime(new Date("2026-12-03T" + time + ":00+03:00"));
        prepare(changes);
        mocks.evidence.mockResolvedValueOnce({
          state: "ready", linkedEmployeeIds: ["QA7"],
          items: [{ employeeId: "QA7", eventType: "check_in", eventTimeUtc: "2026-12-03T04:20:00+03:00" }],
        });
        await expect(saveWeeklyCells(owner, { ...quick, changes }))
          .rejects.toMatchObject({ code: "FORBIDDEN", message: expect.stringContaining("بصمة") });
        expect(mocks.evidence).toHaveBeenLastCalledWith([7], "2026-12-02", day, { refresh: true });
      }
    });
    it("rejects stale or unauthorized copy sources and never writes source snapshots to the audit", async () => {
      const original = { ...previous(), endTime: "10:00", plannedMinutes: 240 };
      const quickSource = { workDate: original.workDate, period: shiftDaySnapshot([original])[0] };
      const changes = [add("2026-12-04")];
      const input = { ...quick, quickSource, changes };
      for (const changed of [
        { ...original, startTime: "06:15" },
        { ...original, supervisorId: 99 },
        { ...original, workerId: 8 },
        { ...original, status: "cancelled" },
      ]) {
        const fixture = prepare(changes, [changed]);
        await expect(saveWeeklyCells(owner, input)).rejects.toMatchObject({ code: "CONFLICT" });
        expect(fixture.tx.update).not.toHaveBeenCalled();
        expect(fixture.tx.insert).not.toHaveBeenCalled();
      }
      await expect(saveWeeklyCells(owner, {
        ...input, quickSource: { ...quickSource, workDate: "2026-12-06" },
      })).rejects.toMatchObject({ code: "BAD_REQUEST" });
      const saved = writes(prepare(changes, [original]).tx);
      await expect(saveWeeklyCells(owner, input)).resolves.toMatchObject({ savedCells: 1 });
      const audit = saved.find(w => w.table === "audit_logs")?.values.newValues;
      expect(audit.quickSource).toBeUndefined();
      expect(audit.changes[0].expectedPeriods).toBeUndefined();
    });
    it("guards an evening sibling when morning fill changes its standby state only", async () => {
      vi.setSystemTime(new Date("2026-12-03T19:00:00+03:00"));
      const evening = { ...previous("2026-12-03", 99), startTime: "18:00", endTime: "21:30" };
      const punch = { employeeId: "QA7", eventType: "check_in", eventTimeUtc: "2026-12-03T18:05:00+03:00" };
      const submitMorning = (full: boolean, status = "confirmed") => {
        const sibling = { ...evening, status };
        const interval = { startTime: "06:00", endTime: full ? "15:30" : "10:00", breakMinutes: full ? 30 : 0 };
        const changes = [{
          ...add(sibling.workDate), expectedPeriods: shiftDaySnapshot([sibling]), intervals: [interval],
        }];
        const f = prepare(changes, [sibling], [], undefined, settings, interval);
        writes(f.tx);
        return saveWeeklyCells(owner, { ...quick, changes });
      };
      await expect(submitMorning(true, "completed")).rejects.toMatchObject({ code: "CONFLICT" });
      mocks.corrections.mockReturnValueOnce([{ correctionId: 42 }]);
      await expect(submitMorning(true)).rejects.toMatchObject({ code: "CONFLICT" });
      mocks.evidence.mockResolvedValue({ state: "ready", linkedEmployeeIds: ["QA7"], items: [punch] });
      await expect(submitMorning(true)).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(submitMorning(false)).resolves.toMatchObject({ savedCells: 1 });
      mocks.evidence.mockResolvedValue({ state: "ready", linkedEmployeeIds: ["QA7"], items: [] });
      await expect(submitMorning(true)).resolves.toMatchObject({ savedCells: 1 });
    });
    it("does not replace another supervisor's period or create a sibling without create permission", async () => {
      const other = previous("2026-12-04", 22);
      prepare([target(other)], [other]);
      await expect(saveWeeklyCells(owner, { ...quick, changes: [target(other)] }))
        .rejects.toMatchObject({ code: "CONFLICT" });
      prepare([target(other)], [other]);
      await expect(saveWeeklyCells({ ...owner, permissions: ["schedule:read", "schedule:update"] },
        { ...quick, changes: [{ ...target(other), targetPeriodId: null }] }))
        .rejects.toMatchObject({ code: "FORBIDDEN" });
    });
    it("keeps current-week limits and rejects appending an overlapping future shift", async () => {
      const changes = [add("2026-12-03"), add("2026-12-04")];
      prepare(changes);
      await expect(saveWeeklyCells(owner, { ...quick, changes })).rejects.toMatchObject({ code: "FORBIDDEN" });
      const future = previous("2026-12-06");
      prepare([target(future)], [future], [], future.workDate);
      await expect(saveWeeklyCells(owner, {
        ...quick, weekStart: future.workDate, changes: [{ ...target(future), targetPeriodId: null }],
      })).rejects.toMatchObject({ code: "CONFLICT", message: expect.stringContaining("تداخل") });
    });
    it.each(["draft", "published", "locked"] as const)("checks a multi-day future fill against the %s week under lock", async status => {
      const weekStart = "2026-12-20";
      const original = {...previous(weekStart), endTime:"10:00"};
      const first = previous("2026-12-21",12,10);
      const second = {...previous("2026-12-22",12,11), status:"planned"};
      const changes = [target(first),target(second)];
      const fixture = prepare(changes,[original,first,second],[],weekStart,settings,undefined,undefined,status);
      const saved = writes(fixture.tx);
      const result = saveWeeklyCells(owner, {
        ...quick,weekStart,changes,reason:"نسخ الفترة بالسحب",
        quickSource:{workDate:weekStart,period:shiftDaySnapshot([original])[0]},
      });
      if (status === "locked") {
        await expect(result).rejects.toMatchObject({code:"PRECONDITION_FAILED"});
        expect(saved).toHaveLength(0);
        return;
      }
      await expect(result).resolves.toMatchObject({savedCells:2,directEdit:false});
      expect(saved.filter(w=>w.table==="shift_assignments" && w.values.status==="planned")).toHaveLength(2);
      expect(saved.some(w=>w.table==="schedule_periods" && w.values.status==="draft")).toBe(status==="published");
    });
    it("requires explicit agreement for the specific rest date and always respects approved leave", async () => {
      const changes = [add("2026-12-04")];
      const calendar = (code: string) => [{ entry: { workerId: 7, date: "2026-12-04" }, code }];
      const confirmedRestDates = ["2026-12-04"];
      const unconfirmed = prepare(changes, [], calendar("REST"));
      await expect(saveWeeklyCells(owner, { ...quick, changes, confirmedRestDates: ["2026-12-03"] }))
        .rejects.toMatchObject({ code: "CONFLICT", message: expect.stringContaining("راحة") });
      expect(unconfirmed.tx.insert).not.toHaveBeenCalled();
      prepare(changes, [], calendar("ANNUAL_LEAVE"));
      await expect(saveWeeklyCells(owner, { ...quick, changes, confirmedRestDates }))
        .rejects.toMatchObject({ code: "CONFLICT" });
      const approved = prepare(changes, [], calendar("REST"));
      const saved = writes(approved.tx);
      await expect(saveWeeklyCells(owner, { ...quick, changes, confirmedRestDates }))
        .resolves.toMatchObject({ savedCells: 1 });
      expect(saved.find(w => w.table === "audit_logs")?.values.newValues)
        .toMatchObject({ quickEdit: true, confirmedRestDates });
    });
    it("copies only the new supervisor's part alongside another supervisor's current-week draft",async()=>{
      const day="2026-12-04";
      const evening={...previous(day,22),status:"planned",startTime:"16:00",endTime:"19:30"};
      const change={...cell(day),copiedWeek:true,expectedPeriods:shiftDaySnapshot([evening]),
        copiedDuty:{requiredMinutes:540,includedBreak:null}};
      const fixture=prepare([change],[evening]);
      const saved=writes(fixture.tx);
      await expect(saveWeeklyCells(owner,{weekStart,initialWeek:true,changes:[change]})).resolves.toMatchObject({savedCells:1});
      expect(fixture.tx.update).not.toHaveBeenCalled();
      expect(saved.filter(w=>w.table==="shift_assignments")).toHaveLength(1);
      for(const protectedShift of [{...evening,supervisorId:12},{...evening,status:"confirmed"}]){
        const invalid={...change,expectedPeriods:shiftDaySnapshot([protectedShift])};
        await expect(saveWeeklyCells(owner,{weekStart,initialWeek:true,changes:[invalid]})).rejects.toMatchObject({code:"FORBIDDEN"});
      }
    });
    it("rejects older copy requests that do not include the card hours", async () => {
      await expect(saveWeeklyCells(owner, {
        weekStart, initialWeek:true, changes:[{...cell("2026-12-04"),copiedWeek:true,expectedPeriods:[]}],
      })).rejects.toMatchObject({code:"CONFLICT",message:expect.stringContaining("أعد النسخ")});
      expect(mocks.getDb).not.toHaveBeenCalled();
    });
    it("rejects a stale copy if the effective card changes before saving",async()=>{
      const change={...cell("2026-12-04"),copiedWeek:true,expectedPeriods:[],copiedDuty:{requiredMinutes:480,includedBreak:30}};
      const fixture=prepare([change]);
      await expect(saveWeeklyCells(owner,{weekStart,initialWeek:true,changes:[change]}))
        .rejects.toMatchObject({code:"CONFLICT",message:expect.stringContaining("بطاقة العامل")});
      expect(fixture.tx.insert).not.toHaveBeenCalled();
    });
    it("permits initial future-week fill across dates including a separate supervisor's existing shift", async () => {
      const weekStart = "2026-12-06";
      const evening = { ...previous(weekStart, 22), startTime: "16:00", endTime: "19:30" };
      const changes = [
        { ...add(weekStart), expectedPeriods: shiftDaySnapshot([evening]) },
        add("2026-12-07"),
      ];
      const fixture = prepare(changes, [evening], [], weekStart);
      const saved = writes(fixture.tx);
      await expect(saveWeeklyCells(owner, { ...quick, weekStart, changes }))
        .resolves.toMatchObject({ savedCells: 2 });
      expect(fixture.tx.update).not.toHaveBeenCalled();
      expect(saved.filter(w => w.table === "shift_assignments")).toHaveLength(2);
    });
  });
  const persistFullMorning = async (
    breakMinutes = 30,
    requiredMinutes = 540,
  ) => {
    const workDate = "2026-12-03";
    const endMinute = 8 * 60 + requiredMinutes + breakMinutes;
    const endTime = `${String(Math.floor(endMinute / 60)).padStart(2, "0")}:${String(endMinute % 60).padStart(2, "0")}`;
    const morning = {
      id: 8,
      workerId: 7,
      supervisorId: 12,
      periodId: 30,
      workDate,
      startTime: "08:00",
      endTime: "12:00",
      plannedMinutes: 240,
      breakMinutes: 0,
      crossesMidnight: false,
      status: "planned",
    };
    const evening = {
      id: 9,
      workerId: 7,
      supervisorId: 99,
      periodId: 30,
      workDate,
      startTime: "15:00",
      endTime: "20:30",
      plannedMinutes: 300,
      breakMinutes,
      crossesMidnight: false,
      status: "planned",
    };
    const fullMorning = {
      ...morning,
      endTime,
      breakMinutes,
      plannedMinutes: requiredMinutes,
    };
    const fixture = transactionFixture([
      [worker],
      [owner],
      [link],
      [
        {
          ...settings,
          maxDailyHours: String(requiredMinutes / 60),
          requiredHoursPerDay: String(requiredMinutes / 60),
          breakMinutes,
        },
      ],
      [],
      [morning, evening],
      [
        {
          id: 4,
          code: "FULL_MORNING",
          startTime: "08:00:00",
          endTime: `${endTime}:00`,
          breakMinutes,
          departmentId: 1,
          effectiveFrom: null,
          effectiveTo: null,
        },
      ],
      [
        {
          id: 30,
          startDate: "2026-11-29",
          endDate: "2026-12-05",
          status: "draft",
        },
      ],
      [],
      [fullMorning, evening],
      [{ ...link, supervisorId: 99 }],
    ]);
    const saved = writes(fixture.tx);
    await saveWeeklyCells(
      { id: 12, role: "supervisor" },
      {
        weekStart: "2026-11-29",
        reason: "تمديد الفترة الصباحية",
        changes: [
          {
            workerId: 7,
            workDate,
            intervals: [{ startTime: "08:00", endTime, breakMinutes }],
          },
        ],
      },
    );
    const updated = saved.find(
      (write) => write.table === "shift_assignments" && write.values.startTime,
    )!.values;
    return {
      plans: [
        { ...morning, ...updated, workDate, role: "morning" as const },
        { ...evening, role: "evening" as const },
      ],
      evening,
      saved,
      fixture,
    };
  };
  const movement = (
    id: string,
    eventType: ObservedPunch["eventType"],
    clock: string,
  ): ObservedPunch => ({
    id,
    eventType,
    eventTimeUtc: new Date(`2026-12-03T${clock}:00+03:00`).toISOString(),
  });
  const morningEvidence = (checkout?: string) => [
    movement("in", "check_in", "08:00"),
    movement("break-out", "break_out", "12:00"),
    movement("break-in", "break_in", "12:30"),
    ...(checkout ? [movement("morning-out", "check_out", checkout)] : []),
  ];
  it("saves a full nine-hour morning while retaining its overlapping evening as backup within a nine-hour ceiling", async () => {
    const { plans, evening, saved } = await persistFullMorning();
    expect(plans[1]).toMatchObject(evening);
    expect(
      saved.find((write) => write.table === "time_balances")!.values
        .scheduledMinutes,
    ).toBe(540);
    expect(
      saved
        .filter(
          (write) =>
            write.table === "shift_assignments" && write.values.startTime,
        )
        .every((write) => write.values.supervisorId === 12),
    ).toBe(true);
    const punches = morningEvidence(),
      now = Date.parse("2026-12-03T15:30:00+03:00");
    const matched = matchShiftAttendance("2026-12-03", plans, punches, [], {
      now,
      biometricComplete: true,
      biometricAvailable: true,
      attendanceAvailable: true,
      takeoverByDate: new Map([
        ["2026-12-03", deriveMorningTakeover(plans, 540, 30)!],
      ]),
    });
    expect(matched.periods.get(8)?.status).toBe("active");
    const calculation = calculatePolicyDay({
      workDate: "2026-12-03",
      requiredMinutes: 540,
      periods: plans,
      punches,
      now,
    });
    expect(calculation.cancelEveningPeriodIds).toEqual([]);
    expect(calculation.periods.find((period) => period.id === 9)).toMatchObject(
      {
        isTakeoverBackup: true,
        takeoverState: "awaiting_morning_checkout",
        regularQuotaMinutes: 0,
        deductedBreakMinutes: 0,
      },
    );
  });
  it("saves a 45-minute full morning takeover against a canonical 555-minute target without double-budgeting the evening", async () => {
    const { plans, saved } = await persistFullMorning(45, 555);
    expect(plans[0]).toMatchObject({
      startTime: "08:00",
      endTime: "18:00",
      breakMinutes: 45,
      plannedMinutes: 555,
    });
    expect(plans[1]).toMatchObject({
      supervisorId: 99,
      status: "planned",
      breakMinutes: 45,
    });
    expect(
      saved.find((write) => write.table === "time_balances")!.values
        .scheduledMinutes,
    ).toBe(555);
    expect(deriveMorningTakeover(plans, 555, 45)).toMatchObject({
      morningPeriodId: 8,
      backupEveningPeriodIds: [9],
    });
  });
  it("assigns the actual morning checkout once during the overlapping backup plan and recommends cancellation only afterward", async () => {
    const { plans } = await persistFullMorning();
    const punches = morningEvidence("17:30"),
      now = Date.parse("2026-12-03T18:00:00+03:00");
    const matched = matchShiftAttendance("2026-12-03", plans, punches, [], {
      now,
      biometricComplete: true,
      biometricAvailable: true,
      attendanceAvailable: true,
      takeoverByDate: new Map([
        ["2026-12-03", deriveMorningTakeover(plans, 540, 30)!],
      ]),
    });
    expect(matched.unmatchedPunches).toBe(0);
    expect(matched.assignedPunchIdsByPeriod.get(8)).toContain("morning-out");
    expect(matched.assignedPunchIdsByPeriod.get(9) ?? []).not.toContain(
      "morning-out",
    );
    const calculation = calculatePolicyDay({
      workDate: "2026-12-03",
      requiredMinutes: 540,
      periods: plans,
      punches,
      now,
    });
    expect(calculation).toMatchObject({
      regularMinutes: 540,
      overtimeMinutes: 0,
      missingAttendance: false,
    });
    expect(calculation.cancelEveningPeriodIds).toEqual([9]);
    expect(
      calculation.periods.find((period) => period.id === 9)?.takeoverState,
    ).toBe("cancel_recommended");
    const conflicting = calculatePolicyDay({
      workDate: "2026-12-03",
      requiredMinutes: 540,
      periods: plans,
      punches: [
        ...punches,
        movement("conflicting-evening-in", "check_in", "15:30"),
      ],
      now,
    });
    expect(conflicting.cancelEveningPeriodIds).toEqual([]);
    expect(conflicting.actualMinutes).toBeNull();
    expect(conflicting.needsReview).toBe(true);
  });
  it("releases only the remaining hour to evening after an eight-hour morning and classifies a second evening hour as overtime", async () => {
    const { plans } = await persistFullMorning();
    const punches = [
        ...morningEvidence("16:30"),
        movement("evening-in", "check_in", "17:00"),
        movement("evening-out", "check_out", "19:00"),
      ],
      now = Date.parse("2026-12-03T21:00:00+03:00");
    const matched = matchShiftAttendance("2026-12-03", plans, punches, [], {
      now,
      biometricComplete: true,
      biometricAvailable: true,
      attendanceAvailable: true,
      takeoverByDate: new Map([
        ["2026-12-03", deriveMorningTakeover(plans, 540, 30)!],
      ]),
    });
    expect(matched.unmatchedPunches).toBe(0);
    expect(matched.assignedPunchIdsByPeriod.get(9)).toEqual([
      "evening-in",
      "evening-out",
    ]);
    const calculation = calculatePolicyDay({
      workDate: "2026-12-03",
      requiredMinutes: 540,
      periods: plans,
      punches,
      now,
    });
    expect(calculation).toMatchObject({
      regularMinutes: 540,
      overtimeMinutes: 60,
      missingAttendance: false,
    });
    expect(calculation.cancelEveningPeriodIds).toEqual([]);
    expect(calculation.periods.find((period) => period.id === 9)).toMatchObject(
      {
        regularQuotaMinutes: 60,
        regularMinutes: 60,
        overtimeMinutes: 60,
        earlyMinutes: 0,
        lateMinutes: 30,
        deductedBreakMinutes: 0,
        takeoverState: "released_with_remaining",
      },
    );
    expect(plans[1].endTime).toBe("20:30");
  });
  it("rejects past supervisor edits and past administrative changes without a correction reason before writes", async () => {
    for (const actor of [
      { id: 12, role: "supervisor" as const },
      { id: 1, role: "admin" as const },
    ]) {
      const target = cell("2026-12-02"),
        fixture = prepare([target]);
      await expect(
        saveWeeklyCells(actor, {
          weekStart: "2026-11-29",
          supervisorId: 12,
          changes: [target],
        }),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(fixture.tx.insert).not.toHaveBeenCalled();
      expect(fixture.tx.update).not.toHaveBeenCalled();
    }
  });
  it("does not allow a supervisor to bypass current restrictions by targeting a day before the first policy version", async () => {
    mocks.policy.mockImplementation(async (day: string) =>
      day >= "2026-12-03" ? { id: 1, rules: DEFAULT_POLICY_RULES } : null,
    );
    const target = cell("2026-12-02"),
      fixture = prepare([target]);
    await expect(
      saveWeeklyCells(
        { id: 12, role: "supervisor" },
        { weekStart: "2026-11-29", changes: [target] },
      ),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(fixture.tx.insert).not.toHaveBeenCalled();
  });
  it("rejects a blind overwrite of a confirmed future assignment without the original snapshot", async () => {
    const target = cell("2026-12-06"),
      fixture = prepare(
        [target],
        [
          {
            id: 9,
            workerId: 7,
            supervisorId: 12,
            status: "confirmed",
            startTime: "06:00",
            endTime: "10:00",
            workDate: target.workDate,
          },
        ],
        [],
        "2026-12-06",
      );
    await expect(
      saveWeeklyCells(
        { id: 12, role: "supervisor" },
        { weekStart: "2026-12-06", changes: [target] },
      ),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(fixture.tx.update).not.toHaveBeenCalled();
  });
  it("requires one selected date per supervisor save in the current week", async () => {
    const targets = [cell(), cell("2026-12-04")],
      fixture = prepare(targets);
    await expect(
      saveWeeklyCells(
        { id: 12, role: "supervisor" },
        { weekStart: "2026-11-29", changes: targets },
      ),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(fixture.tx.insert).not.toHaveBeenCalled();
  });
  it("serializes the daily break limit across two supervisors and saves after HR enables two",async()=>{
    const target = {...cell(),intervals:[{startTime:"06:00",endTime:"10:00",breakMinutes:30}]};
    const evening={id:99,periodId:30,workerId:7,supervisorId:93,status:"confirmed",workDate:target.workDate,
      startTime:"17:00",endTime:"21:00",plannedMinutes:210,breakMinutes:30,crossesMidnight:false};
    const submit=()=>saveWeeklyCells({id:12,role:"supervisor"},{weekStart:"2026-11-29",changes:[target]});
    const blocked=prepare([target],[evening],[],undefined,settings,{breakMinutes:30});
    await expect(submit()).rejects.toMatchObject({code:"CONFLICT",message:expect.stringContaining("استراحات")});
    expect(blocked.tx.insert).not.toHaveBeenCalled();
    mocks.allowances.mockReturnValueOnce([{id:1,scope:"organization",targetId:0,effectiveFrom:"2026-12-01",slots:[30,30],graceMinutes:5}]);
    const allowed=prepare([target],[evening],[],undefined,settings,{breakMinutes:30});
    const saved=writes(allowed.tx);
    await expect(submit()).resolves.toMatchObject({savedCells:1});
    expect(saved.find(s=>s.table==="shift_assignments")?.values).toMatchObject({supervisorId:12,breakMinutes:30,plannedMinutes:210});
  });
  it("allows the owner to resave multiple planned days of a future draft", async () => {
    const changes = [cell("2026-12-06"), cell("2026-12-07")];
    const existing = changes.map((c,i) => ({
      ...c.intervals[0], id: 91+i, periodId: 30, workerId: 7, supervisorId: 12,
      workDate: c.workDate, status: "planned", breakMinutes: 0,
    }));
    const fixture = prepare(changes, existing, [], "2026-12-06");
    writes(fixture.tx);
    await expect(saveWeeklyCells({ id: 12, role: "supervisor" }, {
      weekStart: "2026-12-06", changes, reason: "مراجعة المسودة",
    })).resolves.toMatchObject({ savedCells: 2 });
  });
  it("rejects transferred work belonging to another supervisor and cross-week drops", () => {
    const swap = { workerId: 7, restDate: "2026-12-04", workDate: "2026-12-05",
      periods: shiftDaySnapshot([{ id: 1, supervisorId: 91, status: "planned", ...cell().intervals[0] }]) };
    const actor = { id: 12, role: "supervisor" as const };
    expect(() => swapWeeklyRest(actor, swap)).toThrow(/إشراف/);
    expect(() => swapWeeklyRest(actor, {...swap,workDate:"2026-12-06"})).toThrow(/الأسبوع/);
  });
  it.each([
    {status:"draft",assignment:"planned",stale:false},
    {status:"draft",assignment:"confirmed",stale:false},
    {status:"published",assignment:"confirmed",stale:false},
    {status:"published",assignment:"confirmed",stale:true},
  ] as const)("swaps $assignment work in a future $status week (stale $stale)", async ({status,assignment,stale}) => {
    const workDate = "2026-12-07", restDate = "2026-12-12";
    const prior = { id: 91, periodId: 30, workerId: 7, workDate, status: assignment,
      supervisorId: 12, ...cell().intervals[0], breakMinutes: 0, costCenterId: 1,
      locationId: 11, departmentId: 1, jobTitleId: 21 };
    const swap = {workerId:7, workDate, restDate, periods:shiftDaySnapshot([prior])};
    const calendar = [
      {entry:{id:12,workerId:7,date:restDate},code:"WORKDAY_OVERRIDE"},
      {entry:{id:13,workerId:7,date:workDate},code:"REST"},
    ];
    const fixture = prepare([cell(restDate)], [stale ? {...prior, endTime:"11:00"} : prior], calendar, "2026-12-06",settings,undefined,undefined,status);
    const saved = writes(fixture.tx);
    const submit = swapWeeklyRest(owner, swap);
    if (stale) {
      await expect(submit).rejects.toMatchObject({code:"CONFLICT"});
      expect(fixture.rollback).toHaveBeenCalledOnce();
      expect(saved).toHaveLength(0);
    } else {
      await expect(submit).resolves.toMatchObject({savedCells:2});
      expect(saved.some(w=>w.table==="schedule_periods" && w.values.status==="draft")).toBe(status==="published");
      expect(saved.filter(w => w.table === "shift_assignments").map(w => w.values)).toMatchObject([
        {status:"cancelled"}, {status:"planned", workDate:new Date(restDate), startTime:"06:00", endTime:"10:00",
          breakMinutes:0, supervisorId:12, locationId:11, departmentId:1, jobTitleId:21},
      ]);
      expect(syncScheduleExcess).toHaveBeenCalledWith(fixture.tx,expect.objectContaining({workDate,requiredMinutes:0}));
    }
    expect(mocks.swapCalendar).toHaveBeenCalledWith(fixture.tx,owner,expect.objectContaining({
      originalDate:restDate, replacementDate:workDate,
    }));
  });
  it.each(["published", "draft", "locked"] as const)("corrects Sunday to Monday in a %s schedule and protects completed weeks", async status => {
    const workDate = "2026-11-29", restDate = "2026-11-30";
    vi.setSystemTime(new Date(restDate + "T09:00:00Z"));
    const prior = { id: 91, periodId: 30, workerId: 7, workDate, status: status === "draft" ? "planned" : "confirmed",
      supervisorId: 12, ...cell().intervals[0], breakMinutes: 0, costCenterId: 1,
      locationId: 11, departmentId: 1, jobTitleId: 21 };
    const swap = {workerId:7, workDate, restDate, periods:shiftDaySnapshot([prior])};
    expect(() => swapWeeklyRest(owner,swap)).toThrow(/سبب/);
    const calendar = [
      {entry:{id:12,workerId:7,date:restDate},code:"WORKDAY_OVERRIDE"},
      {entry:{id:13,workerId:7,date:workDate},code:"REST"},
    ];
    const fixture = () => prepare([cell(restDate)], [prior], calendar, workDate, {...settings, weeklyRestDay:1}, undefined, status);
    const first = fixture();
    const saved = writes(first.tx);
    const reason = "تبديل الراحة مع الأحد";
    mocks.swapCalendar.mockResolvedValue({status: status === "locked" ? "pending" : "approved"});
    const result = await swapWeeklyRest(owner,{...swap,reason});
    expect(mocks.evidence).toHaveBeenCalledTimes(2);
    expect(mocks.swapCalendar).toHaveBeenCalledWith(first.tx, owner, expect.objectContaining({reason}), expect.objectContaining({periodId:30}));
    if (status === "locked") {
      expect(result).toMatchObject({pendingReview:true,savedCells:0});
      expect(saved).toHaveLength(0);
      const review = fixture();
      const approved = writes(review.tx);
      const approve = vi.fn(async () => {});
      await expect(swapWeeklyRest({id:1,role:"admin"},{...swap,reason},approve)).resolves.toMatchObject({savedCells:2});
      expect(approve).toHaveBeenCalledWith(review.tx);
      expect(approved.find(w => w.values.workDate)?.values).toMatchObject({workDate:new Date(restDate),status:"confirmed"});
      return;
    }
    expect(result.savedCells).toBe(2);
    expect(saved.filter(w => w.table === "shift_assignments").map(w=>w.values)).toMatchObject([
      {status:"cancelled"}, {status:prior.status,workDate:new Date(restDate),supervisorId:12,startTime:"06:00",endTime:"10:00"},
    ]);
    expect(saved.some(w => ["attendance","schedule_periods","worker_schedule_settings"].includes(w.table))).toBe(false);
    expect(syncScheduleExcess).toHaveBeenCalledTimes(2);
  });
  it("permits multiple-day initial future-week preparation without administrative approval", async () => {
    const targets = [cell("2026-12-06"), cell("2026-12-07")],
      fixture = prepare(targets, [], [], "2026-12-06");
    writes(fixture.tx);
    await expect(
      saveWeeklyCells(
        { id: 12, role: "supervisor" },
        { weekStart: "2026-12-06", changes: targets },
      ),
    ).resolves.toMatchObject({ savedCells: 2 });
    expect(fixture.rollback).not.toHaveBeenCalled();
  });
  it("allows planned work on an active-policy rest day while retaining the rest calendar and zero daily required hours", async () => {
    const target = cell(),
      calendar = [
        {
          entry: { id: 1, workerId: 7, date: target.workDate },
          code: "REST",
          label: "راحة أسبوعية",
        },
      ];
    const fixture = prepare([target], [], calendar, "2026-11-29", {
      ...settings,
      weeklyRestDay: 4,
    });
    const saved = writes(fixture.tx);
    await expect(
      saveWeeklyCells(
        { id: 12, role: "supervisor" },
        { weekStart: "2026-11-29", changes: [target] },
      ),
    ).resolves.toMatchObject({ savedCells: 1 });
    expect(saved.some((write) => write.table === "worker_calendar")).toBe(
      false,
    );
    expect(
      saved.find((write) => write.table === "time_balances")!.values
        .requiredMinutes,
    ).toBe(3240);
  });
  it("uses the latest dated work-day decision instead of a historical rest entry", async () => {
    const target = cell(),
      calendar = [
        {
          entry: { id: 1, workerId: 7, date: target.workDate },
          code: "REST",
          label: "راحة أسبوعية",
        },
        {
          entry: { id: 2, workerId: 7, date: target.workDate },
          code: "WORKDAY_OVERRIDE",
          label: "دوام بدل الراحة",
        },
      ];
    const fixture = prepare([target], [], calendar, "2026-11-29", {
      ...settings,
      weeklyRestDay: 4,
    });
    const saved = writes(fixture.tx);
    await saveWeeklyCells(
      { id: 12, role: "supervisor" },
      { weekStart: "2026-11-29", changes: [target] },
    );
    expect(
      saved.find((write) => write.table === "time_balances")!.values
        .requiredMinutes,
    ).toBe(3780);
  });
  it("uses the hours effective on the work date instead of a later permanent-card value", async () => {
    const target = {
      workerId: 7,
      workDate: "2026-12-03",
      intervals: [{ startTime: "15:00", endTime: "01:30", breakMinutes: 30 }],
    };
    const fixture = prepare(
      [target],
      [],
      [],
      "2026-11-29",
      {
        ...settings,
        requiredHoursPerDay: "10",
        maxDailyHours: "10",
      },
      { startTime: "15:00:00", endTime: "01:30:00", breakMinutes: 30 },
    );
    mocks.hours.mockImplementation(
      async (_id: number, dates: string[]) =>
        new Map(dates.map((day) => [day, 540])),
    );
    writes(fixture.tx);
    await saveWeeklyCells(
      { id: 12, role: "supervisor" },
      { weekStart: "2026-11-29", changes: [target] },
    );
    expect(syncScheduleExcess).toHaveBeenCalledWith(
      fixture.tx,
      expect.objectContaining({
        workerId: 7,
        workDate: target.workDate,
        requiredMinutes: 540,
      }),
    );
    expect(fixture.tx.insert).toHaveBeenCalled();
  });
  it("corrects a completed past assignment only administratively, preserving its history and advancing its unchanged end", async () => {
    const target = {
      workerId: 7,
      workDate: "2026-12-02",
      intervals: [{ startTime: "05:30", endTime: "10:00" }],
    };
    const previous = {
      id: 8,
      workerId: 7,
      supervisorId: 12,
      periodId: 30,
      workDate: target.workDate,
      startTime: "06:00:00",
      endTime: "10:00:00",
      breakMinutes: 0,
      plannedMinutes: 240,
      status: "completed",
    };
    const fixture = transactionFixture([
      [worker],
      [owner],
      [link],
      [settings],
      [],
      [previous],
      [
        {
          id: 4,
          code: "EARLIER",
          startTime: "05:30:00",
          endTime: "09:30:00",
          breakMinutes: 0,
          departmentId: 1,
          effectiveFrom: null,
          effectiveTo: null,
        },
      ],
      [
        {
          id: 30,
          startDate: "2026-11-29",
          endDate: "2026-12-05",
          status: "draft",
        },
      ],
      [],
      [{ plannedMinutes: 240, workDate: target.workDate }],
      [],
    ]);
    const saved = writes(fixture.tx);
    await saveWeeklyCells(
      { id: 1, role: "admin" },
      {
        weekStart: "2026-11-29",
        supervisorId: 12,
        changes: [target],
        reason: "تصحيح وقت البداية بعد التحقق",
      },
    );
    expect(
      saved.find(
        (write) =>
          write.table === "shift_assignments" && write.values.startTime,
      )?.values,
    ).toMatchObject({
      startTime: "05:30",
      endTime: "09:30",
      plannedMinutes: 240,
    });
    const audit = saved.find((write) => write.table === "audit_logs")!.values;
    expect(audit.oldValues[0]).toMatchObject({
      startTime: "06:00:00",
      endTime: "10:00:00",
      status: "completed",
    });
    expect(audit.reason).toBe("تصحيح وقت البداية بعد التحقق");
    expect(target.intervals[0].endTime).toBe("10:00");
  });
  it.each([
    {status:"draft",future:false},
    {status:"published",future:false},
    {status:"published",future:true},
  ])("keeps shared-worker WhatsApp out of future drafts ($status, future=$future)", async ({status,future}) => {
    if (future) vi.setSystemTime(new Date("2026-11-09T12:00:00Z"));
    const target = cell(),
      fixture = transactionFixture([
        [worker],
        [owner],
        [link],
        [settings],
        [],
        [],
        [
          {
            id: 4,
            code: "MORNING",
            startTime: "06:00:00",
            endTime: "10:00:00",
            breakMinutes: 0,
            departmentId: 1,
            effectiveFrom: null,
            effectiveTo: null,
          },
        ],
        [
          {
            id: 30,
            startDate: "2026-11-29",
            endDate: "2026-12-05",
            status,
          },
        ],
        [],
        [{ plannedMinutes: 240, workDate: target.workDate }],
        [{ ...link, supervisorId: 99 }],
      ]);
    const saved = writes(fixture.tx);
    await saveWeeklyCells(
      { id: 12, role: "supervisor" },
      { weekStart: "2026-11-29", changes: [target] },
    );
    expect(
      saved.find((write) => write.table === "notifications")!.values[0].userId,
    ).toBe(99);
    if (status === "draft" || future) {
      expect(mocks.queue).not.toHaveBeenCalledWith(expect.objectContaining({action:"notify_supervisor"}), fixture.tx);
      return;
    }
    expect(mocks.queue).toHaveBeenCalledWith(
      expect.objectContaining({
        workerId: 7,
        action: "notify_supervisor",
        payload: expect.objectContaining({
          recipientId: 99,
          channel: "whatsapp",
        }),
      }),
      fixture.tx,
    );
  });
});
