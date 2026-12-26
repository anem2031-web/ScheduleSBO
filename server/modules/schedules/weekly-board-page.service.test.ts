import { beforeEach, describe, expect, it, vi } from "vitest";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import { getTableName, type SQL } from "drizzle-orm";
import { DEFAULT_POLICY_RULES } from "../../../shared/work-policy";
import { getShiftsBoard } from "../shifts/shifts.service";
const mocks = vi.hoisted(() => ({
  getDb: vi.fn(),
  absences: vi.fn(),
  policy: vi.fn(),
}));
vi.mock("../../shared/db", () => ({ getDb: mocks.getDb }));
vi.mock("../policies/policy-storage", async (importOriginal) => ({
  ...await importOriginal<typeof import("../policies/policy-storage")>(),
  getPolicyForDate: mocks.policy,
}));
vi.mock("../leaves/approved-absence", () => ({
  approvedAbsencesForWorkers: mocks.absences,
}));
import {
  getOperationalShiftsPage,
  getWeeklyBoardComplete,
  getWeeklyBoardExport,
  getWeeklyBoardPage,
  normalizeWeeklyPage,
  weeklyWorkerFilterCondition,
  weeklyWorkerScopeCondition,
} from "./weekly-board-page.service";
const centers = [
  { id: 1, code: "FOOD", nameAr: "المطاعم", isActive: true },
  { id: 2, code: "OFFICE", nameAr: "الإدارة", isActive: true },
];
const dialect = new MySqlDialect();
const compile = (condition: SQL) => dialect.sqlToQuery(condition);
const week = "2026-10-18",
  end = "2026-10-24";
const row = {
  worker: {
    id: 7,
    nameAr: "كوكن",
    employeeId: "EMP7",
    departmentId: 6,
    locationId: 22,
    jobTitleId: 32,
  },
  settings: { branch: "2", requiredHoursPerDay: "9", weeklyRestDay: 5 },
  departmentName: "المكتب",
};
const sites = [
  { id: 11, nameAr: "مطعم", isActive: true },
  { id: 22, nameAr: "مكتب", isActive: true },
];
const depts = [
  { id: 5, nameAr: "كاشير", isActive: true },
  { id: 6, nameAr: "المكتب", isActive: true },
];
const jobs = [
  { id: 31, titleAr: "كاشير", departmentId: 5, isActive: true },
  { id: 32, titleAr: "بوفيه", departmentId: 6, isActive: true },
];
const assignments = [
  {
    id: 1,
    workerId: 7,
    supervisorId: 12,
    costCenterId: 2,
    locationId: 22,
    departmentId: 6,
    jobTitleId: 32,
    workDate: week,
    startTime: "07:00:00",
    endTime: "14:00:00",
    plannedMinutes: 420,
  },
  {
    id: 2,
    workerId: 7,
    supervisorId: 99,
    costCenterId: 1,
    locationId: 11,
    departmentId: 5,
    jobTitleId: 31,
    workDate: week,
    startTime: "19:00:00",
    endTime: "00:30:00",
    plannedMinutes: 330,
  },
];
type QueryRecord = {
  table: string;
  fields?: any;
  condition?: SQL;
  limit?: number;
  offset?: number;
};
function fixture(
  selected: any[] = [row],
  overrides: Record<string, any[]> = {},
) {
  const records: QueryRecord[] = [];
  const values: Record<string, any[]> = {
    branches: centers,
    locations: sites,
    departments: depts,
    job_titles: jobs,
    branch_locations: [
      { branchId: 1, locationId: 11 },
      { branchId: 2, locationId: 22 },
    ],
    location_departments: [
      { departmentId: 5, locationId: 11 },
      { departmentId: 6, locationId: 22 },
    ],
    shift_assignments: assignments,
    schedule_periods: [],
    supervisor_assignments: [
      {
        link: {
          workerId: 7,
          supervisorId: 12,
          effectiveFrom: "2026-01-01",
          effectiveTo: null,
        },
        id: 12,
        name: "مدير المكتب",
        isActive: true,
      },
      {
        link: {
          workerId: 7,
          supervisorId: 99,
          effectiveFrom: "2026-01-01",
          effectiveTo: null,
        },
        id: 99,
        name: "مدير المطعم",
        isActive: true,
      },
    ],
    worker_calendar: [
      {
        entry: { workerId: 7, date: "2026-10-19", requestId: 50 },
        code: "ANNUAL_LEAVE",
        label: "إجازة سنوية",
      },
    ],
    requests: [
      {
        id: 50,
        workerId: 7,
        leaveKind: "annual",
        status: "approved",
        startDate: "2026-09-23",
        endDate: "2026-10-25",
      },
    ],
    ...overrides,
  };
  const select = (fields?: any) => {
    const record: QueryRecord = { table: "", fields };
    const chain: any = {
      from(table: any) {
        record.table = getTableName(table);
        records.push(record);
        return chain;
      },
      where(condition: SQL) {
        record.condition = condition;
        return chain;
      },
      innerJoin: () => chain,
      leftJoin: () => chain,
      orderBy: () => chain,
      $dynamic: () => chain,
      limit(limit: number) {
        record.limit = limit;
        return chain;
      },
      offset(offset: number) {
        record.offset = offset;
        return chain;
      },
      then(resolve: any, reject: any) {
        const result =
          record.table === "workers"
            ? fields?.count
              ? [{ count: selected.length }]
              : fields?.branch
                ? [{ branch: "2" }]
                : selected
            : (values[record.table] ?? []);
        return Promise.resolve(result).then(resolve, reject);
      },
    };
    return chain;
  };
  mocks.getDb.mockResolvedValue({ select, selectDistinct: select });
  return records;
}
describe("server-paged destination-aware weekly roster", () => {
  it("localizes supervisor planning and export without changing canonical filters or IDs", async () => {
    fixture([{ ...row, worker: { ...row.worker, nameEn: "Khokan", nameUr: "کھوکن" } }], {
      branches: [centers[0], { ...centers[1], nameEn: "Office" }],
      departments: [depts[0], { ...depts[1], nameEn: "Support", nameUr: "معاونت" }],
      job_titles: [jobs[0], { ...jobs[1], titleEn: "Attendant" }],
    });
    const actor = { id: 12, role: "supervisor" as const };
    const en = await getWeeklyBoardPage(actor, week, { displayLanguage: "en" });
    expect(en.workers[0]).toMatchObject({ id: 7, name: "Khokan", departmentName: "Support", jobTitleName: "Attendant", costCenter: "Office" });
    expect(en.centers).toContain("الإدارة");
    expect(en.displayLabels?.centers[2]).toBe("Office");
    expect(en.assignments[0]).toMatchObject({ costCenterId: 2, costCenter: "Office", departmentName: "Support" });
    const ur = await getWeeklyBoardExport(actor, week, { center: "الإدارة", displayLanguage: "ur" });
    expect(ur.workers[0]).toMatchObject({ name: "کھوکن", departmentName: "معاونت", jobTitleName: "بوفيه" });
    expect(ur.assignments.map(a => a.costCenterId)).toEqual([2]);
    const ar = await getWeeklyBoardPage(actor, week, { displayLanguage: "ar" });
    expect(ar.workers[0].name).toBe("كوكن");
    expect(ar.displayLabels).toBeUndefined();
  });

  beforeEach(() => {
    vi.resetAllMocks();
    mocks.absences.mockResolvedValue(new Map());
    mocks.policy.mockResolvedValue(null);
  });
  it("returns effective daily targets and only the latest dated rest decision for the policy-era planner", async () => {
    mocks.policy.mockResolvedValue({ id: 1, rules: { breakMinutes: 30 } });
    fixture([row], {
      worker_policy_hours: [
        { workerId: 7, effectiveFrom: "2026-10-21", requiredMinutes: 570, breakMinutes: null, weeklyRestDay: 5 },
      ],
      worker_calendar: [
        {
          entry: { id: 3, workerId: 7, date: "2026-10-23" },
          code: "REST",
          label: "راحة أسبوعية",
        },
        {
          entry: { id: 4, workerId: 7, date: "2026-10-23" },
          code: "WORKDAY_OVERRIDE",
          label: "دوام بدل الراحة",
        },
      ],
    });
    const board = await getWeeklyBoardPage({ id: 1, role: "admin" }, week);
    expect(board.workers[0].requiredMinutesByDate).toMatchObject({
      "2026-10-18": 540,
      "2026-10-21": 570,
    });
    expect(board.workers[0].policyActiveDates).toHaveLength(7);
    expect(board.workers[0].policyBreakMinutesByDate[week]).toBe(30);
    expect(board.workers[0].calendar).toHaveLength(1);
    expect(board.workers[0].calendar[0].code).toBe("WORKDAY_OVERRIDE");
  });
  it("rejects invalid weeks, pages, IDs and grants before database reads", async () => {
    expect(normalizeWeeklyPage()).toMatchObject({ offset: 0, limit: 32 });
    for (const input of [
      { limit: 101 },
      { offset: -1 },
      { workerIds: [], search: "x".repeat(101) },
    ])
      await expect(
        getWeeklyBoardPage({ id: 1, role: "admin" }, week, input),
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      getWeeklyBoardPage({ id: 1, role: "admin" }, "2026-10-17"),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      getWeeklyBoardPage({ id: 2, role: "guard", permissions: [] }, week),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      getWeeklyBoardExport(
        { id: 2, role: "hr_admin", permissions: ["schedule:read"] },
        week,
      ),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(mocks.getDb).not.toHaveBeenCalled();
  });
  it("returns worker-specific effective breaks per date instead of applying a future card value to the whole week", async () => {
    mocks.policy.mockResolvedValue({ id: 1, rules: { breakMinutes: 30 } });
    fixture([row], {
      worker_policy_hours: [
        { workerId: 7, effectiveFrom: "2026-10-21", requiredMinutes: 540, breakMinutes: 45, weeklyRestDay: 5 },
      ],
    });
    const board = await getWeeklyBoardPage({ id: 1, role: "admin" }, week);
    expect(board.workers[0].policyBreakMinutesByDate).toMatchObject({
      "2026-10-18": 30,
      "2026-10-21": 45,
    });
    expect(board.workers[0].cardBreakMinutesByDate).toMatchObject({
      "2026-10-18": null,
      "2026-10-21": 45,
    });
  });
  it("allows linked supervisors across primary centers without broadening their links", () => {
    const query = compile(
      weeklyWorkerScopeCondition(
        { id: 12, role: "supervisor", accessScope: { costCenterIds: [1] } },
        centers,
        week,
        end,
      ),
    );
    expect(query.sql).toContain(
      "`supervisor_assignments`.`workerId` = `workers`.`id`",
    );
    expect(query.params).toContain(12);
    expect(query.params).toContain(end);
    expect(query.sql).not.toContain("`worker_schedule_settings`.`branch` in");
    expect(
      compile(
        weeklyWorkerScopeCondition(
          { id: 12, role: "supervisor", accessScope: { costCenterIds: [] } },
          centers,
          week,
          end,
        ),
      ).sql,
    ).toContain("1 = 0");
  });
  it("limits scoped accounts to primary or actual centers and worker accounts to themselves", () => {
    const query = compile(
      weeklyWorkerScopeCondition(
        { id: 2, role: "hr_admin", accessScope: { costCenterIds: [1] } },
        centers,
        week,
        end,
      ),
    );
    expect(query.sql).toContain("`worker_schedule_settings`.`branch` in");
    expect(query.sql).toContain("`shift_assignments`.`costCenterId` in");
    expect(query.params).not.toContain("OFFICE");
    const self = compile(
      weeklyWorkerScopeCondition(
        { id: 25, role: "worker" },
        centers,
        week,
        end,
      ),
    );
    expect(self.sql).toContain("`workers`.`userId` = ?");
    expect(self.params).toContain(25);
  });
  it("filters actual periods, falling back to primary only when unassigned", () => {
    const query = compile(
      weeklyWorkerFilterCondition(
        { center: "المطاعم", search: "%EMP_7", workerIds: [7] },
        centers,
        week,
        end,
        "export",
      )!,
    );
    expect(query.sql).toContain("not exists");
    expect(query.sql).toContain("`shift_assignments`.`costCenterId` = ?");
    expect(query.sql.match(/locate\(/g)).toHaveLength(5);
    expect(query.sql).not.toContain(" like ");
    expect(query.params).toContain("%emp_7");
    expect(
      compile(weeklyWorkerFilterCondition({ workerIds: [] }, centers)!).sql,
    ).toBe("1 = 0");
  });
  it("keeps primary workers eligible while planning and linked shared workers eligible before their first destination shift", () => {
    const planning = compile(
      weeklyWorkerFilterCondition({ center: "المطاعم" }, centers, week, end)!,
    );
    expect(planning.sql).toContain("`worker_schedule_settings`.`branch` in");
    expect(planning.sql).toContain("`shift_assignments`.`costCenterId` = ?");
    expect(planning.sql).not.toContain("not exists");
    const linkedCandidates = weeklyWorkerFilterCondition(
      { center: "المطاعم" },
      centers,
      week,
      end,
      "planning",
      true,
    );
    expect(linkedCandidates).toBeUndefined();
    const scope = compile(
      weeklyWorkerScopeCondition(
        { id: 12, role: "supervisor", accessScope: { costCenterIds: [1] } },
        centers,
        week,
        end,
      ),
    );
    expect(scope.sql).toContain("`supervisor_assignments`.`supervisorId` = ?");
    expect(scope.params).toContain(12);
  });
  it("uses the shifts order for supervisor planning without dropping planning destinations", async () => {
    const records = fixture([{ ...row, worker: { ...row.worker, nameEn: "Khokan" } }]);
    const board = await getWeeklyBoardPage(
      { id: 12, role: "supervisor", accessScope: { costCenterIds: [1] } },
      week, { sortLanguage: "en", limit: 15, offset: 15 },
    );
    const page = records.find(record => record.table === "workers" && record.limit);
    expect(page).toMatchObject({ limit: 15, offset: 15 });
    expect(page?.fields.leadsTeam).toBeDefined();
    expect(board.workers[0].name).toBe("Khokan");
    expect(board.destinations.centers.map(c => c.id)).toEqual([1]);
    expect(board.assignments).toHaveLength(2);
    const admin = await getWeeklyBoardPage({ id: 1, role: "admin" }, week, { sortLanguage: "en" });
    expect(admin.workers[0].name).toBe(row.worker.nameAr);
  });
  it("applies identical SQL before paging/counts and retains both jobs for unified hours", async () => {
    const records = fixture();
    const board = await getWeeklyBoardPage(
      { id: 12, role: "supervisor", accessScope: { costCenterIds: [1] } },
      week,
      { center: "المطاعم", offset: 32 },
    );
    const reads = records.filter((record) => record.table === "workers");
    expect(compile(reads[0].condition!)).toEqual(compile(reads[1].condition!));
    expect(reads[0]).toMatchObject({ limit: 32, offset: 32 });
    expect(board.assignments.map((item) => item.jobTitleName)).toEqual([
      "بوفيه",
      "كاشير",
    ]);
    expect(
      board.assignments.reduce((sum, item) => sum + item.plannedMinutes, 0),
    ).toBe(750);
    expect(board.destinations.centers.map((center) => center.id)).toEqual([1]);
    expect(board.workers[0]).toMatchObject({
      costCenterId: 2,
      locationId: 22,
      jobTitleId: 32,
      jobTitleName: "بوفيه",
    });
    expect(board.workers[0].calendar[0]).toMatchObject({
      label: "إجازة سنوية V27",
      annualLeaveDay: 27,
      annualLeaveStartDate: "2026-09-23",
    });
  });
  it("removes pagination for a shifts download while retaining the same supervisor scope", async () => {
    const actor = { id: 12, role: "supervisor", permissions: ["schedule:read", "schedule:export"] };
    const ordinary = fixture();
    await getOperationalShiftsPage(actor, week, { language: "en" });
    const visible = ordinary.find(row => row.fields?.worker)!;
    const exported = fixture();
    await getOperationalShiftsPage(actor, week, { language: "en" }, true);
    const all = exported.find(row => row.fields?.worker)!;
    expect(visible.fields?.rosterGroup).toBeUndefined();
    const groupSql = compile(all.fields?.rosterGroup.sql).sql;
    expect(groupSql).toContain("إدارة المطاعم");
    expect(groupSql).toContain("عامل مطعم");
    expect(visible.limit).toBe(15);
    expect(all.limit).toBeUndefined();
    expect(compile(all.condition!)).toEqual(compile(visible.condition!));
    await expect(getOperationalShiftsPage({ ...actor, permissions: ["schedule:read"] }, week, {}, true))
      .rejects.toMatchObject({ code: "FORBIDDEN" });
  });
  it("exports all selected-center periods and true destinations without page truncation", async () => {
    const records = fixture();
    const board = await getWeeklyBoardExport({ id: 1, role: "admin" }, week, {
      center: "المطاعم",
    });
    expect(
      records.find((record) => record.fields?.worker)?.limit,
    ).toBeUndefined();
    expect(board.assignments).toHaveLength(1);
    expect(board.assignments[0]).toMatchObject({
      costCenterId: 1,
      locationId: 11,
      departmentId: 5,
      jobTitleId: 31,
      jobTitleName: "كاشير",
      supervisorName: "مدير المطعم",
    });
  });
  it("denies a forged center filter or export outside a scoped supervisor's destination grant", async () => {
    fixture();
    const actor = {
      id: 12,
      role: "supervisor",
      permissions: ["schedule:read", "schedule:export"],
      accessScope: { costCenterIds: [1] },
    };
    await expect(
      getWeeklyBoardPage(actor, week, { center: "الإدارة" }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      getWeeklyBoardExport(actor, week, { center: "2" }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
  it("requires a single known center for export, including scoped HR calls that omit the UI filter", async () => {
    const actor = {
      id: 2,
      role: "hr_admin",
      permissions: ["schedule:read", "schedule:export"],
      accessScope: { costCenterIds: [1] },
    };
    await expect(getWeeklyBoardExport(actor, week)).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    await expect(
      getWeeklyBoardExport(actor, week, { center: " " }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(mocks.getDb).not.toHaveBeenCalled();
    fixture();
    await expect(
      getWeeklyBoardExport({ id: 1, role: "admin" }, week, {
        center: "غير موجود",
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
  it("reads an explicitly empty saved restaurant task without restoring the primary office task", async () => {
    fixture([row], {
      shift_assignments: [{ ...assignments[1], jobTitleId: null }],
    });
    const board = await getWeeklyBoardPage({ id: 1, role: "admin" }, week);
    expect(board.assignments[0]).toMatchObject({
      costCenterId: 1,
      departmentId: 5,
      jobTitleId: null,
      jobTitleName: "مهمة غير محددة",
    });
  });
  it("resolves legacy destinations and uses identical complete-board scope", async () => {
    fixture([row], {
      shift_assignments: [
        {
          ...assignments[0],
          costCenterId: null,
          locationId: null,
          jobTitleId: null,
        },
      ],
    });
    const board = await getWeeklyBoardComplete({ id: 1, role: "admin" }, week);
    expect(board.assignments[0]).toMatchObject({
      costCenterId: 2,
      locationId: 22,
      jobTitleId: 32,
    });
  });
  it("does not load assignments or calendars for an empty page", async () => {
    const records = fixture([]);
    const board = await getWeeklyBoardPage({ id: 1, role: "admin" }, week);
    expect(board.workers).toEqual([]);
    expect(board.assignments).toEqual([]);
    expect(
      records.some((record) =>
        ["shift_assignments", "worker_calendar"].includes(record.table),
      ),
    ).toBe(false);
    expect(mocks.absences).not.toHaveBeenCalled();
  });
  it("reuses the dated plan and the attendance scan across the entire December 6 Shifts page", async () => {
    const weekStart = "2026-12-06";
    mocks.policy.mockResolvedValue({ id: 1, rules: DEFAULT_POLICY_RULES });
    const people = Array.from({ length: 32 }, (_, i) => ({
      ...row, worker: { ...row.worker, id: i + 1, employeeId: "TEST" + (i + 1) },
    }));
    const records = fixture(people, {
      worker_calendar: [],
      worker_overtime_policies: [
        {
          workerId: 7,
          effectiveFrom: weekStart,
          mode: "weekly",
          weeklyMinutes: 3420,
        },
        {
          workerId: 8,
          effectiveFrom: weekStart,
          mode: "weekly",
          weeklyMinutes: 3060,
        },
      ],
      shift_assignments: people.map(({ worker }) => ({
        ...assignments[0], workerId: worker.id, id: worker.id,
        workDate: weekStart, status: "confirmed", breakMinutes: 0,
      })),
    });
    const attendance = vi.fn().mockResolvedValue([]);
    const biometric = vi.fn().mockResolvedValue({
      state: "ready", linkedEmployeeIds: ["TEST7"],
      items: [
        { id: "1", employeeId: "TEST7", eventType: "check_in", eventTimeUtc: "2026-12-06T04:00:00Z" },
        { id: "2", employeeId: "TEST7", eventType: "check_out", eventTimeUtc: "2026-12-06T11:00:00Z" },
      ],
    });
    const board = await getShiftsBoard({ id: 1, role: "admin" }, { weekStart }, {
      board: getOperationalShiftsPage,
      attendance, biometric, overtime: async () => [],
      now: () => Date.parse("2026-12-13T07:00:00Z"),
    });
    expect(board.workers).toHaveLength(32);
    expect(board.sources.policyUnavailable).toBeUndefined();
    expect(board).not.toHaveProperty("evaluationInputs");
    expect(board.workers[6].days[0].periods[0].attendance.checkInUtc).toContain("04:00");
    expect(board.workers[6].days[0].biometricLinked).toBe(true);
    expect(board.workers[6].weekly).toMatchObject({
      mode: "weekly",
      status: "closed",
      targetMinutes: 3420,
      plannedMinutes: 420,
      creditedMinutes: 420,
      actualMinutes: 420,
      remainingMinutes: 3000,
      extraMinutes: 0,
    });
    expect(board.workers[7].days[0].biometricLinked).toBe(false);
    expect(board.workers[7].weekly).toMatchObject({
      status: "unavailable",
      targetMinutes: 3060,
      creditedMinutes: null,
      remainingMinutes: null,
    });
    expect(board.workers[8].weekly).toBeUndefined();
    expect(
      records.filter((r) => r.table === "worker_overtime_policies"),
    ).toHaveLength(1);
    expect(
      records.filter((r) => r.table === "work_policy_reviews"),
    ).toHaveLength(0);
    expect(
      records.filter((r) => r.table === "worker_policy_hours"),
    ).toHaveLength(1);
    expect(records.filter((r) => r.table === "worker_calendar")).toHaveLength(
      1,
    );
    expect(mocks.absences).toHaveBeenCalledTimes(1);
    expect(attendance).toHaveBeenCalledTimes(1);
    expect(biometric).toHaveBeenCalledTimes(1);
    expect(mocks.policy.mock.calls.filter(([day]) => day === weekStart)).toHaveLength(1);
  });
  it("retains the full week behind a location filter but omits it outside a supervisor's center scope", async () => {
    mocks.policy.mockResolvedValue({ id: 1, rules: DEFAULT_POLICY_RULES });
    const records = fixture([row], {
      worker_calendar: [],
      worker_overtime_policies: [
        {
          workerId: 7,
          effectiveFrom: week,
          mode: "weekly",
          weeklyMinutes: 3420,
        },
      ],
      shift_assignments: assignments.map((p) => ({
        ...p,
        status: "confirmed",
        breakMinutes: 0,
      })),
    });
    const punch = (eventType: string, clock: string) => ({
      id: clock,
      employeeId: "EMP7",
      eventType,
      eventTimeUtc:
        (clock === "00:30" ? "2026-10-19" : week) + "T" + clock + ":00+03:00",
    });
    const read = (costCenterIds: number[]) =>
      getShiftsBoard(
        {
          id: 12,
          role: "supervisor",
          accessScope: { costCenterIds },
          permissions: ["schedule:read", "attendance:read", "overtime:read"],
        },
        { weekStart: week, locationId: 22 },
        {
          board: getOperationalShiftsPage,
          attendance: async () => [],
          overtime: async () => [],
          biometric: vi.fn().mockResolvedValue({
            state: "ready",
            linkedEmployeeIds: ["EMP7"],
            items: [
              punch("check_in", "07:00"),
              punch("break_out", "11:00"),
              punch("break_in", "11:10"),
              punch("check_out", "14:00"),
              punch("check_in", "19:00"),
              punch("check_out", "00:30"),
            ],
          }),
          now: () => Date.parse("2026-10-25T12:00:00Z"),
        },
      );
    const visible = (await read([1, 2])).workers[0];
    expect(visible.days[0].periods).toHaveLength(1);
    expect(visible.weekly).toMatchObject({
      plannedMinutes: 750,
      actualMinutes: 740,
      remainingMinutes: 2680,
    });
    const scoped = (await read([2])).workers[0];
    expect(scoped.weekly).toBeUndefined();
    expect(
      records.filter((r) => r.table === "work_policy_reviews"),
    ).toHaveLength(1);
  });
  it("loads settings for the full Shifts page in one query and skips history for an empty page", async () => {
    const records = fixture(Array.from({ length: 15 }, (_, i) => ({
      ...row,
      worker: { ...row.worker, id: i + 1 },
    })));
    const board = await getOperationalShiftsPage({ id: 1, role: "admin" }, week);
    expect(board.limit).toBe(15);
    expect(board.workers).toHaveLength(15);
    const history = records.filter(r => r.table === "worker_policy_hours");
    expect(history).toHaveLength(1);
    expect(compile(history[0].condition!).params).toContain(15);
    const empty = fixture([]);
    await getOperationalShiftsPage({ id: 1, role: "admin" }, week);
    expect(empty.some(r => r.table === "worker_policy_hours")).toBe(false);
  });
  it("uses the worker's translated title in Shifts and falls back to Arabic", async () => {
    const actor = { id: 1, role: "admin" as const };
    fixture([row], {
      job_titles: [{ ...jobs[1], titleAr: "مدير الإشراف", titleEn: "Supervisory Manager" }],
    });
    const en = await getOperationalShiftsPage(actor, week, { language: "en" });
    expect(en.workers[0].jobTitleName).toBe("Supervisory Manager");
    const ur = await getOperationalShiftsPage(actor, week, { language: "ur" });
    expect(ur.workers[0].jobTitleName).toBe("مدير الإشراف");
  });

  it("applies operational destination filters together before both pagination and counts", async () => {
    const records = fixture();
    const board = await getOperationalShiftsPage(
      { id: 1, role: "admin" },
      week,
      { center: "2", locationId: 22, departmentId: 6, offset: 32, limit: 32 },
    );
    const reads = records.filter((row) => row.table === "workers");
    expect(compile(reads[0].condition!)).toEqual(compile(reads[1].condition!));
    expect(reads[0]).toMatchObject({ offset: 32, limit: 32 });
    const query = compile(reads[0].condition!);
    expect(query.sql).toContain("`shift_assignments`.`locationId`");
    expect(query.sql).toContain("`shift_assignments`.`departmentId`");
    expect(query.params).toContain(22);
    expect(query.params).toContain(6);
    expect(board.workers[0].calendar[0].code).toBe("ANNUAL_LEAVE");
  });
  it("uses the same uniquely inferred legacy site in operational filtering and returned destinations", async () => {
    const records = fixture(
      [{ ...row, worker: { ...row.worker, locationId: null } }],
      { shift_assignments: [{ ...assignments[0], locationId: null }] },
    );
    const board = await getOperationalShiftsPage(
      { id: 1, role: "admin" },
      week,
      { locationId: 22 },
    );
    expect(board.workers[0].locationId).toBe(22);
    expect(board.assignments[0].locationId).toBe(22);
    const query = compile(
      records.find((row) => row.fields?.worker)!.condition!,
    );
    expect(query.sql).toContain("case when count(*) = 1");
    expect(query.sql).toContain(
      "`shifts_filter_department`.`departmentId` = `workers`.`departmentId`",
    );
    expect(query.sql).toContain("`shifts_filter_branch`.`branchId`");
  });
  it("leaves legacy planning calendar output unchanged and validates new optional IDs", async () => {
    fixture();
    const board = await getWeeklyBoardPage({ id: 1, role: "admin" }, week);
    expect(board.workers[0].calendar[0]).not.toHaveProperty("code");
    for (const input of [
      { locationId: 0 },
      { departmentId: -1 },
      { locationId: 1.5 },
    ])
      expect(() => normalizeWeeklyPage(input)).toThrow();
  });
});
