import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("../schedules/schedules.read-model", () => ({
  getOperationalShiftsPage: vi.fn(),
}));
vi.mock("../attendance/attendance.read-model", () => ({
  listAttendanceForWorkers: vi.fn(),
  readShiftsBiometricEvidence: vi.fn(),
}));
vi.mock("../overtime/overtime.read-model", () => ({
  readShiftsOvertime: vi.fn(),
}));
import { getRosterExport, getShiftsBoard, progressiveShiftsBoard, ShiftsAccessError } from "./shifts.service";
import { mergeShiftChanges } from "../../../shared/shifts";
import { rosterNameKey } from "./roster-labels";
const date = "2026-11-29";
const worker = {
  id: 7,
  employeeId: "E7",
  name: "عامل",
  nameEn: "Worker",
  nameUr: "کارکن",
  departmentName: "الصيانة",
  jobTitleName: "فني",
  requiredDailyMinutes: 540,
  weeklyRestDay: 5,
  permissions: [
    {
      id: 90,
      workDate: date,
      startTime: "15:00",
      endTime: "18:00",
      mode: "excused",
      minutes: 180,
    },
  ],
  supervisors: [{ id: 12, effectiveFrom: date, effectiveTo: null }],
  calendar: [{ date: "2026-11-30", code: "SICK_LEAVE", label: "إجازة مرضية" }],
};
const assignment = {
  id: 1,
  workerId: 7,
  workDate: date,
  supervisorId: 12,
  supervisorName: "مشرف",
  startTime: "08:30",
  endTime: "18:00",
  plannedMinutes: 540,
  breakMinutes: 30,
  status: "planned",
  costCenterId: 1,
  locationId: 11,
  departmentId: 5,
  jobTitleId: null,
  costCenter: "مركز",
  locationName: "موقع",
  departmentName: "قسم",
  jobTitleName: "مهمة غير محددة",
};
const instant = (clock: string, day = date) =>
  new Date(`${day}T${clock}:00+03:00`).toISOString();
function fixture() {
  const board = {
    weekStart: date,
    weekEnd: "2026-12-05",
    offset: 0,
    limit: 32,
    totalWorkers: 1,
    workers: [structuredClone(worker)],
    assignments: [{ ...assignment }],
    destinations: {
      centers: [
        { id: 1, code: "ONE", nameAr: "مركز" },
        { id: 2, code: "TWO", nameAr: "آخر" },
      ],
      locations: [
        { id: 11, nameAr: "موقع" },
        { id: 22, nameAr: "آخر" },
      ],
      departments: [
        { id: 5, nameAr: "قسم" },
        { id: 6, nameAr: "آخر" },
      ],
      branchLocations: [
        { branchId: 1, locationId: 11 },
        { branchId: 2, locationId: 22 },
      ],
      locationDepartments: [
        { locationId: 11, departmentId: 5 },
        { locationId: 22, departmentId: 6 },
      ],
    },
  };
  const deps = {
    board: vi.fn().mockResolvedValue(board),
    attendance: vi.fn().mockResolvedValue([]),
    biometric: vi.fn().mockResolvedValue({
      state: "not_configured",
      items: [],
      linkedEmployeeIds: [],
    }),
    overtime: vi.fn().mockResolvedValue([]),
    now: () => Date.parse("2026-12-01T12:00:00Z"),
  };
  return {
    board,
    deps,
    read: (actor: any = { id: 1, role: "admin" }, extra: any = {}) =>
      getShiftsBoard(actor, { weekStart: date, ...extra }, deps as never),
  };
}
describe("supervisor weekly download", () => {
  const actor = { id: 12, role: "supervisor" } as const;
  const input = { weekStart: date, language: "en" } as const;

  it("returns every worker, dated targets and planning fields without attendance reads", async () => {
    const { board, deps } = fixture();
    Object.assign(board.workers[0], { rosterGroup: "management" });
    for (let id = 8; id <= 29; id++)
      board.workers.push({ ...structuredClone(worker), id, employeeId: "E" + id });
    board.totalWorkers = board.workers.length;
    Object.assign(board, { evaluationInputs: { effective: new Map([[7, {
      overtime: new Map([[date, { weeklyMinutes: 3420, mode: "weekly" }]]),
      compensated: new Set(),
    }]]) } });
    const result = await getRosterExport(actor, input, deps as never);
    expect(deps.board).toHaveBeenCalledWith(actor, date, input, true);
    expect(result.workers).toHaveLength(23);
    const row = result.workers[0];
    expect(row.rosterGroup).toBe("management");
    expect(row.targetMinutes).toBe(3420);
    expect(row.days).toHaveLength(7);
    expect(row.days[0].periods).toEqual([{
      startTime: "08:30", endTime: "18:00", draft: true, backup: false,
    }]);
    expect(row.days[1].calendarCode).toBe("SICK_LEAVE");
    expect(row.days[5].kind).toBe("weekly_rest");
    expect(row).not.toHaveProperty("weekly");
    expect(row.days[0]).not.toHaveProperty("permissions");
    expect(row.days[0]).not.toHaveProperty("movements");
    for (const read of [deps.biometric, deps.attendance, deps.overtime])
      expect(read).not.toHaveBeenCalled();
  });

  it("requires both permissions, and never returns a truncated export", async () => {
    const { board, deps } = fixture();
    for (const permissions of [["schedule:read"], ["schedule:export"]])
      await expect(getRosterExport({ ...actor, permissions }, input, deps as never))
        .rejects.toBeInstanceOf(ShiftsAccessError);
    expect(deps.board).not.toHaveBeenCalled();
    board.totalWorkers = 20;
    await expect(getRosterExport(actor, input, deps as never)).rejects.toThrow("Incomplete weekly roster");
  });
});

describe("integrated Shifts read model", () => {
  it("compares the shift to the dated card with the included break exactly once", async () => {
    const { board, read } = fixture();
    Object.assign(board.workers[0], {
      requiredDailyMinutes: 480,
      requiredMinutesByDate: { [date]: 540 },
      cardBreakMinutesByDate: { [date]: 30 },
    });
    const period = board.assignments[0];
    period.startTime = "14:30";
    period.breakMinutes = 0;
    for (const [end, delta] of [
      ["00:00", 0], ["01:00", 60], ["00:30", 30], ["23:00", -60], ["23:30", -30],
    ] as const) {
      period.endTime = end;
      expect((await read()).workers[0].days[0].plannedDifferenceMinutes).toBe(delta);
    }
  });

  it("uses all assigned shifts across supervisors before filtering and ignores backup hours", async () => {
    const { board, read } = fixture();
    board.assignments = [
      { ...assignment, startTime: "07:00", endTime: "10:00", breakMinutes: 0 },
      { ...assignment, id: 2, startTime: "17:00", endTime: "00:00", supervisorId: 22, locationId: 22 },
      { ...assignment, id: 3, startTime: "11:00", endTime: "12:00", takeoverBackup: true } as typeof assignment,
    ];
    const day = (await read(undefined, { locationId: 22 })).workers[0].days[0];
    expect(day.periods).toHaveLength(1);
    expect(day.plannedDifferenceMinutes).toBe(30);
    Object.assign(board.workers[0], { cardBreakMinutesByDate: { [date]: 0 } });
    expect((await read()).workers[0].days[0].plannedDifferenceMinutes).toBe(60);
  });

  it("does not label weekly rest, leave, unscheduled days or unknown targets as short", async () => {
    const { board, read } = fixture();
    board.assignments.push({ ...assignment, id: 2, workDate: "2026-11-30" },
      { ...assignment, id: 3, workDate: "2026-12-04" });
    const days = (await read()).workers[0].days;
    expect(days[0].plannedDifferenceMinutes).toBe(0);
    expect(days.slice(1).every(day => day.plannedDifferenceMinutes == null)).toBe(true);
    Object.assign(board.workers[0], { requiredDailyMinutes: null });
    expect((await read()).workers[0].days[0].plannedDifferenceMinutes).toBeUndefined();
  });

  it("matches existing Sunday and Monday punches on first draft, re-edit, publication and cancellation", async () => {
    const {board, deps, read} = fixture();
    board.workers[0].calendar=[];
    board.workers[0].permissions=[];
    board.assignments=[];
    const dates=[date,"2026-11-30"];
    const items=dates.flatMap(day=>[
      {id:day+"-in",employeeId:"E7",eventType:"check_in",eventTimeUtc:instant("08:30",day)},
      {id:day+"-out",employeeId:"E7",eventType:"check_out",eventTimeUtc:instant("18:00",day)},
    ]);
    deps.biometric.mockResolvedValue({state:"ready",linkedEmployeeIds:["E7"],items});
    const days=async ()=>(await read()).workers[0].days.slice(0,2);
    for(const day of await days())expect(day).toMatchObject({movementCount:2,unmatchedPunches:2,periods:[]});
    board.assignments=dates.map((workDate,i)=>({...assignment,id:i+1,workDate}));
    for(const status of ["planned","confirmed"]){
      for(const shift of board.assignments)shift.status=status;
      const result=await days();
      result.forEach((day,i)=>{
        expect(day).toMatchObject({movementCount:2,unmatchedPunches:0});
        expect(day.periods[0].attendance).toMatchObject({
          checkInUtc:instant("08:30",dates[i]),checkOutUtc:instant("18:00",dates[i]),
        });
      });
      board.assignments[0].startTime="08:15";
    }
    board.assignments.shift();
    const [sun,mon]=await days();
    expect(sun).toMatchObject({movementCount:2,unmatchedPunches:2,periods:[]});
    expect(mon).toMatchObject({movementCount:2,unmatchedPunches:0});
  });

  it("yields an authorized plan before reading punches and reuses its exact page", async () => {
    const { deps } = fixture();
    const feed = progressiveShiftsBoard({ id: 1, role: "admin" }, { weekStart: date }, deps as never);
    const first = await feed.next();
    expect(first.value).toMatchObject({
      sources: { pending: true, biometric: "restricted" },
      workers: [{ id: 7, actualMinutes: null }],
    });
    expect(deps.biometric).not.toHaveBeenCalled();
    expect(deps.overtime).not.toHaveBeenCalled();
    const next = await feed.next();
    expect(next.value).toMatchObject({ sources: { biometric: "not_configured" } });
    expect(deps.board).toHaveBeenCalledTimes(1);
    expect(deps.biometric).toHaveBeenCalledTimes(1);
    expect((await feed.next()).done).toBe(true);
  });

  it("refreshes only changed rows, never retaining a removed worker or the old order", async () => {
    const { read, board } = fixture();
    const previous = await read();
    const unchanged = await read();
    expect(unchanged.rowKeys).toEqual(previous.rowKeys);
    expect(mergeShiftChanges(previous, { ...unchanged, workers: [] }).workers[0]).toBe(previous.workers[0]);
    board.assignments[0].startTime = "09:00";
    const changed = await read();
    expect(changed.rowKeys).not.toEqual(previous.rowKeys);
    expect(mergeShiftChanges(previous, changed)).toEqual(changed);
    expect(mergeShiftChanges(previous, { ...changed, workers: [], rowKeys: [] }).workers).toEqual([]);
    expect(() => mergeShiftChanges(previous, { ...changed, workers: [] })).toThrow("Incomplete");
  });
  it("localizes only the displayed roster data, including location and supervisor aliases", async () => {
    const { board, read } = fixture();
    Object.assign(board.workers[0], { departmentId: 5 });
    Object.assign(board.assignments[0], { jobTitleId: 3, jobTitleName: "فني" });
    Object.assign(board.destinations, {
      jobTitles: [{ id: 3, titleAr: "فني", titleEn: "Technician", titleUr: "ٹیکنیشن" }],
    });
    Object.assign(board.destinations.centers[0], { nameEn: "Center" });
    Object.assign(board.destinations.departments[0], { nameEn: "Kitchen", nameUr: "باورچی خانہ" });
    const alias = (entityType: string, entityId: number, source: string, value: string) =>
      ({ id: 1, entityType, entityId, fieldName: rosterNameKey(source), language: "ur", value });
    Object.assign(board, { rosterAliases: [
      alias("shift_center", 1, "مركز", "مرکز"),
      alias("shift_location", 11, "موقع", "مقام"),
      alias("shift_supervisor", 12, "مشرف", "نگران"),
      alias("shift_supervisor", 13, "مشرف", "wrong user"),
      alias("shift_center", 2, "قديم", "stale label"),
    ] });
    const ur = await read(undefined, { language: "ur", center: "مركز" });
    expect(ur.filters.centers).toEqual([{ id: 1, name: "مرکز" }, { id: 2, name: "آخر" }]);
    expect(ur.filters.locations).toEqual([{ id: 11, name: "مقام" }]);
    expect(ur.filters.departments).toEqual([{ id: 5, name: "باورچی خانہ" }]);
    expect(ur.workers[0].departmentName).toBe("باورچی خانہ");
    expect(ur.workers[0].days[0].periods[0]).toMatchObject({
      costCenter: "مرکز", locationName: "مقام", departmentName: "باورچی خانہ",
      supervisorId: 12, supervisorName: "نگران", jobTitleId: 3, jobTitleName: "ٹیکنیشن",
    });
    expect(ur).not.toHaveProperty("rosterAliases");
    const en = await read(undefined, { language: "en", center: "1" });
    expect(en.workers[0].days[0].periods[0]).toMatchObject({
      costCenter: "Center", locationName: "موقع", departmentName: "Kitchen",
      supervisorName: "مشرف", jobTitleName: "Technician",
    });
    const ar = await read();
    expect(ar.workers[0].days[0].periods[0]).toMatchObject({
      costCenter: "مركز", departmentName: "قسم", supervisorName: "مشرف", jobTitleName: "فني",
    });
    await expect(read(undefined, { language: "en", center: "Center" })).rejects.toThrow("نطاق");
  });

  it("counts an overnight punch on its work date without crediting a standby period during policy fallback", async () => {
    const { board, deps, read } = fixture();
    Object.assign(board, {
      evaluationInputs: {
        effective: new Map([[7, {
          overtime: new Map([[date, { weeklyMinutes: 3420, mode: "weekly" }]]),
          compensated: new Set(),
        }]]),
      },
    });
    board.assignments[0].status = "confirmed";
    board.assignments.push({
      ...board.assignments[0], id: 2, startTime: "18:00", endTime: "01:00",
      ...{takeoverBackup: true},
    });
    deps.biometric.mockResolvedValue({
      state: "ready", linkedEmployeeIds: ["E7"],
      items: [{id: "out", employeeId: "E7", eventType: "check_out",
        eventTimeUtc: instant("00:30", "2026-11-30")}],
    });
    const result = await read();
    expect(result.workers[0].weekly?.operational).toMatchObject({
      attendedDays: 1, scheduledDays: 1, creditedMinutes: 570, remainingMinutes: 2850, partial: true,
    });
    expect(result.workers[0].days[1].movementCount).toBe(0);
  });
  it("reuses authorized paging before evidence, uses scoped worker IDs and includes language names", async () => {
    const { deps, read } = fixture();
    const board = await read(undefined, { offset: 32, search: "عامل" });
    expect(deps.board).toHaveBeenCalledWith({ id: 1, role: "admin" }, date, {
      weekStart: date,
      offset: 32,
      search: "عامل",
    });
    expect(deps.attendance).toHaveBeenCalledWith(
      [7],
      "2026-11-28",
      "2026-12-06",
    );
    expect(board.workers[0]).toMatchObject({
      nameEn: "Worker",
      nameUr: "کارکن",
      plannedMinutes: 540,
      actualMinutes: null,
    });
    expect(board.workers[0].days[0].periods[0].attendance.status).toBe(
      "unavailable",
    );
  });
  it("keeps approved permission separate from evidence of departure and classifies leave/rest by code", async () => {
    const { read } = fixture();
    const result = await read();
    expect(result.workers[0].days[0].permissions).toHaveLength(1);
    expect(
      result.workers[0].days[0].periods[0].attendance.checkOutUtc,
    ).toBeNull();
    expect(result.workers[0].days[1]).toMatchObject({
      kind: "leave",
      calendarCode: "SICK_LEAVE",
      label: "إجازة مرضية",
    });
    expect(result.workers[0].days[5].kind).toBe("weekly_rest");
  });
  it("never reads or exposes attendance/overtime for schedule-only permission", async () => {
    const { deps, read } = fixture();
    const result = await read({
      id: 12,
      role: "supervisor",
      permissions: ["schedule:read"],
    });
    expect(deps.attendance).not.toHaveBeenCalled();
    expect(deps.biometric).not.toHaveBeenCalled();
    expect(deps.overtime).not.toHaveBeenCalled();
    expect(result.sources).toMatchObject({
      biometric: "restricted",
      attendance: "restricted",
      overtime: "restricted",
    });
    expect(result.workers[0].days[0].periods[0].attendance).toMatchObject({
      checkInUtc: null,
      eventIds: [],
      issues: ["attendance_restricted"],
    });
  });
  it("uses authoritative attendance even when the biometric reader is disabled", async () => {
    const { deps, read } = fixture();
    deps.attendance.mockResolvedValue([
      {
        id: 3,
        workerId: 7,
        attendanceDate: date,
        checkInTime: instant("08:30"),
        checkOutTime: instant("15:00"),
      },
    ]);
    const result = await read();
    expect(result.workers[0].days[0].periods[0].attendance).toMatchObject({
      source: "attendance",
      actualMinutes: 390,
      earlyMinutes: 180,
    });
  });
  it("redacts a supervisor's attendance outside the effective worker-link dates", async () => {
    const { board, deps, read } = fixture();
    board.workers[0].supervisors[0].effectiveFrom = "2026-11-30";
    Object.assign(board, {
      evaluationInputs: {
        effective: new Map([
          [
            7,
            {
              overtime: new Map([
                [date, { weeklyMinutes: 3420, mode: "weekly" }],
              ]),
            },
          ],
        ]),
      },
    });
    deps.attendance.mockResolvedValue([
      {
        id: 3,
        workerId: 7,
        attendanceDate: date,
        checkInTime: instant("08:30"),
        checkOutTime: instant("15:00"),
      },
    ]);
    const result = await read({
      id: 12,
      role: "supervisor",
      permissions: ["schedule:read", "attendance:read", "overtime:read"],
    });
    expect(result.workers[0].weekly).toBeUndefined();
    expect(result.workers[0].days[0].biometricLinked).toBeUndefined();
    expect(result.workers[0].days[0].movements).toBeUndefined();
    expect(result.workers[0].days[0].periods[0].attendance).toMatchObject({
      source: null,
      actualMinutes: null,
      eventIds: [],
      issues: ["attendance_out_of_scope"],
    });
  });
  it("rejects incompatible filter hierarchy before any source data is read", async () => {
    const { read, deps } = fixture();
    await expect(
      read(undefined, { center: "1", locationId: 22 }),
    ).rejects.toThrow("نطاق");
    expect(deps.attendance).not.toHaveBeenCalled();
    expect(deps.biometric).not.toHaveBeenCalled();
  });
  it("returns dependent filter metadata and matching period destinations", async () => {
    const { read } = fixture();
    const result = await read(undefined, { center: "1", locationId: 11 });
    expect(result.filters.locations).toEqual([{ id: 11, name: "موقع" }]);
    expect(result.filters.departments).toEqual([{ id: 5, name: "قسم" }]);
    expect(result.workers[0].days[0].periods[0].jobTitleName).toBeNull();
  });
  it("does not attribute biometric observations by a duplicated employee number", async () => {
    const { board, deps, read } = fixture();
    board.workers.push({ ...structuredClone(worker), id: 8 });
    deps.biometric.mockResolvedValue({
      state: "ready",
      linkedEmployeeIds: ["E7"],
      items: [
        {
          id: "i",
          employeeId: "E7",
          eventType: "check_in",
          eventTimeUtc: instant("08:30"),
        },
        {
          id: "o",
          employeeId: "E7",
          eventType: "check_out",
          eventTimeUtc: instant("18:00"),
        },
      ],
    });
    const result = await read();
    expect(result.workers[0].days[0].periods[0].attendance).toMatchObject({
      source: null,
      actualMinutes: null,
      issues: ["ambiguous_worker_identity"],
    });
  });
  it("displays the planned week when an optional source never responds", async () => {
    vi.useFakeTimers();
    try {
      const { deps, read } = fixture();
      deps.biometric.mockImplementation(() => new Promise(() => {}));
      deps.overtime.mockImplementation(() => new Promise(() => {}));
      const page = read();
      await vi.advanceTimersByTimeAsync(9_000);
      const result = await page;
      expect(result.sources).toMatchObject({
        biometric: "unavailable", overtime: "unavailable", attendance: "ready",
      });
      expect(result.workers[0].days[0].periods[0]).toMatchObject({
        plannedMinutes: 540, attendance: { status: "unavailable", actualMinutes: null },
      });
      expect(deps.biometric).toHaveBeenCalledTimes(1);
      expect(deps.attendance).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
  it("does not scan any attendance or overtime sources for an empty page", async () => {
    const { board, deps, read } = fixture();
    board.workers = [];
    board.assignments = [];
    board.totalWorkers = 0;
    expect((await read()).workers).toEqual([]);
    expect(deps.attendance).not.toHaveBeenCalled();
    expect(deps.biometric).not.toHaveBeenCalled();
    expect(deps.overtime).not.toHaveBeenCalled();
  });
  it("keeps source failures distinct from missing punches", async () => {
    const { deps, read } = fixture();
    deps.attendance.mockRejectedValue(new Error("offline"));
    deps.overtime.mockRejectedValue(new Error("offline"));
    deps.biometric.mockResolvedValue({
      state: "unavailable",
      items: [],
      linkedEmployeeIds: [],
    });
    const result = await read();
    expect(result.sources).toMatchObject({
      biometric: "unavailable",
      attendance: "unavailable",
      overtime: "unavailable",
    });
    expect(
      result.workers[0].days[0].periods[0].attendance.actualMinutes,
    ).toBeNull();
  });
  it("exposes original scoped observations on an unscheduled day without inventing a shift", async () => {
    const { board, deps, read } = fixture();
    board.assignments = [];
    deps.biometric.mockResolvedValue({
      state: "ready",
      linkedEmployeeIds: ["E7"],
      items: [
        {
          id: "i",
          employeeId: "E7",
          eventType: "check_in",
          eventTimeUtc: instant("08:30", "2026-12-01"),
          pin: "secret identity",
          deviceName: "secret device",
        },
        {
          id: "o",
          employeeId: "E7",
          eventType: "check_out",
          eventTimeUtc: instant("10:00", "2026-12-01"),
          pin: "secret identity",
          deviceName: "secret device",
        },
      ],
    });
    const result = await read();
    const day = result.workers[0].days[2];
    expect(day).toMatchObject({
      kind: "unplanned",
      periods: [],
      movementCount: 2,
      unmatchedPunches: 2,
    });
    expect(day.movements).toEqual([
      {
        id: "i",
        eventType: "check_in",
        eventTimeUtc: instant("08:30", "2026-12-01"),
      },
      {
        id: "o",
        eventType: "check_out",
        eventTimeUtc: instant("10:00", "2026-12-01"),
      },
    ]);
    expect(JSON.stringify(day)).not.toContain("secret");
    expect(result.workers[0].actualMinutes).toBeNull();
  });
  it("caps a day movement list and includes its full count", async () => {
    const { deps, read } = fixture();
    deps.biometric.mockResolvedValue({
      state: "ready",
      linkedEmployeeIds: ["E7"],
      items: Array.from({ length: 101 }, (_, id) => ({
        id: String(id),
        employeeId: "E7",
        eventType: "check_in",
        eventTimeUtc: instant("08:30"),
      })),
    });
    const day = (await read()).workers[0].days[0];
    expect(day.movements).toHaveLength(100);
    expect(day.movementCount).toBe(101);
  });
  it("omits raw movements for schedule-only permission and outside supervisor assignment dates", async () => {
    const { board, deps, read } = fixture();
    deps.biometric.mockResolvedValue({
      state: "ready",
      linkedEmployeeIds: ["E7"],
      items: [
        {
          id: "i",
          employeeId: "E7",
          eventType: "check_in",
          eventTimeUtc: instant("08:30"),
        },
      ],
    });
    expect(
      (
        await read({
          id: 12,
          role: "supervisor",
          permissions: ["schedule:read"],
        })
      ).workers[0].days[0],
    ).not.toHaveProperty("movements");
    board.workers[0].supervisors[0].effectiveFrom = "2026-11-30";
    expect(
      (
        await read({
          id: 12,
          role: "supervisor",
          permissions: ["schedule:read", "attendance:read"],
        })
      ).workers[0].days[0],
    ).not.toHaveProperty("movements");
  });
  it("explains an unlinked worker while preserving valid stored attendance fallback", async () => {
    const { deps, read } = fixture();
    deps.biometric.mockResolvedValue({
      state: "ready",
      linkedEmployeeIds: [],
      items: [],
    });
    expect(
      (await read()).workers[0].days[0].periods[0].attendance.issues,
    ).toContain("biometric_worker_unlinked");
    deps.attendance.mockResolvedValue([
      {
        id: 7,
        workerId: 7,
        attendanceDate: date,
        checkInTime: instant("08:30"),
        checkOutTime: instant("18:00"),
      },
    ]);
    expect(
      (await read()).workers[0].days[0].periods[0].attendance,
    ).toMatchObject({ source: "attendance", status: "completed", issues: [] });
  });
  it("keeps official timeless day decisions separate and flags only conflicting observed periods", async () => {
    const { board, deps, read } = fixture();
    deps.now=()=>Date.parse("2026-12-02T12:00:00Z");
    board.assignments.push({ ...assignment, id: 2, workDate: "2026-12-01" });
    deps.attendance.mockResolvedValue([
      {
        id: 50,
        workerId: 7,
        attendanceDate: "2026-12-01",
        checkInTime: null,
        checkOutTime: null,
        status: "absent",
      },
    ]);
    deps.biometric.mockResolvedValue({
      state: "ready",
      linkedEmployeeIds: ["E7"],
      items: [date, "2026-12-01"].flatMap((day, index) => [
        {
          id: `i${index}`,
          employeeId: "E7",
          eventType: "check_in",
          eventTimeUtc: instant("08:30", day),
        },
        {
          id: `o${index}`,
          employeeId: "E7",
          eventType: "check_out",
          eventTimeUtc: instant("18:00", day),
        },
      ]),
    });
    const result = await read();
    const days = result.workers[0].days;
    expect(days[0].periods[0].attendance.status).toBe("completed");
    expect(days[0].recordedDayStates).toEqual([]);
    expect(days[2].recordedDayStates).toEqual([{ id: 50, status: "absent" }]);
    expect(days[2].periods[0].attendance).toMatchObject({
      status: "needs_review",
      actualMinutes: null,
      issues: ["recorded_absence_conflict"],
    });
  });
  it("shows a recorded daily exemption without inventing any shift attendance or exposing it outside scope", async () => {
    const { board, deps, read } = fixture();
    deps.attendance.mockResolvedValue([
      {
        id: 51,
        workerId: 7,
        attendanceDate: date,
        checkInTime: null,
        checkOutTime: null,
        status: "excused",
      },
    ]);
    const day = (await read()).workers[0].days[0];
    expect(day.recordedDayStates).toEqual([{ id: 51, status: "excused" }]);
    expect(day.periods[0].attendance).toMatchObject({
      status: "unavailable",
      source: null,
      actualMinutes: null,
    });
    board.workers[0].supervisors[0].effectiveFrom = "2026-11-30";
    expect(
      (
        await read({
          id: 12,
          role: "supervisor",
          permissions: ["schedule:read", "attendance:read"],
        })
      ).workers[0].days[0],
    ).not.toHaveProperty("recordedDayStates");
    expect(
      (
        await read({
          id: 12,
          role: "supervisor",
          permissions: ["schedule:read"],
        })
      ).workers[0].days[0],
    ).not.toHaveProperty("recordedDayStates");
  });
});
