import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { getTableName } from "drizzle-orm";
import { classifyRestAttendance } from "./rest-attendance";
import { decideRestMove, listRestMoves, previewRestAttendance, requestRestMove, restMoveTiming, swapPlannedRest } from "./policy-rest";

const mocks = vi.hoisted(() => ({ db: null as any, scope: vi.fn(), punches: vi.fn() }));
vi.mock("../attendance/attendance.read-model", () => ({readShiftsBiometricEvidence: mocks.punches}));
vi.mock("../../shared/db", () => ({ getDb: async () => mocks.db }));
vi.mock("../../shared/worker-scope", () => ({ assertWorkerInScope: (...args: any[]) => mocks.scope(...args), getScopedWorkerIdsInRange: async () => undefined }));

function fakeDb(results: any[][] = []) {
  const writes: { table: string; operation: string; values: any }[] = [];
  const db: any = {
    writes,
    select: vi.fn(() => {
      const result = results.shift() ?? [];
      const chain: any = { then: (resolve: any, reject: any) => Promise.resolve(result).then(resolve, reject) };
      for (const method of ["from", "where", "orderBy", "limit", "for", "innerJoin"]) chain[method] = () => chain;
      return chain;
    }),
    insert: (table: any) => ({ values: (values: any) => {
      writes.push({ table: getTableName(table), operation: "insert", values });
      const result: any = { then: (resolve: any) => Promise.resolve(undefined).then(resolve), $returningId: async () => [{ id: 77 }] };
      result.onDuplicateKeyUpdate = () => result;
      return result;
    } }),
    update: (table: any) => ({ set: (values: any) => ({ where: async () => { writes.push({ table: getTableName(table), operation: "update", values }); } }) }),
    transaction: vi.fn(async (work: (tx: any) => any) => work(db)),
  };
  return db;
}

const supervisor = { id: 5, role: "supervisor" as const };
const hr = { id: 2, role: "hr_admin" as const };
const person = { id: 12, isActive: true, nameAr: "عامل", employeeId: "1012" };
const settings = { weeklyRestDay: 5, branch: null };
const request = { workerId: 12, originalDate: "2026-12-04", replacementDate: "2026-12-05", reason: "تغطية العمل ونقل الراحة" };

beforeEach(() => { mocks.db = null; mocks.scope.mockResolvedValue(undefined); mocks.punches.mockResolvedValue({state:"ready",linkedEmployeeIds:[person.employeeId],items:[]}); vi.useFakeTimers(); vi.setSystemTime(new Date("2026-12-03T12:00:00Z")); });
afterEach(() => { vi.useRealTimers(); vi.clearAllMocks(); vi.unstubAllEnvs(); });

describe("Rest-transfer timing and authority", () => {
  it("records both dated decisions for a future weekly swap without independently cancelling the workday or sending WhatsApp", async () => {
    const tx = fakeDb([[person], [settings], [], [], [], [{id:1,periodId:3,status:"planned",supervisorId:5}],
      [{id:3,status:"draft"}], [{id:1}], [{id:2}]]);
    await swapPlannedRest(tx, supervisor, {...request, originalDate:"2026-12-11", replacementDate:"2026-12-12"});
    expect(tx.writes.filter((w:any) => w.table === "worker_calendar")).toHaveLength(2);
    expect(tx.writes.some((w:any) => w.table === "shift_assignments" || w.values.action === "notify_supervisor")).toBe(false);
    expect(tx.writes.find((w:any) => w.table === "work_policy_rest_moves").values.status).toBe("approved");
  });
  it("blocks a swap overlapping a pending transfer", async () => {
    // Pending decisions guard both dates even for a repeated drag.
    const pending = fakeDb([[person], [settings], [], [], [{...request, status:"pending"}]]);
    await expect(swapPlannedRest(pending, supervisor, request)).rejects.toMatchObject({code:"CONFLICT"});
    expect(pending.writes).toEqual([]);
  });
  it("allows a same-week move immediately and marks a next-week move pending", () => {
    expect(restMoveTiming("2026-12-04", "2026-12-05", "2026-12-03")).toBe("approved");
    expect(restMoveTiming("2026-12-04", "2026-12-08", "2026-12-03")).toBe("pending");
    expect(restMoveTiming("2026-12-04", "2026-12-06", "2026-12-03")).toBe("pending");
    expect(restMoveTiming("2026-12-04", "2026-12-13", "2026-12-03")).toBe("pending");
    expect(restMoveTiming("2026-12-04", "2027-03-15", "2026-12-03")).toBe("pending");
  });
  it("routes elapsed and current days to review and rejects invalid dates or past replacements", () => {
    expect(restMoveTiming("2026-12-02", "2026-12-05", "2026-12-03")).toBe("pending");
    expect(restMoveTiming("2026-12-03", "2026-12-05", "2026-12-03")).toBe("pending");
    expect(() => restMoveTiming("2026-12-04", "2026-12-02", "2026-12-03")).toThrow();
    expect(() => restMoveTiming("2026-12-04", "2026-12-04", "2026-12-03")).toThrow();
    expect(() => restMoveTiming("2026-12-06", "2026-12-08", "2026-12-03")).toThrow();
    expect(() => restMoveTiming("2026-12-04", "2027-02-29", "2026-12-03")).toThrow();
  });
  it("does not allow a supervisor to approve a next-week move", async () => {
    await expect(decideRestMove(supervisor, { id: "x", approved: true, reason: "اعتماد" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(mocks.db).toBeNull();
  });
  it("respects explicitly revoked schedule permissions on supervisors", async () => {
    await expect(requestRestMove({ ...supervisor, permissions: ["schedule:read"] }, request)).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
  it("checks the worker's scope before starting a transfer transaction", async () => {
    mocks.db = fakeDb(); mocks.scope.mockRejectedValueOnce(new Error("out of scope"));
    await expect(requestRestMove(supervisor, request)).rejects.toThrow("out of scope");
    expect(mocks.db.transaction).not.toHaveBeenCalled();
  });
});

describe("Rest-transfer execution and retained evidence", () => {
  const swap = {...request, originalDate:"2026-11-30", replacementDate:"2026-11-29"};
  const check = {
    periods:[{id:11,supervisorId:5,startTime:"06:00",endTime:"15:30",status:"confirmed",breakMinutes:30,
      costCenterId:1, locationId:2,departmentId:3,jobTitleId:4}],
    periodId:3,
    source:{state:"ready" as const, linkedEmployeeIds:[person.employeeId],
      items:[{id:"monday",employeeId:person.employeeId,eventType:"check_in" as const,eventTimeUtc:"2026-11-30T03:00:00Z"}]},
    target:{state:"ready" as const, linkedEmployeeIds:[person.employeeId],items:[]},
  };
  it("accepts a Monday punch, stores a dated swap, queues both days and preserves original records", async () => {
    const tx = fakeDb([[person], [{...settings,weeklyRestDay:1}], [], [], [], [], [], [], [{id:3,status:"published"}],
      [],[],[{id:11,periodId:3,supervisorId:5,status:"confirmed"}],[{id:3,status:"published"}],[{id:1}],[{id:2}]]);
    await expect(swapPlannedRest(tx,supervisor,swap,check)).resolves.toMatchObject({status:"approved"});
    const move = tx.writes.find((w:any)=>w.table==="work_policy_rest_moves").values;
    expect(move.originalSnapshot).toMatchObject({restCorrection:true,originalEvidence:{entries:1},evidence:{state:"no_punches"}});
    expect(tx.writes.filter((w:any)=>w.table==="worker_calendar")).toHaveLength(2);
    expect(tx.writes.find((w:any)=>w.values.action==="refresh_worker_balances").values.payload.dates)
      .toEqual([swap.originalDate,swap.replacementDate]);
    expect(tx.writes.some((w:any)=>["worker_schedule_settings","attendance","shift_assignments"].includes(w.table))).toBe(false);
  });
  it.each(["punch","locked","previous","outage"])("retains administrative review for %s under normal controls", async scenario => {
    if (scenario !== "locked") vi.stubEnv("SUPERVISOR_PUNCH_EDIT_OVERRIDE","false");
    if(scenario==="previous") vi.setSystemTime(new Date("2026-12-07T10:00:00Z"));
    const target = scenario==="outage" ? null : scenario==="punch" ? {...check.target,items:[
      {...check.source.items[0],id:"sunday",eventTimeUtc:"2026-11-29T03:00:00Z"}]} : check.target;
    const tx = fakeDb([[person], [{...settings,weeklyRestDay:1}], [], [], [], [], [], [],
      ...(scenario==="punch"?[[]]:[]), [{id:3,status:scenario==="locked"?"locked":"published"}], [{id:2, role:"admin"}], []]);
    await expect(swapPlannedRest(tx,supervisor,swap,{...check,target})).resolves.toMatchObject({status:"pending",stage:"administration"});
    expect(tx.writes.some((w:any)=>w.table==="worker_calendar" || w.values.action==="refresh_worker_balances")).toBe(false);
    expect(tx.writes.find((w:any)=>w.values.action==="notify_supervisor").values.payload.recipientId).toBe(2);
    const move = tx.writes.find((w:any)=>w.table==="work_policy_rest_moves").values;
    mocks.db=fakeDb([[move],[person],[{...settings,weeklyRestDay:1}],[],[],[move]]);
    await expect(decideRestMove(hr,{id:move.id,approved:false,reason:"رفض التبديل"})).resolves.toMatchObject({status:"rejected"});
    expect(mocks.db.writes.some((w:any)=>w.table==="worker_calendar")).toBe(false);
  });
  it("records the December 13 exception only on empty replacement days", async () => {
    vi.setSystemTime(new Date("2026-12-15T10:00:00Z"));
    vi.stubEnv("REST_IMPORT_20261213_ENABLED", "true");
    const input = { ...request, originalDate: "2026-12-18", replacementDate: "2026-12-13" };
    const admin = { id: 1, role: "admin" as const };
    for (const [shifts, punches] of [[[{ status: "planned" }], []], [[], [{ id: 9 }]]]) {
      mocks.db = fakeDb([[person], [settings], [], [], [], shifts, punches]);
      await expect(requestRestMove(admin, input)).rejects.toMatchObject({ code: "CONFLICT" });
      expect(mocks.db.writes.some((w: any) => w.table === "worker_calendar" || w.operation === "update")).toBe(false);
    }
    mocks.db = fakeDb([[person], [settings], [], [], [], [], [], [{ id: 1 }], [{ id: 2 }]]);
    await expect(requestRestMove(admin, input)).resolves.toMatchObject({ status: "approved" });
    const move = mocks.db.writes.find((w: any) => w.table === "work_policy_rest_moves").values;
    expect(move.decisionNote).toContain("2026-12-13 إلى 2026-12-19");
    expect(move.reason).toEqual(input.reason);
    expect(mocks.db.writes.filter((w: any) => w.table === "worker_calendar")).toHaveLength(2);
  });
  it("executes the explicitly enabled admin import for a past replacement date without bypassing completed-work protection", async () => {
    vi.setSystemTime(new Date("2026-12-10T10:00:00Z"));
    vi.stubEnv("REST_IMPORT_20261206_ENABLED","true");
    const input={...request,originalDate:"2026-12-07",replacementDate:"2026-12-06"};
    mocks.db=fakeDb([[person],[{...settings,weeklyRestDay:1}],[],[],[],[],[],[{id:1}],[{id:2}],[],[],[],[],[],[]]);
    await expect(requestRestMove({id:1,role:"admin"},input)).resolves.toMatchObject({status:"approved"});
    expect(mocks.db.writes.filter((w:any)=>w.table==="worker_calendar")).toHaveLength(2);
    mocks.db=fakeDb([[person],[{...settings,weeklyRestDay:1}],[],[],[],[{id:1,periodId:1,status:"completed",startTime:"08:00",endTime:"17:00"}]]);
    await expect(requestRestMove({id:1,role:"admin"},input)).rejects.toMatchObject({code:"CONFLICT"});
    expect(mocks.db.writes.some((w:any)=>w.table==="worker_calendar")).toBe(false);
  });
  it("uses the dated rest weekday rather than the next setting already displayed on the worker card", async () => {
    mocks.db = fakeDb([[person], [{ ...settings, weeklyRestDay: 1 }], [{ id: 1, effectiveFrom: "1000-01-01", weeklyRestDay: 5 }, { id: 2, effectiveFrom: "2026-12-07", weeklyRestDay: 1 }], [], [], []]);
    const result = await requestRestMove(supervisor, { ...request, replacementDate: "2026-12-08" });
    expect(result.status).toBe("pending");
    const move = mocks.db.writes.find((write: any) => write.table === "work_policy_rest_moves").values;
    expect(move.originalSnapshot).toMatchObject({ originalRestDay: 5, replacementRestDay: 1 });
  });
  it("does not change any day/assignment while a next-week request waits for HR", async () => {
    mocks.db = fakeDb([[person], [settings], [], [], [], []]);
    const result = await requestRestMove(supervisor, { ...request, replacementDate: "2026-12-08" });
    expect(result.status).toBe("pending");
    expect(mocks.db.writes.map((write: any) => write.table)).toEqual(["work_policy_rest_moves", "audit_logs"]);
  });
  it("rejects a target which is already the worker's usual rest day", async () => {
    mocks.db = fakeDb([[person], [settings], []]);
    await expect(requestRestMove(supervisor, { ...request, replacementDate: "2026-12-11" })).rejects.toMatchObject({ code: "CONFLICT" });
    expect(mocks.db.writes).toEqual([]);
  });
  it("does not overwrite annual leave on either transfer date", async () => {
    mocks.db = fakeDb([[person], [settings], [], [{ entry: { id: 4, date: new Date("2026-12-04T00:00:00Z") }, code: "ANNUAL_LEAVE" }]]);
    await expect(requestRestMove(supervisor, request)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(mocks.db.writes).toEqual([]);
  });
  it("appends two dated calendar decisions and queues scoped notifications without deleting history", async () => {
    mocks.db = fakeDb([[person], [settings], [], [], [], [], [{ id: 1 }], [{ id: 2 }], [], [{ id: 2, role: "hr_admin" }], [], [{ id: 5 }], [], []]);
    const result = await requestRestMove(supervisor, request);
    expect(result.status).toBe("approved");
    const calendar = mocks.db.writes.filter((write: any) => write.table === "worker_calendar");
    expect(calendar).toHaveLength(2);
    expect(calendar.map((write: any) => write.operation)).toEqual(["insert", "insert"]);
    expect(calendar.map((write: any) => write.values.dayTypeId)).toEqual([1, 2]);
    expect(calendar[0].values.date.toISOString()).toBe("2026-12-04T00:00:00.000Z");
    expect(calendar[1].values.date.toISOString()).toBe("2026-12-05T00:00:00.000Z");
    expect(mocks.db.writes.filter((write: any) => write.table === "work_policy_outbox" && write.values.action === "notify_supervisor").map((write: any) => write.values.payload.recipientId).sort()).toEqual([2, 5]);
    expect(mocks.db.writes.find((write: any) => write.table === "work_policy_outbox" && write.values.action === "refresh_worker_balances")?.values.payload.dates).toEqual(["2026-12-04", "2026-12-05"]);
    expect(mocks.db.writes.some((write: any) => write.operation === "delete")).toBe(false);
  });
  it("rejects moving a replacement day after its shift already started", async () => {
    mocks.db = fakeDb([[person], [{ weeklyRestDay: 5 }], [], [], [], [{ id: 1, periodId: 1, status: "planned", startTime: "08:00", endTime: "17:00" }]]);
    // The transaction sees a future original Friday rest; Thursday's shift has begun.
    await expect(requestRestMove(supervisor, { ...request, replacementDate: "2026-12-03" })).rejects.toMatchObject({ code: "CONFLICT" });
    // A real database rolls back the preceding pending-row insert; no calendar/shift update occurs.
    expect(mocks.db.writes.some((write: any) => write.table === "worker_calendar" || write.table === "shift_assignments")).toBe(false);
  });
  it("lets HR reject a stale pending request without changing its now-conflicting calendar", async () => {
    const pending = { ...pendingMove(true), replacementDate: "2026-12-08" };
    mocks.db = fakeDb([[pending], [person], [settings], [], [{ entry: { id: 4, date: new Date("2026-12-04T00:00:00Z") }, code: "ANNUAL_LEAVE" }], [pending], [], [] , []]);
    const result = await decideRestMove(hr, { id: pending.id, approved: false, reason: "أصبحت هناك إجازة معتمدة" });
    expect(result.status).toBe("rejected");
    expect(mocks.db.writes.some((write: any) => write.table === "worker_calendar" || write.table === "shift_assignments")).toBe(false);
    expect(mocks.db.writes.find((write: any) => write.table === "work_policy_rest_moves").values.history.at(-1).action).toBe("rejected");
  });
});

const future = { ...request, replacementDate: "2027-01-20" };
const decision = { id: "r1", approved: true, reason: "موافقة على النقل" };
function pendingMove(approvedBySupervisor: boolean) {
  return {
    id: decision.id, ...future, status: "pending", requestedBy: hr.id, requestedAt: new Date(),
    decidedBy: null, decidedAt: null, decisionNote: null, originalSnapshot: {},
    history: [
      { action: "requested", actorId: hr.id },
      ...(approvedBySupervisor ? [{ action: "supervisor_approved", actorId: supervisor.id }] : []),
    ],
  };
}
const moves = () => mocks.db.writes.filter((w: any) => w.table === "work_policy_rest_moves");
const affectedDays = () => mocks.db.writes.filter((w: any) => ["worker_calendar", "shift_assignments"].includes(w.table));
const notifications = () => mocks.db.writes.filter((w: any) => w.table === "work_policy_outbox" && w.values.action === "notify_supervisor");

describe("Two-stage rest moves to any later week", () => {
  it.each(["2026-12-08", "2027-01-20"])("records the supervisor's explicit approval and routes %s to HR without changing shifts", async replacementDate => {
    mocks.db = fakeDb([[person], [settings], [], [], [], [hr], [], []]);
    const result = await requestRestMove(supervisor, { ...future, replacementDate, approveAsSupervisor: true });
    expect(result).toMatchObject({status: "pending", stage: "administration", duplicate: false});
    expect(moves()[0].values).toMatchObject({
      decidedBy: null, decidedAt: null, history: [
        { action: "requested", actorId: supervisor.id },
        { action: "supervisor_approved", actorId: supervisor.id, reason: request.reason },
      ],
    });
    expect(affectedDays()).toEqual([]);
    expect(notifications().map((w:any) => w.values.payload.recipientId)).toEqual([hr.id]);
    expect(notifications()[0].values.payload.actionUrl).toContain("fromDate=2026-12-04&toDate=2026-12-04");
  });

  it("routes a request opened by HR to the supervisor first and keeps both decisions", async () => {
    mocks.db = fakeDb([[person], [settings], [], [], [], [supervisor], []]);
    const created = await requestRestMove({ id: 1, role: "admin" }, future);
    expect(created).toMatchObject({ status: "pending", stage: "supervisor" });
    expect(notifications().map((w:any) => w.values.payload.recipientId)).toEqual([supervisor.id]);
    expect(affectedDays()).toEqual([]);
    const original = moves()[0].values;
    mocks.db = fakeDb([[original], [person], [settings], [], [], [original], [hr], [], []]);
    const first = await decideRestMove(supervisor, { ...decision, id: created.id, stage: "supervisor" });
    expect(first).toMatchObject({status: "pending", stage: "administration"});
    expect(affectedDays()).toEqual([]);
    expect(notifications()[0].values.payload.recipientId).toBe(hr.id);
    const forwarded = { ...original, ...moves()[0].values };
    expect(forwarded.decidedBy).toBeNull();
    expect(forwarded.history.at(-1).actorId).toBe(supervisor.id);

    mocks.db = fakeDb([[forwarded], [person], [settings], [], [], [forwarded],
      [{id: 19, periodId: 2, status: "planned", supervisorId: 5}], [{id: 2, status: "draft"}],
      [{id: 1}], [{id: 2}], [], [], [], [], []]);
    const final = await decideRestMove(hr, { ...decision, id: created.id, stage: "administration" });
    expect(final).toMatchObject({ status: "approved", stage: null });
    expect(affectedDays().map((w:any) => w.table)).toEqual(["worker_calendar", "worker_calendar", "shift_assignments"]);
    expect(affectedDays()[1].values.date.toISOString().slice(0,10)).toBe(future.replacementDate);
    expect(affectedDays()[2].values.status).toBe("cancelled");
    expect(moves()[0].values.decidedBy).toBe(hr.id);
    expect(moves()[0].values.history.map((event:any)=>event.action)).toEqual(["requested","supervisor_approved","approved"]);
  });

  it("does not let an administrator submit as the supervisor or skip a missing approval", async () => {
    await expect(requestRestMove({id:1,role:"admin"}, { ...future, approveAsSupervisor: true })).rejects.toMatchObject({code:"FORBIDDEN"});
    const pending = pendingMove(false);
    mocks.db = fakeDb([[pending], [person], [settings], [], [], [pending]]);
    await expect(decideRestMove(hr, decision)).rejects.toThrow("موافقة المشرف");
    expect(mocks.db.writes).toEqual([]);
  });

  it("preserves the original rest when a supervisor rejects the request", async () => {
    const pending = pendingMove(false);
    mocks.db = fakeDb([[pending], [person], [settings], [], [], [pending], [], [], []]);
    await expect(decideRestMove(supervisor, { ...decision, approved:false, stage:"supervisor" })).resolves.toMatchObject({status:"rejected",stage:null});
    expect(affectedDays()).toEqual([]);
    expect(moves()[0].values.decidedBy).toBe(supervisor.id);
  });

  it("refuses a repeated supervisor decision, a stale approval or repeated final decision", async () => {
    const pending = pendingMove(true);
    mocks.db = fakeDb([[pending], [person], [settings], [], [], [pending]]);
    await expect(decideRestMove(supervisor, { ...decision, stage:"supervisor" })).rejects.toMatchObject({code:"CONFLICT"});
    expect(mocks.db.writes).toEqual([]);
    mocks.db = fakeDb([[pending], [person], [settings], [], [], [{...pending,status:"approved"}]]);
    await expect(decideRestMove(hr, decision)).rejects.toMatchObject({code:"CONFLICT"});
    expect(mocks.db.writes).toEqual([]);
    vi.setSystemTime(new Date("2026-12-05T09:00:00Z"));
    mocks.db = fakeDb([[pending], [person], [settings], [], [], [pending]]);
    await expect(decideRestMove(hr, decision)).rejects.toThrow("تغيّرت نتيجة التحقق");
    expect(mocks.db.writes).toEqual([]);
  });

  it("keeps a duplicate request in its current stage without a second notification",async()=>{
    const pending = pendingMove(true);
    mocks.db = fakeDb([[person],[settings],[],[],[pending]]);
    await expect(requestRestMove(supervisor, {...future, approveAsSupervisor:true})).resolves.toMatchObject({
      id:pending.id,duplicate:true,stage:"administration",
    });
    expect(mocks.db.writes).toEqual([]);
  });

  it("shows scoped reviewers only their own stage, including legacy requests",async()=>{
    const rows=[{move:pendingMove(false)}, {move:pendingMove(true)}, {move:{...pendingMove(true),status:"approved"}}];
    const range={fromDate:"2026-12-01",toDate:"2026-12-05"};
    mocks.db=fakeDb([rows,rows]);
    const s=await listRestMoves(supervisor,range), a=await listRestMoves(hr,range);
    expect(s.items.map(x=>[x.stage,x.canReview])).toEqual([["supervisor",true],["administration",false],[null,false]]);
    expect(a.items.map(x=>x.canReview)).toEqual([false,true,false]);
  });
});

const punch = (eventType: "check_in"|"check_out"|"break_out"|"break_in", at: string, employeeId = person.employeeId) => ({
  id: eventType + at + employeeId, eventType, eventTimeUtc: new Date(at + "+03:00").toISOString(), employeeId,
});
const evening = [
  punch("check_in","2026-12-04T18:00"),
  punch("check_out","2026-12-05T01:30"),
];
const observed = (items = evening) => ({state:"ready" as const, items, linkedEmployeeIds:[person.employeeId]});
const observation = () => ({
  source:observed(), employeeId:person.employeeId,date:request.originalDate,now:Date.now(),
  records:[],correctedIds:new Set<number>(),adjacent:[],
});
describe("Operational-day evidence for a worked weekly rest",()=>{
  beforeEach(()=>vi.setSystemTime(new Date("2026-12-05T11:00:00Z")));
  it("matches a linked worker across midnight, excluding the previous day, next 04:30 boundary, repeated events and another worker",()=>{
    const source=observed([punch("check_out","2026-12-04T03:30"),...evening,evening[0],punch("check_in","2026-12-04T13:30","other"),punch("check_in","2026-12-05T04:30")]);
    expect(classifyRestAttendance({...observation(),source})).toMatchObject({state:"worked",entries:1,exits:1});
    expect(classifyRestAttendance({...observation(),source:observed([punch("check_in","2026-12-04T15:00","other")])}).state).toBe("no_punches");
  });
  it("requires matching pairs for all shifts and treats orphaned breaks and unfinished shifts as incomplete",()=>{
    const morning=[punch("check_in","2026-12-04T07:00"),punch("check_out","2026-12-04T12:00")];
    expect(classifyRestAttendance({...observation(),source:observed([...morning,...evening])}).state).toBe("worked");
    for(const items of [[evening[0]], [evening[1]], [...morning,evening[0]], [...evening,punch("break_out","2026-12-04T21:00")]]) {
      expect(classifyRestAttendance({...observation(),source:observed(items)}).state).toBe("incomplete");
    }
  });
  it("does not let unavailable, partial, unlinked or empty sources infer rest taken or work",()=>{
    for(const state of ["partial","unavailable","not_configured"] as const){
      expect(classifyRestAttendance({...observation(),source:{...observed(),state}}).state).toBe(state==="partial"?"partial":"unavailable");
    }
    expect(classifyRestAttendance({...observation(),source:{...observed(),linkedEmployeeIds:[]}}).state).toBe("unlinked");
    expect(classifyRestAttendance({...observation(),source:observed([])}).state).toBe("no_punches");
  });
  it("holds a disputed absence and a possible checkout from an adjacent shift for review",()=>{
    expect(classifyRestAttendance({...observation(),records:[{id:1,status:"absent",checkInTime:null,checkOutTime:null}]}).state).toBe("conflict");
    const source=observed([punch("check_in","2026-12-04T04:35"),punch("check_out","2026-12-04T05:10")]);
    expect(classifyRestAttendance({...observation(),source,adjacent:[{workDate:"2026-12-03",startTime:"21:00",endTime:"04:20"}]}).state).toBe("conflict");
  });
  it("accepts an audited matching correction, never just a manual attendance row",()=>{
    const data={...observation(),source:observed([]),records:[{id:4,status:"present" as const,checkInTime:new Date(evening[0].eventTimeUtc),checkOutTime:new Date(evening[1].eventTimeUtc)}]};
    expect(classifyRestAttendance(data).state).toBe("incomplete");
    expect(classifyRestAttendance({...data,correctedIds:new Set([4])}).state).toBe("corrected");
  });
  it("checks scope before looking up attendance; future planning makes no biometric calls",async()=>{
    mocks.scope.mockRejectedValueOnce(new Error("outside"));
    await expect(previewRestAttendance(supervisor,request)).rejects.toThrow("outside");
    mocks.db=fakeDb([[person]]);
    const data=await previewRestAttendance(hr,{workerId:person.id,originalDate:"2026-12-09"});
    expect(data.state).toBe("future");
    expect(mocks.punches).not.toHaveBeenCalled();
  });
  it("leaves missing attendance pending and credits only the replacement when work is subsequently established",async()=>{
    mocks.db=fakeDb([[person],[settings],[],[],[],[],[]]);
    const result=await requestRestMove(supervisor,{...future,approveAsSupervisor:true});
    expect(result).toMatchObject({status:"pending",stage:"administration"});
    const move=moves()[0].values;
    expect(move.originalSnapshot.evidence.state).toBe("no_punches");
    expect(affectedDays()).toEqual([]);
    mocks.db=fakeDb([[move],[person],[settings],[],[],[move],[]]);
    await expect(decideRestMove(hr,{...decision,id:move.id,reviewedEvidence:"no_punches"})).rejects.toThrow("قيد المراجعة");
    expect(mocks.db.writes).toEqual([]);
    mocks.punches.mockResolvedValue(observed());
    mocks.db=fakeDb([[move],[person],[settings],[],[],[move],[],[]]);
    await expect(decideRestMove(hr,{...decision,id:move.id,reviewedEvidence:"no_punches"})).rejects.toThrow("تغيّرت نتيجة");
    expect(mocks.db.writes).toEqual([]);
    mocks.db=fakeDb([[move],[person],[settings],[],[],[move],[],[],[{id:77}]]);
    await expect(decideRestMove(hr,{...decision,id:move.id,reviewedEvidence:"worked"})).rejects.toThrow("يوجد طلب إضافي");
    expect(mocks.db.writes).toEqual([]);
    mocks.db=fakeDb([[move],[person],[settings],[],[],[move],[],[],[],[],[{id:5}],[],[],[]]);
    await expect(decideRestMove(hr,{...decision,id:move.id,reviewedEvidence:"worked"})).resolves.toMatchObject({status:"approved"});
    expect(mocks.punches).toHaveBeenLastCalledWith([12],"2026-12-04","2026-12-04",{refresh:true});
    expect(affectedDays()).toHaveLength(1);
    expect(affectedDays()[0].values.date.toISOString().slice(0,10)).toBe(future.replacementDate);
    expect(moves()[0].values.history.at(-1)).toMatchObject({compensation:true,evidence:{state:"worked"}});
    expect(mocks.db.writes.find((w:any)=>w.values.action==="refresh_worker_balances").values.payload.dates).toEqual([future.replacementDate]);
  });
  it("prevents a second compensatory day even when the original remains a rest day",async()=>{
    mocks.db=fakeDb([[person],[settings],[],[],[{...future,status:"approved"}]]);
    await expect(requestRestMove(supervisor,{...future,replacementDate:"2027-01-21",approveAsSupervisor:true})).rejects.toThrow("سبق اعتماد بديل");
    expect(mocks.db.writes).toEqual([]);
  });
  it("prevents approving a destination with attendance even without a matching shift",async()=>{
    mocks.punches.mockResolvedValueOnce(observed()).mockResolvedValueOnce(observed([punch("check_in","2026-12-05T10:00")]));
    const pending={...pendingMove(true),replacementDate:"2026-12-05"};
    mocks.db=fakeDb([[pending],[person],[settings],[],[],[pending],[],[],[]]);
    await expect(decideRestMove(hr,{...decision,reviewedEvidence:"worked"})).rejects.toThrow("حركة حضور");
    expect(mocks.db.writes).toEqual([]);
  });
});
