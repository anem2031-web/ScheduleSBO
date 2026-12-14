import { beforeAll, afterAll, describe, it, vi, expect } from "vitest";
import { seed, fixtureDb } from "../../shared/isolated-qa";
import * as s from "../../../drizzle/schema";
import { DEFAULT_POLICY_RULES } from "../../../shared/work-policy";
import { addCalendarDays } from "../../../shared/weekly-schedule";
import { weeklyEvaluations } from "./malqa-week";
import { createActualSettlement } from "./actual-settlement";
import { eq } from "drizzle-orm";
import { cancelGuarded, findAssignmentById } from "../schedules/assignments.repository";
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
      await db
        .insert(s.workPolicyVersions)
        .values({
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
        await db
          .insert(s.workerScheduleSettings)
          .values({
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
            await db
              .insert(s.workerCalendar)
              .values({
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
          await db
            .insert(s.shiftAssignments)
            .values({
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
            await db
              .insert(s.attendance)
              .values({
                workerId,
                attendanceDate: workDate,
                checkInTime,
                checkOutTime: new Date(+checkInTime + h * 3600000),
                actualHours: String(h),
                recordedBy: 100,
                status: "present",
              });
          if (partial)
            await db
              .insert(s.requests)
              .values({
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
        for (const index of [0,3]) {
          items[index].eventTimeUtc = new Date(Date.parse(items[index].eventTimeUtc) + 1800000).toISOString();
        }
        const r = await read();
        expect(r.summaries.get("100:" + start)).toMatchObject({
          attendance:3210, leave:570, total:3780, extra:0, deficit:0,
        });
        expect(r.evidence.get(1000)).toMatchObject({part:"weekly",limit:0});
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
    it("locks a locally punched shift against removal and records a justified HR correction", async () => {
      const row = (await findAssignmentById(1020))!;
      vi.useFakeTimers({toFake:["Date"]}).setSystemTime(new Date(start+"T15:00:00+03:00"));
      try {
        await expect(cancelGuarded(row, "supervisor",100,"تغيير الموعد")).rejects.toMatchObject({
          code:"FORBIDDEN",message:expect.stringContaining("بصمة حضور"),
        });
        await expect(cancelGuarded(row,"hr_admin",100," ")).rejects.toMatchObject({code:"BAD_REQUEST"});
        expect((await findAssignmentById(row.id))?.status).toBe("confirmed");
        await cancelGuarded(row, "hr_admin",100,"تصحيح إداري موثق");
        expect(await findAssignmentById(row.id)).toMatchObject({status:"cancelled",cancelReason:"تصحيح إداري موثق"});
      } finally {
        vi.useRealTimers();
        await fx.db.update(s.shiftAssignments).set({status:row.status,cancelReason:row.cancelReason,
          updatedBy:row.updatedBy,updatedAt:row.updatedAt}).where(eq(s.shiftAssignments.id,row.id));
      }
    });
  },
);
