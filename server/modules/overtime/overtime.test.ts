import { beforeEach, describe, expect, it, vi } from "vitest";
import { MySqlDialect } from "drizzle-orm/mysql-core";
vi.mock("../../shared/db", () => ({ getDb: vi.fn() }));
vi.mock("../../shared/worker-scope", () => ({
  assertWorkerInScope: vi.fn(),
  getScopedWorkerIdsInRange: vi.fn(),
}));
vi.mock("../schedules/assignments.service", () => ({
  recalcTimeBalance: vi.fn(),
}));
vi.mock("../policies/policy-storage", () => ({
  getPolicyForDate: vi.fn(),
  getEffectiveWorkerBreakMinutesByDate: vi.fn(),
  policyContentHash: (value: unknown) => JSON.stringify(value),
  reviewEvidenceHash: (issues: unknown[], policyId: number, period: unknown) => JSON.stringify([issues,policyId,period]),
  getEffectiveWorkerMinutesByDate: async () => new Map([["2026-10-18", 180]]),
}));
vi.mock("../policies/policy-evaluation", () => ({
  evaluateWorkersForRange: vi.fn(),
}));
import { getDb } from "../../shared/db";
import {
  assertWorkerInScope,
  getScopedWorkerIdsInRange,
} from "../../shared/worker-scope";
import {
  attendance,
  auditLogs,
  notifications,
  overtimes,
  requests,
  schedulePeriods,
  shiftAssignments,
} from "../../../drizzle/schema";
import {
  actualRegularMinutes,
  overtimeExtensionMinutes,
  overrunMinutes,
  shiftEndInstant,
} from "./overtime.rules";
import {
  approvedAttendanceForRange,
  attendanceCreditsForRange,
  queueBreakWork,
  createOvertime,
  decideOvertime,
  listOvertime,
  overtimePeriodOptions,
  reopenOvertime,
  reviewOvertime,
} from "./overtime.service";
import {
  assertFinalDecision,
  assertReopen,
  auditObject,
  finalDecisionReason,
  overtimeSourceSnapshot,
  wasReopened,
} from "./overtime-workflow";
import { summarizeWorkBudget } from "../workers/work-budget";
import {
  getPolicyForDate,
  getEffectiveWorkerBreakMinutesByDate,
} from "../policies/policy-storage";
import { evaluateWorkersForRange } from "../policies/policy-evaluation";
import { calculatePolicyDay } from "../policies/policy-engine";
import { settlementEvidence } from "./actual-settlement";

const admin = { id: 1, role: "admin", name: "الأدمن" };
const supervisor = { id: 12, role: "supervisor", name: "مشرف الصباح" };
const workDate = new Date("2026-10-18T00:00:00Z");
const assignment = {
  id: 11,
  workerId: 21,
  supervisorId: 12,
  periodId: 1,
  startTime: "06:00:00",
  endTime: "10:00:00",
  breakMinutes: 0,
  plannedMinutes: 240,
  workDate,
  status: "planned",
  costCenterId: 8,
};
const request = {
  id: 5,
  workerId: 21,
  assignmentId: 11,
  overtimeDate: workDate,
  status: "pending",
  reviewStatus: "approved",
  overtimeKind: "planned",
  originalEndTime: "10:00:00",
  requestedEndTime: "11:00:00",
  hours: "1.00",
  requestedBy: 12,
};
const center = { id: 8, code: "T", nameAr: "تولان", nameEn: "Tolan" };
const source = {
  costCenterId: 8,
  costCenterName: "تولان",
  assignmentStartTime: "06:00",
  assignmentEndTime: "10:00",
  supervisorId: 12,
  supervisorName: "مشرف الصباح",
};
const sourceEvent = {
  id: 1,
  entityId: 5,
  newValues: JSON.stringify({
    stage: "request_created",
    sourceSnapshot: source,
    actorName: "مشرف الصباح",
  }),
  performedBy: 12,
  action: "create",
  reason: "إغلاق المطعم",
  createdAt: workDate,
};
const reopenEvent = {
  ...sourceEvent,
  id: 2,
  newValues: JSON.stringify({
    stage: "admin_reopen",
    sourceSnapshot: source,
    actorName: "الأدمن",
  }),
  performedBy: 1,
  action: "update",
  reason: "مراجعة الاتفاق",
};
const actualPunch = {
  id: 7,
  workerId: 21,
  attendanceDate: workDate,
  checkInTime: new Date("2026-10-18T06:00:00+03:00"),
  checkOutTime: new Date("2026-10-18T11:00:00+03:00"),
  actualHours: "5.00",
};
function builder(rows: unknown[]) {
  const q: any = {
    then: (resolve: any) => Promise.resolve(rows).then(resolve),
  };
  for (const method of [
    "from",
    "where",
    "for",
    "innerJoin",
    "leftJoin",
    "orderBy",
  ])
    q[method] = () => q;
  return q;
}
function mockDatabase(snapshot: unknown[], selects: unknown[][]) {
  const writes: { table: unknown; values: any; type: string }[] = [];
  const tx = {
    select: () => builder(selects.shift() ?? []),
    insert: (table: unknown) => ({
      values(values: any) {
        writes.push({ table, values, type: "insert" });
        return {
          $returningId: async () => [{ id: 5 }],
          onDuplicateKeyUpdate: async () => undefined,
          then: (resolve: any) => Promise.resolve(undefined).then(resolve),
        };
      },
    }),
    update: (table: unknown) => ({
      set(values: any) {
        return {
          where: async () => {
            writes.push({ table, values, type: "update" });
          },
        };
      },
    }),
  };
  vi.mocked(getDb).mockResolvedValue({
    select: () => builder(snapshot),
    transaction: (fn: any) => fn(tx),
  } as any);
  return writes;
}
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(assertWorkerInScope).mockResolvedValue(undefined);
  vi.mocked(getScopedWorkerIdsInRange).mockResolvedValue(undefined);
  vi.mocked(getPolicyForDate).mockResolvedValue(null);
  vi.mocked(evaluateWorkersForRange).mockResolvedValue(new Map());
  vi.mocked(getEffectiveWorkerBreakMinutesByDate).mockImplementation(
    async (_id, dates, fallback) =>
      new Map(dates.map((day) => [day, fallback])),
  );
});

describe("worked paid break workflow", () => {
  const day = "2026-10-18";
  const shift = {...assignment, status:"confirmed",breakMinutes:30,plannedMinutes:210};
  const result = calculatePolicyDay({
    workDate:day,requiredMinutes:210,periods:[{...shift,startTime:"06:00",endTime:"10:00"}],
    biometricAvailable:true,biometricComplete:true,punches:[
      {id:"i",eventType:"check_in",eventTimeUtc:day+"T06:00:00+03:00"},
      {id:"o",eventType:"check_out",eventTimeUtc:day+"T10:00:00+03:00"},
    ],
  });
  const evaluation = {result} as any;
  const forDay = (value = evaluation) => new Map([[21,new Map([[day,value]])]]);
  const actual = {...request,overtimeKind:"actual",reviewStatus:"pending",hours:"0.50"};
  const event = {...sourceEvent,performedBy:0,newValues:JSON.stringify({
    stage:"request_created",sourceSnapshot:source,origin:"actual_settlement",
    settlementPart:"break_work",evidenceFingerprint:settlementEvidence(evaluation,11)?.breakFingerprint,
  })};
  it("queues a pending request and one supervisor notification across repeated cycles", async()=>{
    const writes = mockDatabase([],[
      [shift],[center],[{name:"المشرف"}],[],[{id:2}],
      [shift],[center],[{name:"المشرف"}],[actual],[event],
    ]);
    const db = await getDb();
    await db!.transaction(async tx=>{
      await queueBreakWork(tx,21,evaluation);
      await queueBreakWork(tx,21,evaluation);
    });
    const rows=writes.filter(w=>w.table===overtimes);
    expect(rows).toHaveLength(1);
    expect(rows[0].values).toMatchObject({hours:"0.50",status:"pending",reviewStatus:"pending",requestedBy:null,assignmentId:11});
    expect(writes.filter(w=>w.table===notifications).map(w=>w.values.userId)).toEqual([12]);
    expect(writes.filter(w=>w.table===auditLogs).map(w=>JSON.parse(w.values.newValues).settlementPart)).toEqual(["break_work"]);
  });
  it("requires the assigned supervisor's explicit verification before HR approval",async()=>{
    vi.mocked(evaluateWorkersForRange).mockResolvedValue(forDay());
    const decision = {id:5,approved:true,note:"تحققت من استمرار العمل"};
    const stage=()=>mockDatabase([actual],[[actual],[shift],[event]]);
    const blocked=stage();
    await expect(reviewOvertime(supervisor,decision)).rejects.toThrow("استمرار العمل");
    expect(blocked).toEqual([]);
    stage();
    await expect(reviewOvertime(admin,{...decision,confirmedBreakWork:true})).rejects.toMatchObject({code:"FORBIDDEN"});
    const reviewed = stage();
    await reviewOvertime(supervisor,{...decision,confirmedBreakWork:true});
    const updated={...actual,...reviewed.find(w=>w.table===overtimes)!.values};
    expect(updated).toMatchObject({status:"pending",reviewStatus:"approved",reviewedBy:12});
    const reviewEvent=reviewed.find(w=>w.table===auditLogs)!.values;
    const final=()=>mockDatabase([updated],[[{id:21}],[updated],[event,reviewEvent],[shift]]);
    const saved=final();
    await decideOvertime(admin,decision);
    expect(saved.find(w=>w.table===overtimes)?.values.status).toBe("approved");
    expect(saved.some(w=>w.table===shiftAssignments)).toBe(false);
    const stale=final();
    vi.mocked(evaluateWorkersForRange).mockResolvedValue(forDay({result:{...result,periods:[{...result.periods[0],breakWorkCandidateMinutes:0}]}}));
    await expect(decideOvertime(admin,decision)).rejects.toMatchObject({code:"CONFLICT"});
    expect(stale).toEqual([]);
  });
  it("rejects without attestation or changes to the official schedule",async()=>{
    const writes=mockDatabase([actual],[[actual],[shift],[event]]);
    await reviewOvertime(supervisor,{id:5,approved:false,note:"أخذ استراحة دون تسجيل"});
    expect(writes.find(w=>w.table===overtimes)?.values.status).toBe("rejected");
    expect(writes.some(w=>w.table===shiftAssignments)).toBe(false);
  });
  it.each([0,1,2])("counts regular paid time plus at most one approved break for %i matches",async count=>{
    const rows=Array.from({length:count},(_,i)=>({...actual,id:i+5,status:"approved",reviewStatus:"approved"}));
    const responses:any[][]=[[],[shift],rows,rows.map(r=>({...event,entityId:r.id}))];
    vi.mocked(getDb).mockResolvedValue({select:()=>builder(responses.shift()??[])} as any);
    vi.mocked(evaluateWorkersForRange).mockResolvedValue(forDay());
    const credits=await attendanceCreditsForRange(21,day,day);
    expect(credits.paidBreaks.get(day)).toBe(30);
    expect(credits.approved.get(day)! + credits.paidBreaks.get(day)!).toBe(count ? 270 : 240);
  });
  it.each(["pending","stale","approved"])("credits a second paid break only on an exact HR decision (%s)",async state=>{
    const second = {...result.periods[0],id:12,paidBreakMinutes:0,breakWorkCandidateMinutes:0};
    const issue = {kind:"break_second",periodId:12,minutes:30};
    const evaluation = {policy:{id:3},result:{...result,actualMinutes:540,regularMinutes:540,issues:[issue],periods:[result.periods[0],second]}};
    const decision = {kind:issue.kind,periodId:12,workDate:day,issueHash:JSON.stringify([[issue],state==="stale"?2:3,second])};
    const responses:any[][]=[[],[],[],state==="pending"?[]:[decision]];
    vi.mocked(getDb).mockResolvedValue({select:()=>builder(responses.shift()??[])} as any);
    vi.mocked(evaluateWorkersForRange).mockResolvedValue(forDay(evaluation));
    const credits=await attendanceCreditsForRange(21,day,day);
    expect(credits.approved.get(day)! + credits.paidBreaks.get(day)!).toBe(state==="approved"?600:570);
  });
});
describe("overtime accounting against the official period", () => {
  it("counts only ordinary work plus actually approved settlements, never the planned excess twice",async()=>{
    const day="2026-10-18";
    for(const approvedMinutes of [0,60,120]){
      const responses:any[][]=[[],[],approvedMinutes ? [{overtimeDate:workDate,hours:String(approvedMinutes/60)}] : []];
      vi.mocked(getDb).mockResolvedValue({select:()=>builder(responses.shift()??[])} as any);
      vi.mocked(evaluateWorkersForRange).mockResolvedValue(new Map([[21,new Map([[day,{result:{actualMinutes:660,regularMinutes:540,periods:[]}} as any]])]]));
      expect((await approvedAttendanceForRange(21,day,day)).get(day)).toBe(540+approvedMinutes);
    }
  });
  it.each(["10.00", "9.25"])(
    "deducts a worker's 45-minute break once while respecting already-net actual caps (%s)",
    async (actualHours) => {
      const day = "2026-10-18";
      const customAssignment = {
        ...assignment,
        startTime: "06:00:00",
        endTime: "16:00:00",
        breakMinutes: 45,
        plannedMinutes: 555,
      };
      const punch = {
        ...actualPunch,
        checkOutTime: new Date(`${day}T16:00:00+03:00`),
        actualHours,
      };
      const responses = [[punch], [customAssignment], []];
      vi.mocked(getDb).mockResolvedValue({
        select: () => builder(responses.shift() ?? []),
      } as any);
      vi.mocked(evaluateWorkersForRange).mockResolvedValue(
        new Map([
          [
            21,
            new Map([
              [
                day,
                {
                  result: {
                    actualMinutes: 555,
                    regularMinutes:555,
                    periods: [
                      {
                        excluded: false,
                        actualMinutes: 555,
                        expectedBreakMinutes: 45,
                      },
                    ],
                  },
                } as any,
              ],
            ]),
          ],
        ]),
      );
      expect((await approvedAttendanceForRange(21, day, day)).get(day)).toBe(
        555,
      );
    },
  );
  it("does not award unused break time or ignore an actual break excess in approved hours", async () => {
    const day = "2026-10-18",
      customAssignment = {
        ...assignment,
        endTime: "16:00:00",
        breakMinutes: 45,
        plannedMinutes: 555,
      };
    for (const netActual of [555, 540]) {
      const responses = [
        [
          {
            ...actualPunch,
            checkOutTime: new Date(`${day}T16:00:00+03:00`),
            actualHours: "10.00",
          },
        ],
        [customAssignment],
        [],
      ];
      vi.mocked(getDb).mockResolvedValue({
        select: () => builder(responses.shift() ?? []),
      } as any);
      vi.mocked(evaluateWorkersForRange).mockResolvedValue(
        new Map([
          [
            21,
            new Map([
              [
                day,
                {
                  result: {
                    actualMinutes: netActual,
                    regularMinutes:netActual,
                    periods: [
                      {
                        excluded: false,
                        actualMinutes: netActual,
                        expectedBreakMinutes: 45,
                      },
                    ],
                  },
                } as any,
              ],
            ]),
          ],
        ]),
      );
      expect((await approvedAttendanceForRange(21, day, day)).get(day)).toBe(
        netActual,
      );
    }
  });
  it("recognizes morning overrun without treating late arrival as official time", () => {
    expect(
      overrunMinutes(
        new Date("2026-10-18T11:00:00+03:00"),
        "2026-10-18",
        "10:00",
      ),
    ).toBe(60);
    expect(
      actualRegularMinutes(
        new Date("2026-10-18T07:00:00+03:00"),
        new Date("2026-10-18T11:00:00+03:00"),
        [{ workDate: "2026-10-18", startTime: "06:00", endTime: "10:00" }],
      ),
    ).toBe(180);
  });
  it("keeps restaurant overtime after midnight in the original operational day", () => {
    expect(
      overrunMinutes(
        new Date("2026-10-19T01:30:00+03:00"),
        "2026-10-18",
        "01:00",
      ),
    ).toBe(30);
    expect(overtimeExtensionMinutes("01:00", "01:30")).toBe(30);
    expect(overtimeExtensionMinutes("01:00", "04:30")).toBe(210);
    expect(shiftEndInstant("2026-10-18", "04:30")).toBe(
      new Date("2026-10-19T04:30:00+03:00").getTime(),
    );
    expect(() => overtimeExtensionMinutes("01:00", "05:00")).toThrow();
  });
  it("reduces excused required minutes but retains a compensation requirement", () => {
    const input = {
      dates: ["2026-10-18"],
      dailyMinutes: 540,
      isWorkingDay: () => true,
      scheduledByDate: new Map([["2026-10-18", 480]]),
      actualByDate: new Map([["2026-10-18", 480]]),
      refDate: "2026-10-18",
    };
    expect(
      summarizeWorkBudget({
        ...input,
        excusedMinutesByDate: new Map([["2026-10-18", 60]]),
      }).remainingMinutes,
    ).toBe(0);
    expect(summarizeWorkBudget(input).remainingMinutes).toBe(60);
  });
  it("never approves more than the recorded actual time", async () => {
    const punch = {
      workerId: 21,
      id: 7,
      attendanceDate: workDate,
      checkInTime: new Date("2026-10-18T06:00:00+03:00"),
      checkOutTime: new Date("2026-10-18T11:00:00+03:00"),
      actualHours: "4.00",
    };
    const responses = [
      [punch],
      [assignment],
      [
        {
          ...request,
          overtimeKind: "actual",
          attendanceId: 7,
          status: "approved",
        },
      ],
    ];
    vi.mocked(getDb).mockResolvedValue({
      select: () => builder(responses.shift() ?? []),
    } as any);
    expect(
      (await approvedAttendanceForRange(21, "2026-10-18", "2026-10-18")).get(
        "2026-10-18",
      ),
    ).toBe(240);
  });
});
describe("two-stage overtime approval", () => {
  it("requests and finally approves the same 60-minute extension for a 45-minute-break shift", async () => {
    const custom = { ...assignment, breakMinutes: 45, plannedMinutes: 195 };
    vi.mocked(getPolicyForDate).mockResolvedValue({
      id: 1,
      rules: { breakMinutes: 30 },
    } as any);
    // A later policy change must not rewrite this previously approved break.
    vi.mocked(getEffectiveWorkerBreakMinutesByDate).mockResolvedValue(new Map([["2026-10-18", 30]]));
    const created = mockDatabase(
      [custom],
      [
        [{ id: 21 }],
        [custom],
        [center],
        [{ name: "مشرف الصباح" }],
        [{ status: "draft" }],
        [],
        [{ id: 1 }],
      ],
    );
    await createOvertime(supervisor, {
      assignmentId: 11,
      overtimeKind: "planned",
      endTime: "11:00",
      reason: "احتياج تغطية التشغيل",
    });
    expect(
      created.find((write) => write.table === overtimes)!.values,
    ).toMatchObject({
      hours: "1.00",
      status: "pending",
      reviewStatus: "approved",
    });
    const approved = mockDatabase(
      [request],
      [
        [{ id: 21 }],
        [request],
        [sourceEvent],
        [custom],
        [{ id: 1, status: "published" }],
        [],
        [],
      ],
    );
    await decideOvertime(admin, {
      id: 5,
      approved: true,
      note: "اعتماد التغطية",
    });
    expect(
      approved.find((write) => write.table === shiftAssignments)!.values,
    ).toMatchObject({ endTime: "11:00", plannedMinutes: 255 });
    expect(
      approved.find((write) => write.table === overtimes)!.values.status,
    ).toBe("approved");
    expect(approved.some((write) => write.table === attendance)).toBe(false);
  });
  it("uses the whole range for a supervisor's overtime listing", async () => {
    vi.mocked(getScopedWorkerIdsInRange).mockResolvedValue([]);
    expect(
      (
        await listOvertime(supervisor, {
          fromDate: "2026-10-01",
          toDate: "2026-10-31",
        })
      ).items,
    ).toEqual([]);
    expect(getScopedWorkerIdsInRange).toHaveBeenCalledWith(
      supervisor,
      "2026-10-01",
      "2026-10-31",
    );
    expect(getDb).not.toHaveBeenCalled();
  });
  it("does not let a worker filter escape the requested date range scope", async () => {
    vi.mocked(getScopedWorkerIdsInRange).mockResolvedValue([22]);
    await expect(
      listOvertime(supervisor, {
        workerId: 21,
        fromDate: "2026-10-01",
        toDate: "2026-10-31",
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(getDb).not.toHaveBeenCalled();
  });
  it("requires an active supervisory link on each request, punch and candidate day", async () => {
    const predicates: string[] = [];
    const dialect = new MySqlDialect();
    vi.mocked(getScopedWorkerIdsInRange).mockResolvedValue([21]);
    vi.mocked(getDb).mockResolvedValue({
      select() {
        const q = builder([]);
        q.where = (condition: Parameters<typeof dialect.sqlToQuery>[0]) => {
          predicates.push(dialect.sqlToQuery(condition).sql);
          return q;
        };
        return q;
      },
    } as any);
    await listOvertime(supervisor, { fromDate: "2026-10-01", toDate: "2026-10-31" });
    const days = ["`overtimes`.`overtimeDate`", "`attendance`.`attendanceDate`", "`shift_assignments`.`workDate`"];
    for (const [index, day] of days.entries()) {
      expect(predicates[index]).toContain("`supervisor_assignments`.`supervisorId` = ?");
      expect(predicates[index]).toContain("`supervisor_assignments`.`effectiveFrom` <= " + day);
      expect(predicates[index]).toContain("`supervisor_assignments`.`effectiveTo` >= " + day);
    }
  });
  it("creates a supervisor's planned request with initial review but does not extend the period", async () => {
    const writes = mockDatabase(
      [assignment],
      [
        [{ id: 21 }],
        [assignment],
        [center],
        [{ name: "مشرف الصباح" }],
        [{ status: "draft" }],
        [],
        [{ id: 1 }],
      ],
    );
    const result = await createOvertime(supervisor, {
      assignmentId: 11,
      overtimeKind: "planned",
      endTime: "11:00",
      reason: "احتياج تغطية التشغيل",
    });
    expect(result).toMatchObject({
      status: "pending",
      reviewStatus: "approved",
    });
    expect(writes.find((w) => w.table === overtimes)?.values.hours).toBe(
      "1.00",
    );
    expect(writes.some((w) => w.table === shiftAssignments)).toBe(false);
  });
  it("prevents a custom HR editor from giving final approval", async () => {
    await expect(
      decideOvertime(
        {
          id: 2,
          role: "hr_admin",
          permissions: ["overtime:read", "overtime:create"],
        },
        { id: 5, approved: true, note: "موافقة" },
      ),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(getDb).not.toHaveBeenCalled();
  });
  it("requires supervisor review before HR can approve", async () => {
    const pending = { ...request, reviewStatus: "pending" };
    const writes = mockDatabase([pending], [[{ id: 21 }], [pending]]);
    await expect(
      decideOvertime(admin, { id: 5, approved: true, note: "اعتماد نهائي" }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(writes).toEqual([]);
  });
  it("does not let another supervisor review a shared worker's unrelated period", async () => {
    const pending = { ...request, reviewStatus: "pending" };
    const writes = mockDatabase(
      [pending],
      [[pending], [assignment], [sourceEvent]],
    );
    await expect(
      reviewOvertime(
        { id: 10, role: "supervisor" },
        { id: 5, approved: true, note: "قبول أولي" },
      ),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(writes).toEqual([]);
  });
  it("rejects a stale planned extension if its original period changed", async () => {
    const writes = mockDatabase(
      [request],
      [
        [{ id: 21 }],
        [request],
        [sourceEvent],
        [{ ...assignment, endTime: "10:30:00" }],
      ],
    );
    await expect(
      decideOvertime(admin, { id: 5, approved: true, note: "اعتماد نهائي" }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(writes).toEqual([]);
  });
  it("approves excess already included in the plan without extending or paying it again", async () => {
    const fingerprint = JSON.stringify({
      required: 180,
      periods: [[11, "06:00:00", "10:00:00", 240, 0, 12, 8]],
    });
    const generated = {
      ...sourceEvent,
      newValues: JSON.stringify({
        stage: "request_created",
        origin: "schedule_excess",
        scheduleFingerprint: fingerprint,
        sourceSnapshot: source,
      }),
    };
    const writes = mockDatabase(
      [request],
      [
        [{ id: 21 }],
        [request],
        [generated],
        [assignment],
        [], // No dated overtime policy for this legacy request.
        [{ requiredHoursPerDay: "3" }],
        [assignment],
      ],
    );
    await decideOvertime(admin, {
      id: 5,
      approved: true,
      note: "اعتماد الزيادة داخل الجدول",
    });
    expect(writes.find((w) => w.table === overtimes)?.values.status).toBe(
      "approved",
    );
    expect(writes.some((w) => w.table === shiftAssignments)).toBe(false);
    expect(writes.some((w) => w.table === attendance)).toBe(false);
    expect(
      writes.find((w) => w.table === overtimes)?.values.totalAmount,
    ).toBeUndefined();
  });
  it("extends the official period only at final approval and requires republication", async () => {
    const writes = mockDatabase(
      [request],
      [
        [{ id: 21 }],
        [request],
        [sourceEvent],
        [assignment],
        [{ id: 1, status: "published" }],
        [],
        [],
        [],
      ],
    );
    await decideOvertime(admin, {
      id: 5,
      approved: true,
      note: "اعتماد تغطية ساعة إضافية",
    });
    expect(
      writes.find((w) => w.table === shiftAssignments)?.values,
    ).toMatchObject({ endTime: "11:00", plannedMinutes: 300 });
    expect(writes.find((w) => w.table === schedulePeriods)?.values.status).toBe(
      "draft",
    );
    expect(writes.find((w) => w.table === overtimes)?.values.status).toBe(
      "approved",
    );
    expect(writes.some((w) => w.table === attendance)).toBe(false);
  });
  it("rejects an actual overrun without changing the punch or official period", async () => {
    const actual = {
      ...request,
      overtimeKind: "actual",
      reviewStatus: "pending",
    };
    const writes = mockDatabase(
      [actual],
      [[actual], [assignment], [sourceEvent]],
    );
    await reviewOvertime(supervisor, {
      id: 5,
      approved: false,
      note: "لم يكلف العامل بالبقاء",
    });
    expect(writes.find((w) => w.table === overtimes)?.values).toMatchObject({
      status: "rejected",
      reviewStatus: "rejected",
    });
    expect(
      writes.some(
        (w) =>
          w.table === attendance ||
          w.table === shiftAssignments ||
          w.table === requests,
      ),
    ).toBe(false);
    expect(writes.some((w) => w.table === auditLogs)).toBe(true);
  });
});

describe("HR refusal and admin reopening", () => {
  const actual = { ...request, overtimeKind: "actual", attendanceId: 7 };
  const rejected = {
    ...actual,
    status: "rejected",
    approvedBy: 17,
    approvedAt: workDate,
    decisionNote: "لم يثبت التكليف",
  };

  it("allows the first HR approval without a reason", async () => {
    const writes = mockDatabase(
      [actual],
      [[{ id: 21 }], [actual], [sourceEvent], [assignment], [actualPunch], []],
    );
    await decideOvertime(admin, { id: 5, approved: true });
    expect(
      writes.find((write) => write.table === overtimes)?.values,
    ).toMatchObject({ status: "approved", decisionNote: null });
    const event = writes.find((write) => write.table === auditLogs)!;
    expect(auditObject(event.values.newValues)).toMatchObject({
      stage: "hr_final",
      actorName: "الأدمن",
      sourceSnapshot: source,
    });
    expect(auditObject(event.values.oldValues)).toMatchObject({
      status: "pending",
      reviewStatus: "approved",
    });
  });

  it("requires an HR refusal reason even for direct service calls", async () => {
    const writes = mockDatabase(
      [actual],
      [[{ id: 21 }], [actual], [sourceEvent]],
    );
    await expect(
      decideOvertime(admin, { id: 5, approved: false, note: " " }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(writes).toEqual([]);
  });

  it("requires a reason for approval following reopening", async () => {
    const writes = mockDatabase(
      [actual],
      [[{ id: 21 }], [actual], [sourceEvent, reopenEvent]],
    );
    await expect(
      decideOvertime(admin, { id: 5, approved: true }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(writes).toEqual([]);
  });

  it("accepts a reasoned HR approval following reopening", async () => {
    const writes = mockDatabase(
      [actual],
      [
        [{ id: 21 }],
        [actual],
        [sourceEvent, reopenEvent],
        [assignment],
        [actualPunch],
        [],
      ],
    );
    await decideOvertime(admin, {
      id: 5,
      approved: true,
      note: "تم التحقق من تكليف العامل",
    });
    expect(
      writes.find((write) => write.table === overtimes)?.values,
    ).toMatchObject({
      status: "approved",
      decisionNote: "تم التحقق من تكليف العامل",
    });
    expect(
      writes.some(
        (write) =>
          write.table === shiftAssignments || write.table === attendance,
      ),
    ).toBe(false);
  });

  it("rejects reopening by HR even when all overtime grants are assigned", async () => {
    await expect(
      reopenOvertime(
        { id: 17, role: "hr_admin", permissions: ["overtime:*"] },
        { id: 5, reason: "إعادة المراجعة" },
      ),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(getDb).not.toHaveBeenCalled();
  });

  it.each([
    [
      "supervisor refusal",
      { ...rejected, reviewStatus: "rejected", approvedBy: null },
    ],
    ["already approved", { ...rejected, status: "approved" }],
    ["already pending", { ...rejected, status: "pending" }],
    ["paid", { ...rejected, status: "paid" }],
  ])("cannot reopen %s", async (_, row) => {
    const writes = mockDatabase([row], [[row]]);
    await expect(
      reopenOvertime(admin, { id: 5, reason: "مراجعة الاتفاق" }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(writes).toEqual([]);
  });

  it("preserves refusal details in immutable audit before clearing final fields", async () => {
    const writes = mockDatabase(
      [rejected],
      [[rejected], [sourceEvent], [assignment]],
    );
    const result = await reopenOvertime(admin, {
      id: 5,
      reason: "تم الاتفاق على إعادة المراجعة",
    });
    expect(result).toMatchObject({
      status: "pending",
      reviewStatus: "approved",
      requiresApprovalReason: true,
    });
    expect(writes.find((write) => write.table === overtimes)?.values).toEqual({
      status: "pending",
      approvedBy: null,
      approvedAt: null,
      decisionNote: null,
    });
    const event = writes.find((write) => write.table === auditLogs)!;
    expect(auditObject(event.values.oldValues)).toMatchObject({
      status: "rejected",
      approvedBy: 17,
      decisionNote: "لم يثبت التكليف",
    });
    expect(auditObject(event.values.newValues)).toMatchObject({
      stage: "admin_reopen",
      actorName: "الأدمن",
      sourceSnapshot: source,
    });
    expect(writes.filter((write) => write.table === auditLogs)).toHaveLength(1);
    expect(
      writes.some(
        (write) => write.type === "update" && write.table === auditLogs,
      ),
    ).toBe(false);
    expect(
      writes.some(
        (write) =>
          write.table === attendance || write.table === shiftAssignments,
      ),
    ).toBe(false);
    expect(
      writes
        .filter((write) => write.table === notifications)
        .map((write) => write.values.userId),
    ).toEqual(expect.arrayContaining([12, 17]));
  });

  it("notifies the period supervisor with the HR refusal reason", async () => {
    const writes = mockDatabase(
      [actual],
      [[{ id: 21 }], [actual], [sourceEvent], [assignment]],
    );
    await decideOvertime(admin, {
      id: 5,
      approved: false,
      note: "لم يقدم دليل التكليف",
    });
    expect(
      writes.find(
        (write) => write.table === notifications && write.values.userId === 12,
      )?.values,
    ).toMatchObject({
      message: "الطلب #5: لم يقدم دليل التكليف",
      actionUrl: "/overtime",
    });
    expect(
      writes.some(
        (write) =>
          write.table === attendance || write.table === shiftAssignments,
      ),
    ).toBe(false);
  });

  it("cannot repeat a final approval or apply a planned extension twice", async () => {
    const approved = { ...request, status: "approved" };
    const writes = mockDatabase([approved], [[{ id: 21 }], [approved]]);
    await expect(
      decideOvertime(admin, { id: 5, approved: true }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(writes).toEqual([]);
  });

  it("does not approve actual minutes no longer supported by a corrected punch", async () => {
    const writes = mockDatabase(
      [actual],
      [
        [{ id: 21 }],
        [actual],
        [sourceEvent],
        [assignment],
        [
          {
            ...actualPunch,
            checkOutTime: new Date("2026-10-18T10:30:00+03:00"),
          },
        ],
      ],
    );
    await expect(
      decideOvertime(admin, { id: 5, approved: true }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(writes).toEqual([]);
  });

  it("prevents counting overtime which overlaps another official period", async () => {
    const next = {
      ...assignment,
      id: 22,
      startTime: "10:30:00",
      endTime: "12:00:00",
    };
    const writes = mockDatabase(
      [actual],
      [
        [{ id: 21 }],
        [actual],
        [sourceEvent],
        [assignment],
        [actualPunch],
        [next],
      ],
    );
    await expect(
      decideOvertime(admin, { id: 5, approved: true }),
    ).rejects.toMatchObject({
      code: "CONFLICT",
      message: expect.stringContaining("نفس الوقت مرتين"),
    });
    expect(writes).toEqual([]);
  });
});

describe("actual destination and minimal permission scope", () => {
  function reads(responses: unknown[][]) {
    vi.mocked(getDb).mockResolvedValue({
      select: () => builder(responses.shift() ?? []),
    } as any);
  }
  const scopedHR = {
    id: 17,
    role: "hr_admin",
    name: "الشؤون",
    permissions: ["overtime:read", "overtime:approve"],
    accessScope: { costCenterIds: [8] },
  };

  it("reads only existing overtime for the Shifts page and intersects its scope", async () => {
    const range = { fromDate: "2026-10-18", toDate: "2026-10-18" };
    vi.mocked(getScopedWorkerIdsInRange).mockResolvedValue([21]);
    const excluded = await listOvertime(scopedHR, range, { shiftWorkerIds: [22] });
    expect(excluded.items).toEqual([]);
    expect(getDb).not.toHaveBeenCalled();
    reads([
      [{ overtime: request, name: "عامل", employeeId: "W21", assignment, primaryBranch: "M" }],
      [center], [{ id: 12, name: "مشرف" }], [sourceEvent],
    ]);
    const result = await listOvertime(scopedHR, range, { shiftWorkerIds: [21, 22] });
    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({ workerId: 21, costCenterId: 8, totalMinutes: 60 });
    expect(result.candidates).toEqual([]);
    expect(evaluateWorkersForRange).not.toHaveBeenCalled();
  });

  it("lists the actual destination for a shared worker instead of the primary center", async () => {
    reads([
      [
        {
          overtime: request,
          name: "عامل مشترك",
          employeeId: "W21",
          assignment,
          primaryBranch: "M",
        },
      ],
      [],
      [],
      [center, { id: 9, code: "M", nameAr: "الملقا" }],
      [{ id: 12, name: "مشرف الصباح" }],
      [sourceEvent],
    ]);
    const data = await listOvertime(scopedHR, {
      fromDate: "2026-10-18",
      toDate: "2026-10-18",
    });
    expect(data.items).toHaveLength(1);
    expect(data.items[0]).toMatchObject({
      costCenterId: 8,
      costCenterName: "تولان",
      supervisorName: "مشرف الصباح",
      totalMinutes: 60,
      canDecide: true,
    });
    expect(data.items[0].history[0]).toMatchObject({
      actorName: "مشرف الصباح",
      stage: "request_created",
    });
    expect(data.centers.map((entry) => entry.id)).toEqual([8]);
    expect(getScopedWorkerIdsInRange).toHaveBeenCalledWith(
      { ...scopedHR, accessScope: null },
      "2026-10-18",
      "2026-10-18",
    );
  });

  it("keeps an existing request charged to its original center after the worker and period change", async () => {
    reads([
      [
        {
          overtime: request,
          name: "عامل مشترك",
          employeeId: "W21",
          assignment: { ...assignment, costCenterId: 9 },
          primaryBranch: "M",
        },
      ],
      [],
      [],
      [center, { id: 9, code: "M", nameAr: "الملقا" }],
      [],
      [sourceEvent],
    ]);
    const data = await listOvertime(scopedHR, {
      fromDate: "2026-10-18",
      toDate: "2026-10-18",
    });
    expect(data.items[0]).toMatchObject({
      costCenterId: 8,
      costCenterName: "تولان",
    });
  });

  it("hides unrelated center requests even if the worker's primary center is allowed", async () => {
    reads([
      [
        {
          overtime: request,
          name: "عامل",
          employeeId: "W21",
          assignment,
          primaryBranch: "M",
        },
      ],
      [],
      [],
      [center],
      [],
      [sourceEvent],
    ]);
    expect(
      (
        await listOvertime(
          { ...scopedHR, accessScope: { costCenterIds: [9] } },
          { fromDate: "2026-10-18", toDate: "2026-10-18" },
        )
      ).items,
    ).toEqual([]);
  });

  it("denies a final decision outside the request's snapshotted center", async () => {
    const writes = mockDatabase(
      [request],
      [[{ id: 21 }], [request], [sourceEvent], [assignment]],
    );
    await expect(
      decideOvertime(
        { ...scopedHR, accessScope: { costCenterIds: [9] } },
        { id: 5, approved: false, note: "سبب الرفض" },
      ),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(writes).toEqual([]);
  });

  it("provides minimal existing period options with only overtime:create permission", async () => {
    reads([
      [
        {
          assignment,
          name: "عامل مشترك",
          employeeId: "W21",
          primaryBranch: "M",
        },
      ],
      [center],
      [{ id: 12, name: "مشرف الصباح" }],
    ]);
    const result = await overtimePeriodOptions(
      { ...scopedHR, permissions: ["overtime:create"] },
      { workDate: "2026-10-18" },
    );
    expect(result.items).toEqual([
      expect.objectContaining({
        id: 11,
        workerId: 21,
        costCenterId: 8,
        name: "عامل مشترك",
        startTime: "06:00",
        endTime: "10:00",
      }),
    ]);
  });

  it("uses the worker primary center only for a legacy period without an actual center", async () => {
    reads([
      [
        {
          assignment: { ...assignment, costCenterId: null },
          name: "عامل قديم",
          employeeId: "W21",
          primaryBranch: "T",
        },
      ],
      [center],
      [],
    ]);
    const result = await overtimePeriodOptions(
      { ...scopedHR, permissions: ["overtime:create"] },
      { workDate: "2026-10-18" },
    );
    expect(result.items[0]?.costCenterId).toBe(8);
  });
});

describe("workflow reason and audit helpers", () => {
  it("distinguishes first approval, refusal, and reapproval reason rules", () => {
    expect(finalDecisionReason(true, undefined, false)).toBeNull();
    expect(() => finalDecisionReason(false, undefined, false)).toThrow();
    expect(() => finalDecisionReason(true, undefined, true)).toThrow();
    expect(finalDecisionReason(true, "تم التحقق", true)).toBe("تم التحقق");
  });
  it("retains the first destination snapshot and tolerates legacy JSON encodings", () => {
    const first = { newValues: JSON.stringify({ sourceSnapshot: source }) };
    const changed = {
      newValues: { sourceSnapshot: { ...source, costCenterId: 9 } },
    };
    expect(overtimeSourceSnapshot([first, changed])).toEqual(source);
    expect(auditObject("invalid")).toEqual({});
    expect(wasReopened([reopenEvent])).toBe(true);
    expect(wasReopened([sourceEvent])).toBe(false);
  });
  it("guards terminal decisions and reopening roles without database access", () => {
    expect(() =>
      assertFinalDecision({ status: "approved", reviewStatus: "approved" }),
    ).toThrow();
    expect(() =>
      assertReopen(
        { role: "hr_admin" },
        { status: "rejected", reviewStatus: "approved", approvedBy: 17 },
      ),
    ).toThrow();
    expect(() =>
      assertReopen(admin, {
        status: "rejected",
        reviewStatus: "approved",
        approvedBy: 17,
      }),
    ).not.toThrow();
  });
});
