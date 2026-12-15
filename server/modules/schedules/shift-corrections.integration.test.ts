import { beforeAll, afterAll, it, expect, vi, describe } from "vitest";
import { eq } from "drizzle-orm";
import { fixtureDb, seed } from "../../shared/isolated-qa";
import * as s from "../../../drizzle/schema";
import { approveCorrection } from "./weekly-board.service";
import { calculatePolicyDay } from "../policies/policy-engine";
import { recordEvaluation } from "../policies/policy-storage";
import { listPolicyReviews } from "../policies/policies.service";
import { claimScheduleDelivery, stageScheduleDelivery, saveScheduleDelivery, resolveScheduleDeliveryReview } from "./whatsapp-trial-state";
import {
  listCorrections,
  confirmLateArrival,
  rejectCorrection,
  submitCorrection,
} from "./shift-corrections";
let fx: Awaited<ReturnType<typeof fixtureDb>>;
vi.mock("../../shared/db", () => ({ getDb: async () => fx.db }));
describe.skipIf(process.env.WARDIA_LOCAL_QA !== "1")(
  "Shift corrections on isolated MySQL",
  () => {
    const supervisor = { id: 500, role: "supervisor" as const };
    const hr = {
      id: 501,
      role: "hr_admin" as const,
      accessScope: { costCenterIds: [500] },
    };
    const admin = { id: 502, role: "admin" as const };
    const outsider = { ...hr, id: 503, accessScope: { costCenterIds: [501] } };
    const date = "2025-03-02",
      workDate = new Date(date);
    const proposed = { startTime: "15:30", endTime: "01:30" };
    const input = {
      workerId: 500,
      assignmentId: 5001,
      originalStart: "15:00",
      originalEnd: "01:00",
      proposed,
      reason: "تصحيح موثّق لبداية الدوام",
    };
    const get = async (id = 5001) =>
      (
        await fx.db
          .select()
          .from(s.shiftAssignments)
          .where(eq(s.shiftAssignments.id, id))
      )[0];
    beforeAll(async () => {
      fx = await fixtureDb();
      const db = fx.db;
      const base = await seed(db, 500, 1, date);
      await db
        .insert(s.users)
        .values(
          [hr, admin, outsider].map(({ id, role }) => ({
            id,
            role,
            openId: "QA" + id,
          })),
        );
      await db.insert(s.userAccessScopes).values([
        { userId: 501, costCenterIds: [500] },
        { userId: 503, costCenterIds: [501] },
      ]);
      await db
        .insert(s.supervisorAssignments)
        .values({ workerId: 500, supervisorId: 500, effectiveFrom: workDate });
      await db
        .insert(s.departments)
        .values({ id: 500, code: "QA500", nameAr: "قسم التجربة" });
      await db
        .insert(s.locations)
        .values({ id: 500, code: "QA500", nameAr: "موقع التجربة" });
      await db
        .insert(s.branchLocations)
        .values({ branchId: 500, locationId: 500 });
      await db
        .insert(s.locationDepartments)
        .values({ departmentId: 500, locationId: 500 });
      await db
        .insert(s.workerScheduleSettings)
        .values({
          workerId: 500,
          branch: "500",
          weeklyRestDay: 6,
          requiredHoursPerDay: "12.00",
          standardMonthlyHours: "240",
          maxDailyHours: "12",
          breakMinutes: 30,
        });
      await db
        .update(s.schedulePeriods)
        .set({ status: "published" })
        .where(eq(s.schedulePeriods.id, 500));
      const assignment = {
        ...base,
        workerId: 500,
        workDate,
        locationId: 500,
        departmentId: 500,
      };
      await db.insert(s.shiftAssignments).values([
        {
          ...assignment,
          id: 5001,
          startTime: "15:00",
          endTime: "01:00",
          crossesMidnight: true,
          breakMinutes: 30,
          plannedMinutes: 570,
        },
        {
          ...assignment,
          id: 5002,
          startTime: "08:00",
          endTime: "09:00",
          plannedMinutes: 60,
        },
      ]);
      await db
        .insert(s.attendance)
        .values({
          workerId: 500,
          attendanceDate: workDate,
          checkInTime: new Date(date + "T15:30:00+03:00"),
          recordedBy: 500,
          status: "late",
        });
    });
    afterAll(async () => {
      vi.unstubAllEnvs();
      await fx?.pool.end();
    });
    const lateObservation = {
        workDate: date, requiredMinutes: 570,
        periods: [{ id: 5001, startTime: "15:00", endTime: "01:00", supervisorId: 500, breakMinutes: 30 }],
        punches: (["check_in", "break_out", "break_in", "check_out"] as const).map((eventType, i) => ({
          id: String(i), eventType,
          eventTimeUtc: new Date((i === 3 ? "2025-03-03" : date) + "T" + ["15:30","20:00","20:30","01:30"][i] + ":00+03:00").toISOString(),
        })),
      };
    const save = (observation = lateObservation) => recordEvaluation({ workerId: 500, workDate: date, policyVersionId: 1,
        input: observation, result: { ...calculatePolicyDay(observation) } });
    const cases = async () => (await listPolicyReviews(supervisor, {
        fromDate: date, toDate: date, kind: "late", workerId: 500,
      })).items;
    it("keeps overnight makeup on a single late case and serializes confirmation with schedule changes", async () => {
      const original = await get();
      await save();
      await save();
      const rows = await cases();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ status: "awaiting_explanation", minutes: 30,
        makeup: { id: 5001, excludedMinutes: 30, startTime: "15:00", endTime: "01:00" } });
      const makeup = { id: rows[0].id, issueHash: rows[0].issueHash };
      const confirm = { ...input, makeup };
      await expect(confirmLateArrival({ ...supervisor, id: 504 }, confirm)).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(confirmLateArrival(supervisor, { ...confirm, makeup: { ...makeup, issueHash: "0".repeat(64) } })).rejects.toMatchObject({ code: "CONFLICT" });
      const correction = await submitCorrection(supervisor, confirm);
      await expect(confirmLateArrival(supervisor, confirm)).rejects.toMatchObject({ code: "CONFLICT" });
      await rejectCorrection(hr, correction.id, "الموعد الأصلي صحيح");
      await confirmLateArrival(supervisor, confirm);
      await save();
      expect(await cases()).toMatchObject([{ status: "awaiting_hr", explainedBy: 500, minutes: 30 }]);
      await expect(confirmLateArrival(supervisor, confirm)).rejects.toMatchObject({ code: "CONFLICT" });
      await expect(submitCorrection(supervisor, confirm)).rejects.toMatchObject({ code: "CONFLICT" });
      expect(await get()).toEqual(original);
    });
    it("routes only to the authorized reviewers, keeps data unchanged on rejection and blocks duplicate decisions", async () => {
      vi.stubEnv("WHATSAPP_TRIAL_ENABLED","true");
      vi.stubEnv("WHATSAPP_CORRECTION_AUTO_SEND","true");
      vi.stubEnv("WHATSAPP_TRIAL_DELIVERY_MODE","schedule");
      const original = await get();
      await expect(
        submitCorrection({ ...supervisor, id: 504 }, input),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      const { id } = await submitCorrection(supervisor, input);
      expect(await listCorrections(supervisor, 5001)).toMatchObject([{ id, status: "pending" }]);
      expect(await listCorrections(supervisor, 5002)).toEqual([]);
      expect(await listCorrections({ ...supervisor, id: 504 }, 5001)).toEqual([]);
      expect(await get()).toEqual(original);
      await expect(submitCorrection(supervisor, input)).rejects.toMatchObject({
        code: "CONFLICT",
      });
      expect((await listCorrections(hr)).find((r) => r.id === id)?.status).toBe(
        "pending",
      );
      expect(await listCorrections(outsider)).toEqual([]);
      expect(
        (await fx.db.select().from(s.notifications))
          .filter(
            (n) =>
              n.title === "طلب تصحيح فترة دوام" &&
              n.message.includes(String(id)),
          )
          .map((n) => n.userId)
          .sort(),
      ).toEqual([501, 502]);
      await expect(
        approveCorrection(supervisor, id, "اعتماد"),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(
        approveCorrection(outsider, id, "اعتماد"),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      await rejectCorrection(hr, id, "لا يوجد مستند");
      expect(await fx.db.select().from(s.workPolicyOutbox).where(eq(s.workPolicyOutbox.action,"notify_shift_correction"))).toHaveLength(0);
      expect(await listCorrections(supervisor, 5001)).toMatchObject([
        { id, status: "rejected", note: "لا يوجد مستند" },
      ]);
      expect(await get()).toEqual(original);
      expect(
        (await listCorrections(supervisor)).find((r) => r.id === id),
      ).toMatchObject({ status: "rejected", note: "لا يوجد مستند" });
      await expect(approveCorrection(admin, id, "موافق")).rejects.toMatchObject(
        { code: "CONFLICT" },
      );
    });
    it("rolls back a conflicting approval, updates only the requested shift, and preserves publication", async () => {
      const other = await get(5002);
      const bad = await submitCorrection(supervisor, {
        ...input,
        proposed: { startTime: "08:30", endTime: "12:00" },
      });
      await expect(
        approveCorrection(hr, bad.id, "موافق"),
      ).rejects.toMatchObject({ code: "CONFLICT" });
      expect(
        (await listCorrections(hr)).find((r) => r.id === bad.id)?.status,
      ).toBe("pending");
      await rejectCorrection(admin, bad.id, "تعارض");
      // A later punch changes the evidence and reopens the same case.
      const changed = structuredClone(lateObservation);
      changed.punches[3].eventTimeUtc = new Date("2025-03-03T01:29:00+03:00").toISOString();
      await save(changed);
      const [reopened] = await cases();
      expect(reopened).toMatchObject({ status: "awaiting_explanation", makeup: { excludedMinutes: 29 } });
      const { id } = await submitCorrection(supervisor, {
        ...input, makeup: { id: reopened.id, issueHash: reopened.issueHash },
      });
      await approveCorrection(hr, id, "تم التحقق");
      const corrected = await get();
      changed.periods[0].startTime = corrected.startTime.slice(0,5);
      changed.periods[0].endTime = corrected.endTime.slice(0,5);
      await save(changed);
      expect(await cases()).toMatchObject([{ id: reopened.id, status: "withdrawn", makeup: null }]);
      expect(await fx.db.select().from(s.workPolicyOutbox).where(eq(s.workPolicyOutbox.action,"notify_shift_correction")))
        .toMatchObject([{workerId:500,workDate:date,status:"pending",payload:{requestId:id,assignmentId:5001,start:"15:30",end:"01:30"}}]);
      expect(await get()).toMatchObject({
        id: 5001,
        startTime: "15:30:00",
        endTime: "01:30:00",
        status: "confirmed",
        updatedBy: 501,
      });
      expect(await get(5002)).toEqual(other);
      expect(
        (
          await fx.db
            .select()
            .from(s.schedulePeriods)
            .where(eq(s.schedulePeriods.id, 500))
        )[0].status,
      ).toBe("published");
      expect(
        (await listCorrections(supervisor)).find((r) => r.id === id)?.status,
      ).toBe("approved");
      await expect(rejectCorrection(admin, id, "رفض")).rejects.toMatchObject({
        code: "CONFLICT",
      });
    });
    it("refuses stale approval and processes a fresh cancellation without deleting the punch", async () => {
      const cancel = {
        ...input,
        originalStart: "15:30",
        originalEnd: "01:30",
        proposed: null,
      };
      const { id } = await submitCorrection(supervisor, cancel);
      await fx.db
        .update(s.shiftAssignments)
        .set({ endTime: "01:45" })
        .where(eq(s.shiftAssignments.id, 5001));
      await expect(approveCorrection(hr, id, "اعتماد")).rejects.toMatchObject({
        code: "CONFLICT",
      });
      await rejectCorrection(hr, id, "تغيرت الفترة");
      const fresh = await submitCorrection(supervisor, {
        ...cancel,
        originalEnd: "01:45",
      });
      await approveCorrection(admin, fresh.id, "اعتماد الإلغاء");
      expect(await get()).toMatchObject({
        status: "cancelled",
        cancelReason: "اعتماد الإلغاء",
      });
      expect(await get(5002)).toMatchObject({ status: "confirmed" });
      expect(
        (
          await fx.db
            .select()
            .from(s.attendance)
            .where(eq(s.attendance.workerId, 500))
        )[0].checkInTime,
      ).toEqual(new Date(date + "T15:30:00+03:00"));
    });
    it("can confirm a standalone correction without recording delivery of the whole week", async () => {
      const periodId=(await get()).periodId;
      const {claimId}=await claimScheduleDelivery(periodId,500);
      await stageScheduleDelivery(periodId,500,claimId,["الأحد","02/03/2025","إلغاء فترة الدوام","لا توجد فترة مجدولة","—"]);
      await saveScheduleDelivery(periodId,500,claimId,null,"needs_review");
      await resolveScheduleDeliveryReview({periodId,workerId:500,actorId:admin.id,delivered:true,reason:"تم التحقق"});
      const [state]=await fx.db.select().from(s.whatsappTrialScheduleState).where(eq(s.whatsappTrialScheduleState.workerId,500));
      expect(state).toMatchObject({state:"idle",snapshot:null,pendingSnapshot:null});
    });
  },
);
