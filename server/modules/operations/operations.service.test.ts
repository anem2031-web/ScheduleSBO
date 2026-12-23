import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("./operations.repository", () => ({
  supervisorWorkerIds: vi.fn(),
  dayWorkers: vi.fn(),
  dayAttendance: vi.fn(),
  dayAssignments: vi.fn(),
  dayCalendar: vi.fn(),
  pendingCorrections: vi.fn(),
  monthOvertimes: vi.fn(),
}));
import * as repo from "./operations.repository";
import * as evidence from "./attendance-evidence";
import { attendanceReport } from "./attendance-report";
import type { PolicyDayEvaluation } from "../policies/policy-evaluation";
import { calculatePolicyDay } from "../policies/policy-engine";
vi.mock("../leaves/approved-absence", async (original) => ({
  ...await original<typeof import("../leaves/approved-absence")>(),
  approvedAbsencesForWorkers: vi.fn(),
}));
import { approvedAbsencesForWorkers } from "../leaves/approved-absence";
import {
  assertDay,
  buildDailyRows,
  dailyOverview,
  reviewQueue,
  scopeFor,
} from "./operations.service";
import {
  isNavigationActive,
  navigationForRole,
} from "../../../shared/navigation";

const worker = {
  id: 12,
  name: "عامل",
  nameEn: "Worker",
  nameUr: "کارکن",
  employeeId: "12",
  department: "تشغيل",
  departmentEn: "Operations",
  departmentUr: null,
  requiredHours: "9",
  restDay: 5,
  costCenter: "حديقة",
};
const punch = {
  id: 1,
  workerId: 12,
  checkInTime: new Date("2026-10-18T03:00:00Z"),
  checkOutTime: new Date("2026-10-18T07:00:00Z"),
  actualHours: "4",
  status: "present",
} as any;

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(approvedAbsencesForWorkers).mockResolvedValue(new Map());
});

describe("daily operational scope", () => {
  it("shows an unassigned check-in in both reports without inventing a checkout or active shift", async () => {
    const viewer = {id:44, role:"supervisor" as const};
    const date = "2026-12-18";
    vi.mocked(repo.supervisorWorkerIds).mockResolvedValue([worker.id]);
    vi.mocked(repo.dayWorkers).mockResolvedValue([worker]);
    vi.mocked(repo.dayAttendance).mockResolvedValue([]);
    vi.mocked(repo.dayAssignments).mockResolvedValue([]);
    vi.mocked(repo.dayCalendar).mockResolvedValue([]);
    const entry = "2026-12-18T11:59:00Z";
    const input: PolicyDayEvaluation["input"] = {
      workDate: date, requiredMinutes: 540, periods: [],
      now: Date.parse("2026-12-18T15:00:00Z"), biometricComplete: true,
      punches: [{id:"unmatched",eventType:"check_in",eventTimeUtc:entry}],
    };
    const day = { input, result: calculatePolicyDay(input) } as PolicyDayEvaluation;
    const scan = vi.spyOn(evidence, "reportEvidence")
      .mockResolvedValueOnce({source:"partial",data:new Map()})
      .mockResolvedValue({source:"ready",data:new Map([[worker.id,new Map([[date,day]])]])});
    try {
      expect(await dailyOverview(viewer,date)).toMatchObject({
        source:"partial",rows:[],summary:{attended:null,late:null,onSite:null},
      });
      const overview = await dailyOverview(viewer,date);
      expect(overview.summary).toMatchObject({attended:1,onSite:0,late:0});
      expect(overview.rows[0]).toMatchObject({review:true,checkIn:new Date(entry),checkOut:null});
      expect((await attendanceReport(viewer,date,"today")).rows[0]).toMatchObject({
        first:entry,last:null,status:"present",review:true,
      });
      day.officialAbsent = true;
      expect((await dailyOverview(viewer,date)).rows[0]).toMatchObject({attended:false,conflict:true});
    } finally { scan.mockRestore(); }
  });
  it("rejects roles without operational access before querying data", async () => {
    await expect(
      scopeFor({ id: 1, role: "worker" }, "2026-10-18"),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(repo.supervisorWorkerIds).not.toHaveBeenCalled();
  });
  it("passes an empty supervisor scope to every query instead of exposing all workers", async () => {
    vi.mocked(repo.supervisorWorkerIds).mockResolvedValue([]);
    vi.mocked(repo.dayWorkers).mockResolvedValue([]);
    vi.mocked(repo.dayAttendance).mockResolvedValue([]);
    vi.mocked(repo.dayAssignments).mockResolvedValue([]);
    vi.mocked(repo.dayCalendar).mockResolvedValue([]);
    const result = await dailyOverview(
      { id: 44, role: "supervisor" },
      "2026-10-18",
    );
    expect(repo.supervisorWorkerIds).toHaveBeenCalledWith(44, "2026-10-18");
    expect(repo.dayWorkers).toHaveBeenCalledWith([], "2026-10-18");
    expect(repo.dayAttendance).toHaveBeenCalledWith("2026-10-18", []);
    expect(repo.dayAssignments).toHaveBeenCalledWith("2026-10-18", []);
    expect(repo.dayCalendar).toHaveBeenCalledWith("2026-10-18", []);
    expect(result.summary.workers).toBe(0);
  });
  it("scopes review records to a supervisor and does not grant attendance approval", async () => {
    vi.mocked(repo.supervisorWorkerIds).mockResolvedValue([12]);
    vi.mocked(repo.pendingCorrections).mockResolvedValue([]);
    vi.mocked(repo.monthOvertimes).mockResolvedValue([]);
    const result = await reviewQueue(
      { id: 44, role: "supervisor" },
      "2026-10",
      "2026-10-18",
    );
    expect(repo.pendingCorrections).toHaveBeenCalledWith([12]);
    expect(repo.monthOvertimes).toHaveBeenCalledWith("2026-10", [12]);
    expect(result.canApproveCorrections).toBe(false);
  });
  it("rejects impossible dates and invalid months", async () => {
    expect(() => assertDay("2026-02-30")).toThrow();
    expect(() => assertDay("not-a-date")).toThrow();
    expect(() => assertDay("2028-02-29")).not.toThrow();
    await expect(
      reviewQueue({ id: 1, role: "admin" }, "2026-13", "2026-10-18"),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
});

describe("daily hours have explicit meanings", () => {
  it("keeps late arrival visible after overtime and matches the nearest split period", () => {
    const periods = [
      { workerId: 12, plannedMinutes: 240, startTime: "06:00", endTime: "10:00" },
      { workerId: 12, plannedMinutes: 240, startTime: "16:00", endTime: "20:00" },
    ];
    const [late] = buildDailyRows([worker], [{ ...punch, status: "overtime", checkInTime: new Date("2026-10-18T03:15:00Z") }], periods, "2026-10-18");
    const [earlyEvening] = buildDailyRows([worker], [{ ...punch, status: "overtime", checkInTime: new Date("2026-10-18T12:55:00Z") }], periods, "2026-10-18");
    expect(late.isLate).toBe(true);
    expect(earlyEvening.isLate).toBe(false);
  });
  it("reconciles excused and make-up permissions with required and planned hours", () => {
    const permission = { id: 9, workDate: "2026-10-18", startTime: "07:00", endTime: "08:00", minutes: 60, mode: "excused" as const };
    const periods = [{ workerId: 12, plannedMinutes: 300, startTime: "06:00", endTime: "11:00" }];
    const [excused] = buildDailyRows([worker], [], periods, "2026-10-18", [], new Map([[12, { permissions: [permission], excusedMinutesByDate: new Map([["2026-10-18", 60]]) }]]));
    const [makeup] = buildDailyRows([worker], [], periods, "2026-10-18", [], new Map([[12, { permissions: [{ ...permission, mode: "make_up" }], excusedMinutesByDate: new Map() }]]));
    expect(excused).toMatchObject({ requiredHours: 8, plannedHours: 4, remainingToSchedule: 4 });
    expect(makeup).toMatchObject({ requiredHours: 9, plannedHours: 4, remainingToSchedule: 5 });
  });
  it("never turns planned hours into actual attendance", () => {
    const [row] = buildDailyRows(
      [worker],
      [],
      [{ workerId: 12, plannedMinutes: 300 }],
      "2026-10-18",
    );
    expect(row.actualHours).toBeNull();
    expect(row.plannedHours).toBe(5);
    expect(row.remainingToSchedule).toBe(4);
    expect(row.attended).toBe(false);
  });
  it("adds multiple completed attendance records without the gap between periods", () => {
    const later = {
      ...punch,
      id: 2,
      checkInTime: new Date("2026-10-18T15:00:00Z"),
      checkOutTime: new Date("2026-10-18T19:00:00Z"),
    };
    const [row] = buildDailyRows([worker], [punch, later], [], "2026-10-18");
    expect(row.actualHours).toBe(8);
    expect(row.onSite).toBe(false);
  });
  it("does not fabricate zero recorded hours for an open or incomplete record", () => {
    const [open] = buildDailyRows(
      [worker],
      [{ ...punch, checkOutTime: null, actualHours: null }],
      [],
      "2026-10-18",
    );
    expect(open.actualHours).toBeNull();
    expect(open.onSite).toBe(true);
    const [missing] = buildDailyRows(
      [worker],
      [{ ...punch, actualHours: null }],
      [],
      "2026-10-18",
    );
    expect(missing.actualHours).toBeNull();
  });
  it("excludes rest and approved calendar leave from the remaining schedule budget", () => {
    expect(
      buildDailyRows([worker], [], [], "2026-10-23")[0].remainingToSchedule,
    ).toBe(0);
    expect(
      buildDailyRows([worker], [], [], "2026-10-18", [
        { workerId: 12, code: "ANNUAL_LEAVE" },
      ])[0].remainingToSchedule,
    ).toBe(0);
    for (const code of [
      "REST",
      "REST_DAY",
      "WEEKLY_REST",
      "HOLIDAY",
      "PUBLIC_HOLIDAY",
    ]) {
      expect(
        buildDailyRows([worker], [], [], "2026-10-18", [
          { workerId: 12, code },
        ])[0].remainingToSchedule,
      ).toBe(0);
    }
  });
  it("keeps a morning late arrival visible after a normal evening attendance record", () => {
    const [row] = buildDailyRows(
      [worker],
      [
        { ...punch, status: "late" },
        { ...punch, id: 2 },
      ],
      [],
      "2026-10-18",
    );
    expect(row.status).toBe("present");
    expect(row.isLate).toBe(true);
  });
});

describe("simplified navigation", () => {
  it("includes the independent overtime task and keeps setup away from supervisors", () => {
    expect(navigationForRole("admin").map(row => row.path)).toContain("/attendance");
    expect(
      navigationForRole("supervisor").map((row) => row.path),
    ).not.toContain("/settings");
    expect(navigationForRole("unknown")).toEqual([]);
  });
  it("keeps worker details and attendance paths under their matching sidebar tasks", () => {
    expect(isNavigationActive("/workers/12?tab=duty", "/workers")).toBe(true);
    expect(isNavigationActive("/attendance", "/attendance")).toBe(true);
    expect(isNavigationActive("/attendance", "/dashboard")).toBe(false);
    expect(isNavigationActive("/supervisor-dashboard", "/dashboard")).toBe(
      true,
    );
    expect(isNavigationActive("/workers-extra", "/workers")).toBe(false);
  });
});
