import { readFileSync } from "node:fs";
import { saveDutySettings } from "../workers/workers.repository";
import { getWorkerCard } from "../schedules/worker-card.service";
import { syncScheduleExcess, validateScheduleExcess } from "./schedule-excess";
import { settlementEvidence } from "./actual-settlement";
import { beforeAll, afterAll, describe, it, vi, expect } from "vitest";
import { seed, fixtureDb } from "../../shared/isolated-qa";
import * as s from "../../../drizzle/schema";
import { DEFAULT_POLICY_RULES } from "../../../shared/work-policy";
import { addCalendarDays } from "../../../shared/weekly-schedule";
import { weeklyEvaluations } from "./malqa-week";
import { createActualSettlement } from "./actual-settlement";
import { eq } from "drizzle-orm";
import {
  cancelGuarded,
  findAssignmentById,
} from "../schedules/assignments.repository";
import * as reader from "../attendance/attendance.read-model";
const items: reader.ShiftsBiometricEvidence["items"] = [];
let fx: Awaited<ReturnType<typeof fixtureDb>>;
vi.mock("../../shared/db", () => ({ getDb: async () => fx.db }));
describe.skipIf(process.env.WARDIA_LOCAL_QA !== "1")(
  "Malqa local SQL integration",
  () => {
    const start = "2025-02-02";
    const date = (i: number) => new Date(addCalendarDays(start, i));
    beforeAll(async () => {
      vi.spyOn(reader, "readShiftsBiometricEvidence").mockImplementation(
        async () => ({ state: "ready", linkedEmployeeIds: ["QA100"], items }),
      );
      fx = await fixtureDb();
      const db = fx.db;
      const a = await seed(db, 100, 4, start);
      await db.insert(s.workPolicyVersions).values({
        name: "QA",
        effectiveFrom: start,
        rules: { ...DEFAULT_POLICY_RULES },
        createdBy: 100,
        reason: "QA",
      });
      await db
        .insert(s.dayTypes)
        .values({ id: 100, code: "SICK_LEAVE", nameAr: "مرضية" });
      for (const workerId of [100, 101, 102, 103]) {
        await db.insert(s.workerScheduleSettings).values({
          workerId,
          branch: "الملقا",
          weeklyRestDay: 6,
          requiredHoursPerDay: "9.50",
          standardMonthlyHours: "240",
          maxDailyHours: "12",
          hoursIncludeBreak: true,
          breakMinutes: 30,
        });
        const hours =
          workerId === 100
            ? [11, 10, 0, 11, 10, 12, 8]
            : workerId === 101
              ? [0, 0, 0, 0, 0, 0]
              : [workerId === 102 ? 4 : 10, 11, 11, 11, 11, 11];
        for (const [i, h] of hours.entries()) {
          const workDate = date(i);
          if (!h) {
            await db.insert(s.workerCalendar).values({
              workerId,
              date: workDate,
              dayTypeId: 100,
              approvedBy: 100,
              approvedAt: new Date(),
            });
            continue;
          }
          const partial = workerId >= 102 && i === 0;
          const planned = partial ? 11 : h;
          const endTime = String((14 + planned) % 24).padStart(2, "0") + ":00";
          await db.insert(s.shiftAssignments).values({
            ...a,
            id: workerId * 10 + i,
            workerId,
            workDate,
            startTime: "14:00",
            endTime,
            breakMinutes: 30,
            plannedMinutes: planned * 60 - 30,
          });
          const checkInTime = new Date(+workDate + 11 * 3600000);
          if (workerId === 100) {
            for (const [eventType, minutes] of [
              ["check_in", 0],
              ["break_out", 180],
              ["break_in", 210],
              ["check_out", h * 60],
            ] as const)
              items.push({
                id: String(items.length + 1),
                pin: "100",
                employeeId: "QA100",
                nameAr: "تجريبي",
                nameEn: null,
                nameUr: null,
                deviceName: "QA",
                eventType,
                eventTimeUtc: new Date(
                  +checkInTime + minutes * 60000,
                ).toISOString(),
              });
          } else
            await db.insert(s.attendance).values({
              workerId,
              attendanceDate: workDate,
              checkInTime,
              checkOutTime: new Date(+checkInTime + h * 3600000),
              actualHours: String(h),
              recordedBy: 100,
              status: "present",
            });
          if (partial)
            await db.insert(s.requests).values({
              workerId,
              requestDate: workDate,
              requestType: "leave",
              leaveKind: "sick",
              leaveScope: "interval",
              startDate: workDate,
              endDate: workDate,
              startTime: h === 4 ? "18:00" : "00:00",
              endTime,
              reason: "QA",
              submittedBy: 100,
              status: "approved",
              approvedBy: 100,
            });
        }
      }
    }, 20000);
    afterAll(async () => {
      await fx?.pool.end();
    });
    const read = () => weeklyEvaluations([100, 101, 102, 103], start, start);
    it("credits paid breaks, handles overnight punches and keeps Saturday separate", async () => {
      const r = await read();
      expect(r.summaries.get("100:" + start)).toMatchObject({
        attendance: 3240,
        leave: 570,
        total: 3810,
        extra: 30,
        blocked: false,
      });
      expect(r.evidence.get(1006)).toMatchObject({
        part: "independent",
        limit: 480,
      });
    });
    it("excludes 30 minutes stayed late from the weekly total while retaining the paid break", async () => {
      const original = [items[0].eventTimeUtc, items[3].eventTimeUtc];
      try {
        for (const index of [0, 3]) {
          items[index].eventTimeUtc = new Date(
            Date.parse(items[index].eventTimeUtc) + 1800000,
          ).toISOString();
        }
        const r = await read();
        expect(r.summaries.get("100:" + start)).toMatchObject({
          attendance: 3210,
          leave: 570,
          total: 3780,
          extra: 0,
          deficit: 0,
        });
        expect(r.evidence.get(1000)).toMatchObject({
          part: "weekly",
          limit: 0,
        });
      } finally {
        [items[0].eventTimeUtc, items[3].eventTimeUtc] = original;
      }
    });
    it("waives full leave week", async () =>
      expect((await read()).summaries.get("101:" + start)).toMatchObject({
        leave: 3420,
        deficit: 0,
        exempt: true,
      }));
    it("credits partial illness only up to card hours", async () => {
      const r = await read();
      expect(r.summaries.get("102:" + start)).toMatchObject({
        leave: 330,
        attendance: 3540,
      });
      expect(r.summaries.get("103:" + start)).toMatchObject({
        leave: 0,
        attendance: 3900,
      });
    });
    it("switches methods only on the worker's effective Sunday and applies the weekly target across centers", async () => {
      const db = fx.db;
      const workerId = 100;
      const save = (effectiveFrom: string, mode: "weekly" | "daily") =>
        saveDutySettings(
          workerId,
          {
            requiredDailyHours: 10,
            hoursIncludeBreak: true,
            breakMinutes: 30,
            weeklyRestDay: 6,
            branch: "الملقا",
            effectiveFrom,
            changedBy: 100,
            changeReason: "QA policy",
            overtimePolicy: { mode, weeklyMinutes: 3750 },
          },
          12,
        );
      vi.useFakeTimers({ toFake: ["Date"] }).setSystemTime(
        new Date("2025-01-30T12:00:00Z"),
      );
      try {
        await expect(save("2025-02-03", "weekly")).rejects.toMatchObject({
          code: "BAD_REQUEST",
        });
        await save(start, "weekly");
        await save("2025-02-09", "daily");
        const card = await getWorkerCard(workerId);
        expect(card?.scheduledOvertime.map((x) => x.mode)).toEqual([
          "weekly",
          "daily",
        ]);
        vi.setSystemTime(new Date("2025-02-12T12:00:00Z"));
        expect((await getWorkerCard(workerId))?.overtimePolicy?.mode).toBe(
          "daily",
        );
        await db
          .update(s.shiftAssignments)
          .set({ costCenterId: null })
          .where(eq(s.shiftAssignments.id, 1000));
        await db
          .update(s.workerScheduleSettings)
          .set({ branch: "تولان" })
          .where(eq(s.workerScheduleSettings.workerId, 100));
        const weekly = await read();
        expect(weekly.summaries.get("100:" + start)).toMatchObject({
          target: 3600,
          attendance: 3240,
          leave: 600,
          extra: 240,
        });
        const evidence = settlementEvidence(
          weekly.evaluations.get(100)?.get(start),
          1000,
          weekly.evidence.get(1000),
        );
        expect(evidence).toMatchObject({ weekly: 240, planned: 0, overrun: 0 });
        expect(weekly.evidence.get(1006)).toMatchObject({
          part: "independent",
          limit: 480,
        });
        const sync = (overtimeMode: "daily" | "weekly") =>
          db.transaction((tx) =>
            syncScheduleExcess(tx, {
              workerId,
              workDate: start,
              actorId: 100,
              requiredMinutes: 570,
              overtimeMode,
            }),
          );
        await sync("weekly");
        expect(
          await db
            .select()
            .from(s.overtimes)
            .where(eq(s.overtimes.workerId, 100)),
        ).toHaveLength(0);
        vi.setSystemTime(new Date("2025-01-30T12:00:00Z"));
        await save(start, "daily");
        vi.setSystemTime(new Date("2025-02-12T12:00:00Z"));
        await db
          .update(s.shiftAssignments)
          .set({ costCenterId: 100 })
          .where(eq(s.shiftAssignments.id, 1000));
        const daily = await read();
        expect(daily.summaries.has("100:" + start)).toBe(false);
        expect(
          settlementEvidence(
            daily.evaluations.get(100)?.get(start),
            1000,
            daily.evidence.get(1000),
          ),
        ).toMatchObject({ weekly: 0, planned: 60 });
        const generated = await db
          .select()
          .from(s.overtimes)
          .where(eq(s.overtimes.workerId, 100));
        expect(
          generated.some(
            (r) => r.assignmentId === 1000 && r.status === "pending",
          ),
        ).toBe(true);
        await sync("daily");
        await sync("daily");
        const history = await db
          .select()
          .from(s.overtimes)
          .where(eq(s.overtimes.assignmentId, 1000));
        // Moving the shift back to center 100 supersedes the original request.
        expect(history.filter((r) => r.status === "rejected")).toHaveLength(1);
        const pending = history.filter((r) => r.status === "pending");
        expect(pending).toHaveLength(1);
        const [log] = await db
          .select()
          .from(s.auditLogs)
          .where(eq(s.auditLogs.entityId, pending[0].id));
        await db.transaction((tx) =>
          validateScheduleExcess(
            tx,
            pending[0],
            JSON.parse(String(log.newValues)),
          ),
        );
        vi.setSystemTime(new Date("2025-01-30T12:00:00Z"));
        await save(start, "weekly");
        expect(
          (
            await db
              .select()
              .from(s.overtimes)
              .where(eq(s.overtimes.assignmentId, 1000))
          ).map((r) => r.status),
        ).toEqual(["rejected", "rejected"]);
      } finally {
        vi.useRealTimers();
        await db
          .delete(s.workerOvertimePolicies)
          .where(eq(s.workerOvertimePolicies.workerId, 100));
        await db.delete(s.overtimes).where(eq(s.overtimes.workerId, 100));
        await db
          .update(s.shiftAssignments)
          .set({ costCenterId: 100 })
          .where(eq(s.shiftAssignments.id, 1000));
        await db
          .update(s.workerScheduleSettings)
          .set({ branch: "الملقا" })
          .where(eq(s.workerScheduleSettings.workerId, 100));
      }
    }, 20000);
    it("persists a weekly allocation and refuses to spend it twice", async () => {
      const allocate = async (id: number, allocation: number) => {
        const [assignment] = await fx.db
          .select()
          .from(s.shiftAssignments)
          .where(eq(s.shiftAssignments.id, id));

        return fx.db.transaction((tx) =>
          createActualSettlement(tx, {
            assignment,
            part: "weekly",
            actorId: 100,
            allocation,
            reason: "QA overtime",
            sourceSnapshot: {},
          }),
        );
      };
      await allocate(1000, 20);
      expect((await read()).summaries.get("100:" + start)?.remaining).toBe(10);
      await expect(allocate(1001, 20)).rejects.toMatchObject({
        code: "CONFLICT",
      });
      await allocate(1001, 10);
      expect((await read()).summaries.get("100:" + start)?.remaining).toBe(0);
    });
    it("saves a new weekly card and revises only future Sundays on a daily hours edit", async () => {
      const workerId = 190;
      const db = fx.db;
      await db.insert(s.workers).values({id:workerId,employeeId:"QA190",nameAr:"عامل اختبار",departmentId:1,jobTitleId:1});
      vi.useFakeTimers({toFake:["Date"]}).setSystemTime(new Date("2025-01-28T12:00:00Z"));
      try {
        const base={hoursIncludeBreak:true,breakMinutes:30,weeklyRestDay:5,branch:null,changedBy:100};
        await saveDutySettings(workerId,{...base,requiredDailyHours:10.5,
          overtimePolicy:{mode:"weekly",weeklyMinutes:2000}},10);
        const edit={...base,requiredDailyHours:9.5,effectiveFrom:"2025-01-30"};
        await saveDutySettings(workerId,edit,9);
        await saveDutySettings(workerId,edit,9);
        const card=await getWorkerCard(workerId);
        expect(card?.overtimePolicy).toEqual({mode:"weekly",weeklyMinutes:3780});
        expect(card?.scheduledOvertime).toMatchObject([{effectiveFrom:start,mode:"weekly",weeklyMinutes:3420}]);
        await saveDutySettings(workerId,{...edit,requiredDailyHours:8.5,effectiveFrom:"2025-02-02"},8);
        vi.setSystemTime(new Date("2025-02-02T12:00:00Z"));
        expect((await getWorkerCard(workerId))?.overtimePolicy).toEqual({mode:"weekly",weeklyMinutes:3060});
      } finally {
        vi.useRealTimers();
      }
    },20000);
    it("runs the worker policy migration twice without duplicating or replacing configured rules", async () => {
      const sql = readFileSync(
        "drizzle/0019_worker_overtime_policies.sql",
        "utf8",
      );
      const run = async () => {
        for (const statement of sql.split(";").filter((s) => s.trim()))
          await fx.pool.query(statement);
      };
      await fx.db.insert(s.workerOvertimePolicies).values({
        workerId: 103,
        mode: "daily",
        weeklyMinutes: 3450,
        effectiveFrom: "2025-02-02",
        createdBy: 100,
        reason: "custom",
      });
      await run();
      await run();
      const manual = await fx.db
        .select()
        .from(s.workerOvertimePolicies)
        .where(eq(s.workerOvertimePolicies.workerId, 103));
      expect(manual).toHaveLength(1);
      expect(manual[0]).toMatchObject({ mode: "daily", weeklyMinutes: 3450 });
      const rows = await fx.db
        .select()
        .from(s.workerOvertimePolicies)
        .where(eq(s.workerOvertimePolicies.workerId, 101));
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ mode: "weekly", weeklyMinutes: 3780 });
      expect(new Date(rows[0].effectiveFrom).getUTCDay()).toBe(0);
    });
    it("locks a locally punched shift against removal and records a justified HR correction", async () => {
      const row = (await findAssignmentById(1020))!;
      vi.useFakeTimers({ toFake: ["Date"] }).setSystemTime(
        new Date(start + "T15:00:00+03:00"),
      );
      try {
        await expect(
          cancelGuarded(row, "supervisor", 100, "تغيير الموعد"),
        ).rejects.toMatchObject({
          code: "FORBIDDEN",
          message: expect.stringContaining("بصمة حضور"),
        });
        await expect(
          cancelGuarded(row, "hr_admin", 100, " "),
        ).rejects.toMatchObject({ code: "BAD_REQUEST" });
        expect((await findAssignmentById(row.id))?.status).toBe("confirmed");
        await cancelGuarded(row, "hr_admin", 100, "تصحيح إداري موثق");
        expect(await findAssignmentById(row.id)).toMatchObject({
          status: "cancelled",
          cancelReason: "تصحيح إداري موثق",
        });
      } finally {
        vi.useRealTimers();
        await fx.db
          .update(s.shiftAssignments)
          .set({
            status: row.status,
            cancelReason: row.cancelReason,
            updatedBy: row.updatedBy,
            updatedAt: row.updatedAt,
          })
          .where(eq(s.shiftAssignments.id, row.id));
      }
    });
  },
);
