import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as s from "../../../drizzle/schema";
import { shiftDaySnapshot } from "../../../shared/shift-day-snapshot";
import { DEFAULT_POLICY_RULES } from "../../../shared/work-policy";
import { fixtureDb, seed } from "../../shared/isolated-qa";
import { decideRestMove } from "../policies/policy-rest";
import { refreshWorkerBalances, saveCompleteEvaluation } from "../policies/policy-actions";
import { evaluateWorkersForRange } from "../policies/policy-evaluation";
import { saveWeeklyCells, swapWeeklyRest } from "./weekly-board.service";
import { getWeeklyBoardPage } from "./weekly-board-page.service";
import { planBulk } from "../../../client/src/features/shifts/bulk-shift-model";

let fx: Awaited<ReturnType<typeof fixtureDb>>;
vi.mock("../../shared/db", () => ({ getDb: async () => fx.db }));
const workDate = "2032-02-01", restDate = "2032-02-02";
const supervisor = { id: 8967, role: "supervisor" as const };
const admin = { id: 8969, role: "admin" as const };
const reason = "أخذ العامل راحته الأحد وعمل الاثنين";
vi.mock("../attendance/attendance.read-model", async importOriginal => ({
  ...await importOriginal<typeof import("../attendance/attendance.read-model")>(),
  readShiftsBiometricEvidence: async ([id]: number[], date: string, end = date) => ({
    state: id === 8971 || id === 8972 ? "partial" : "ready", linkedEmployeeIds: ["QA" + id],
    items: [workDate, restDate].filter(d => d >= date && d <= end && (d === restDate || id === 8968 || id === 8970)).map(d => ({
      id: d + id, employeeId: "QA" + id, eventType: "check_in", eventTimeUtc: d + "T04:00:00Z",
    })),
  }),
}));

describe.skipIf(process.env.WARDIA_LOCAL_QA !== "1")("retroactive weekly rest in isolated MySQL", () => {
  const rows = (id: number) => fx.db.select().from(s.shiftAssignments).where(eq(s.shiftAssignments.workerId, id));
  const submit = async (workerId: number) => swapWeeklyRest(supervisor, {
    workerId, workDate, restDate, reason, periods: shiftDaySnapshot(await rows(workerId)),
  });
  beforeAll(async () => {
    vi.stubEnv("SUPERVISOR_PUNCH_EDIT_OVERRIDE","true");
    vi.useFakeTimers({ toFake: ["Date"] }).setSystemTime(new Date(restDate + "T10:00:00Z"));
    fx = await fixtureDb();
    const { db } = fx;
    const slot = await seed(db, 8967, 8, workDate);
    await db.insert(s.users).values({ ...admin, openId: "qa8969" });
    await db.insert(s.workPolicyVersions).values({
      name: "QA swap", effectiveFrom: workDate, rules: {...DEFAULT_POLICY_RULES}, createdBy: 8967, reason,
    });
    await db.insert(s.departments).values({ id: 8967, code: "QA8967", nameAr: "قسم التبديل" });
    await db.insert(s.locations).values({ id: 8967, code: "QA8967", nameAr: "موقع التبديل" });
    await db.insert(s.branchLocations).values({ branchId: 8967, locationId: 8967 });
    await db.insert(s.locationDepartments).values({ locationId: 8967, departmentId: 8967 });
    await db.update(s.schedulePeriods).set({status:"published"}).where(eq(s.schedulePeriods.id,8967));
    for (const workerId of [8967, 8968, 8969, 8970, 8971, 8972, 8973, 8974]) {
      await db.insert(s.supervisorAssignments).values({ workerId, supervisorId: 8967, effectiveFrom: new Date(workDate) });
      await db.insert(s.workerScheduleSettings).values({
        workerId, branch: "8967", weeklyRestDay: 1, requiredHoursPerDay: "9.00",
        standardMonthlyHours: "240", maxDailyHours: "12", breakMinutes: 30,
      });
      await db.insert(s.shiftAssignments).values({
        ...slot, workerId, locationId:8967, departmentId:8967, workDate:new Date(workDate),
        startTime:"07:00", endTime:"16:30", plannedMinutes:540, breakMinutes:30,
      });
      if (workerId >= 8973) await db.insert(s.shiftAssignments).values({
        ...slot, workerId, locationId:8967, departmentId:8967, workDate:new Date("2032-02-03"),
        startTime:"07:00", endTime:"16:30", plannedMinutes:540, breakMinutes:30,
      });
    }
  });
  afterAll(async () => { vi.useRealTimers(); vi.unstubAllEnvs(); await fx?.pool.end(); });
  const notices = async () => (await fx.db.select().from(s.notifications).where(eq(s.notifications.userId,admin.id)))
    .filter(n=>n.title.includes("للاطلاع"));

  it("moves the confirmed shift and queues both dates without changing the weekly card", async () => {
    const {db} = fx;
    await db.insert(s.attendance).values({workerId:8967, attendanceDate:new Date(restDate),
      checkInTime:new Date(restDate + "T04:00:00Z"), status:"present"});
    const punches = () => db.select().from(s.attendance).where(eq(s.attendance.workerId,8967));
    const before = await punches();
    const sunday = (await evaluateWorkersForRange([8967],workDate,workDate)).get(8967)!.get(workDate)!;
    await saveCompleteEvaluation(db,8967,workDate,sunday);
    const absence = async () => (await db.select().from(s.workPolicyReviews).where(eq(s.workPolicyReviews.workerId,8967)))
      .find(row => row.kind === "possible_absence" && row.workDate === workDate);
    expect((await absence())?.status).toBe("awaiting_explanation");
    await expect(submit(8967)).resolves.toMatchObject({savedCells:2,pendingReview:false});
    expect((await rows(8967)).filter(a=>a.status==="confirmed")).toMatchObject([
      {workDate:new Date(restDate),startTime:"07:00:00",endTime:"16:30:00",breakMinutes:30},
    ]);
    expect(await punches()).toEqual(before);
    expect(await db.select().from(s.workerScheduleSettings).where(eq(s.workerScheduleSettings.workerId,8967)))
      .toMatchObject([{weeklyRestDay:1}]);
    expect(await db.select().from(s.schedulePeriods).where(eq(s.schedulePeriods.id,8967))).toMatchObject([{status:"published"}]);
    const queued = await db.select().from(s.workPolicyOutbox).where(eq(s.workPolicyOutbox.workerId,8967));
    expect(queued.filter(a=>a.action==="refresh_worker_balances")).toMatchObject([{payload:{dates:[restDate,workDate]}}]);
    await refreshWorkerBalances(queued.find(a=>a.action==="refresh_worker_balances")!);
    expect((await absence())?.status).toBe("withdrawn");
    const monday = (await evaluateWorkersForRange([8967],workDate,restDate)).get(8967)!.get(restDate)!;
    expect(monday.input.restDay).toBe(false);
    expect(monday.result.periods[0].checkInUtc).toContain("04:00:00");
    expect(await punches()).toEqual(before);
    expect(await notices()).toHaveLength(0);
  });
  it("swaps an earlier open week with partial evidence without an unsubstantiated notice", async () => {
    vi.setSystemTime(new Date("2032-02-10T10:00:00Z"));
    try {
      await expect(submit(8971)).resolves.toMatchObject({savedCells:2,pendingReview:false});
      expect(await notices()).toHaveLength(0);
    } finally { vi.setSystemTime(new Date(restDate + "T10:00:00Z")); }
  });
  it("lets the owning supervisor finish an admin's identical swap with partial evidence and no punch", async () => {
    const workerId = 8972;
    const input = {workerId,workDate,restDate,reason,periods:shiftDaySnapshot(await rows(workerId))};
    const moves = () => fx.db.select().from(s.workPolicyRestMoves).where(eq(s.workPolicyRestMoves.workerId,workerId));
    vi.stubEnv("SUPERVISOR_PUNCH_EDIT_OVERRIDE","false");
    try {
      await expect(swapWeeklyRest(admin,input)).resolves.toMatchObject({pendingReview:true,savedCells:0});
    } finally { vi.stubEnv("SUPERVISOR_PUNCH_EDIT_OVERRIDE","true"); }
    const [pending] = await moves();
    expect(() => swapWeeklyRest({...supervisor,id:8980},input)).toThrow(expect.objectContaining({code:"FORBIDDEN"}));
    expect(await moves()).toMatchObject([{id:pending.id,status:"pending"}]);
    await expect(submit(workerId)).resolves.toMatchObject({savedCells:2,pendingReview:false});
    expect(await moves()).toMatchObject([{id:pending.id,requestedBy:admin.id,decidedBy:supervisor.id,status:"approved"}]);
    expect((await rows(workerId)).filter(a=>a.status==="confirmed")).toMatchObject([{workDate:new Date(restDate)}]);
    expect(await notices()).toHaveLength(0);
  });
  it("completes an identical pending swap once, even with a punch, and sends only an informational notice", async () => {
    const moves = () => fx.db.select().from(s.workPolicyRestMoves).where(eq(s.workPolicyRestMoves.workerId,8970));
    vi.stubEnv("SUPERVISOR_PUNCH_EDIT_OVERRIDE","false");
    try {
      await expect(submit(8970)).resolves.toMatchObject({savedCells:0,pendingReview:true});
    } finally { vi.stubEnv("SUPERVISOR_PUNCH_EDIT_OVERRIDE","true"); }
    const [pending] = await moves();
    await expect(submit(8970)).resolves.toMatchObject({savedCells:2,pendingReview:false});
    expect(await moves()).toMatchObject([{id:pending.id,status:"approved"}]);
    const queued = await fx.db.select().from(s.workPolicyOutbox).where(eq(s.workPolicyOutbox.workerId,8970));
    expect(queued.filter(a=>a.action==="notify_supervisor" && a.payload.recipientId===admin.id))
      .toMatchObject([{status:"completed",lastError:expect.stringContaining("STALE:")}]);
    expect((await rows(8970)).filter(a=>a.status==="confirmed")).toMatchObject([{workDate:new Date(restDate)}]);
    expect(await notices()).toMatchObject([{type:"info",message:expect.stringContaining("QA8970")}]);
  });
  it("swaps a completed shift immediately and preserves the stored check-in on the new rest day", async () => {
    const {db} = fx;
    await db.update(s.shiftAssignments).set({status:"completed"}).where(eq(s.shiftAssignments.workerId,8969));
    await db.insert(s.attendance).values({workerId:8969, attendanceDate:new Date(workDate),
      checkInTime:new Date(workDate + "T04:00:00Z"), status:"present"});
    const punches = () => db.select().from(s.attendance).where(eq(s.attendance.workerId,8969));
    const before = await punches();
    await expect(submit(8969)).resolves.toMatchObject({savedCells:2,pendingReview:false});
    expect(await punches()).toEqual(before);
    expect((await notices()).filter(n=>n.message.includes("QA8969"))).toHaveLength(1);
    expect((await rows(8969)).filter(a=>a.status==="confirmed")).toMatchObject([{workDate:new Date(restDate)}]);
  });
  it("checks the entire bulk preview before changing two workers over two days", async () => {
    const ids = [8973,8974];
    const read = () => Promise.all(ids.map(rows));
    const before = await read();
    const board = await getWeeklyBoardPage(supervisor,workDate,{bulkPreview:true,workerIds:ids});
    const bulkEdit = {startTime:"14:00",expectedPublished:true};
    const preview = planBulk({...board,published:true,override:board.temporaryPunchEdit},
      [workDate,restDate,"2032-02-03"],bulkEdit,{center:"",locationId:"",departmentId:"",period:""},restDate,supervisor.id);
    expect(preview.filter(r=>r.skip==="off")).toHaveLength(2);
    const changes = preview.filter(r=>r.skip===null).map(r=>r.change);
    expect(changes).toHaveLength(4);
    const input = {weekStart:workDate, reason:"تغيير بداية الدوام", bulkEdit, changes};
    const unpublished = structuredClone(input);
    unpublished.bulkEdit.expectedPublished=false;
    await expect(saveWeeklyCells(supervisor,unpublished)).rejects.toMatchObject({code:"CONFLICT"});
    const stale = structuredClone(input);
    stale.changes[3].expectedPeriods[0].startTime = "06:00";
    await expect(saveWeeklyCells(supervisor,stale)).rejects.toMatchObject({code:"CONFLICT"});
    const wrong = structuredClone(input);
    wrong.changes[3].intervals[0].endTime = "23:00";
    await expect(saveWeeklyCells(supervisor,wrong)).rejects.toMatchObject({code:"CONFLICT"});
    expect(await read()).toEqual(before);
    await expect(saveWeeklyCells(supervisor,input)).resolves.toMatchObject({savedCells:4});
    for (const workerRows of await read()) {
      const active = workerRows.filter(r=>r.status!=="cancelled");
      expect(active.map(r=>r.workDate.toISOString().slice(0,10)).sort()).toEqual([workDate,"2032-02-03"]);
      for (const row of active) expect(row).toMatchObject({
        startTime:"14:00:00",endTime:"23:30:00",plannedMinutes:540,breakMinutes:30,
        supervisorId:8967,locationId:8967,departmentId:8967,
      });
    }
  });
  it("keeps a punch conflict pending, then applies the reviewed move atomically to a locked week", async () => {
    const {db} = fx;
    const before = await rows(8968);
    await db.update(s.schedulePeriods).set({status:"locked"}).where(eq(s.schedulePeriods.id,8967));
    await expect(submit(8968)).resolves.toMatchObject({savedCells:0,pendingReview:true});
    expect(await rows(8968)).toEqual(before);
    const [move] = await db.select().from(s.workPolicyRestMoves).where(eq(s.workPolicyRestMoves.workerId,8968));
    const decision = {id:move.id,approved:true,reason:"راجعت البصمة واعتمدت التصحيح"};
    await expect(decideRestMove(admin,{...decision,reviewedEvidence:"no_punches"})).rejects.toMatchObject({code:"CONFLICT"});
    expect(await rows(8968)).toEqual(before);
    await expect(decideRestMove(admin,{...decision,reviewedEvidence:"incomplete"})).resolves.toMatchObject({status:"approved"});
    expect((await rows(8968)).filter(a=>a.status==="confirmed")).toMatchObject([{workDate:new Date(restDate)}]);
    expect(await db.select().from(s.schedulePeriods).where(eq(s.schedulePeriods.id,8967))).toMatchObject([{status:"locked"}]);
  });
});
