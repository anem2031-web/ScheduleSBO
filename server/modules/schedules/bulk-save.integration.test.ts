import { eq, inArray } from "drizzle-orm";
import { drizzle } from "drizzle-orm/mysql2";
import { it, expect, vi } from "vitest";
import * as s from "../../../drizzle/schema";
import { DEFAULT_POLICY_RULES } from "../../../shared/work-policy";
import { fixtureDb, seed } from "../../shared/isolated-qa";
import { getWeeklyBoardPage } from "./weekly-board-page.service";
import { planBulk } from "../../../client/src/features/shifts/bulk-shift-model";
import { shiftDaySnapshot } from "../../../shared/shift-day-snapshot";
import { saveWeeklyCells, swapWeeklyRest } from "./weekly-board.service";

let db: Awaited<ReturnType<typeof fixtureDb>>["db"];
vi.mock("../../shared/db", () => ({ getDb: async () => db }));
it.skipIf(process.env.WARDIA_LOCAL_QA !== "1")(
  "saves up to eight workers in a bounded number of SQL statements",
  async () => {
    const { pool } = await fixtureDb();
    const logs: string[] = [];
    db = drizzle({
      client: pool,
      logger: {
        logQuery(q: string) {
          logs.push(q);
        },
      },
    });
    try {
      const week = "2032-04-04",
        id = 9700,
        actor = { id, role: "supervisor" as const };
      vi.stubEnv("SUPERVISOR_PUNCH_EDIT_OVERRIDE", "true");
      vi.useFakeTimers({ toFake: ["Date"] }).setSystemTime(
        new Date(week + "T10:00:00Z"),
      );
      const dates = [4, 5, 6, 7].map((i) => "2032-04-0" + i);
      const people = Array.from({ length: 8 }, (_, i) => id + i);
      const slot = await seed(db, id, 8, week);
      await db.insert(s.workPolicyVersions).values({
        name: "QA",
        effectiveFrom: week,
        rules: { ...DEFAULT_POLICY_RULES },
        createdBy: id,
        reason: "benchmark",
      });
      await db
        .insert(s.departments)
        .values({ id, code: "D9700", nameAr: "قسم" });
      await db
        .insert(s.locations)
        .values({ id, code: "L9700", nameAr: "موقع" });
      await db
        .insert(s.branchLocations)
        .values({ branchId: id, locationId: id });
      await db
        .insert(s.locationDepartments)
        .values({ locationId: id, departmentId: id });
      await db.insert(s.supervisorAssignments).values(
        people.map((workerId) => ({
          workerId,
          supervisorId: id,
          effectiveFrom: new Date(week),
        })),
      );
      await db.insert(s.workerScheduleSettings).values(
        people.map((workerId) => ({
          workerId,
          branch: String(id),
          weeklyRestDay: 6,
          requiredHoursPerDay: "9.00",
          standardMonthlyHours: "240",
          maxDailyHours: "12",
          breakMinutes: 30,
        })),
      );
      await db.insert(s.workerOvertimePolicies).values(
        people.map((workerId) => ({
          workerId,
          effectiveFrom: week,
          mode: "weekly" as const,
          weeklyMinutes: 3420,
          reason: "benchmark",
          createdBy: id,
        })),
      );
      await db.insert(s.shiftAssignments).values(
        people.flatMap((workerId) =>
          dates.map((date) => ({
            ...slot,
            workerId,
            workDate: new Date(date),
            startTime: "07:00",
            endTime: "16:30",
            breakMinutes: 30,
            plannedMinutes: 540,
            locationId: id,
            departmentId: id,
          })),
        ),
      );
      async function run(
        n: number,
        nd: number,
        time: { startTime?: string; endTime?: string },
        weekly = true,
      ) {
        await db
          .update(s.schedulePeriods)
          .set({ status: "published" })
          .where(eq(s.schedulePeriods.id, id));
        const board = await getWeeklyBoardPage(actor, week, {
          bulkPreview: true,
          workerIds: people.slice(0, n),
        });
        const bulkEdit = { ...time, expectedPublished: true };
        const preview = planBulk(
          { ...board, published: true, override: board.temporaryPunchEdit },
          dates.slice(0, nd),
          bulkEdit,
          { center: "", locationId: "", departmentId: "", period: "" },
          week,
          id,
        );
        const changes = preview
          .filter((r) => r.skip === null)
          .map((r) => r.change);
        expect(changes.length).toBe(nd * n);
        logs.length = 0;
        const t = performance.now();
        const r = await saveWeeklyCells(actor, {
          weekStart: week,
          reason: "تعديل جماعي",
          bulkEdit,
          changes,
        });
        const ms = Math.round(performance.now() - t);
        expect(r.savedCells).toBe(nd * n);
        if (weekly) expect(logs.length).toBeLessThanOrEqual(25);
        console.log("Bulk save", {
          workers: n,
          days: nd,
          sql: logs.length,
          ms,
        });
      }
      let k = 0;
      for (const nd of [1, 4])
        for (const n of [1, 5, 8])
          await run(n, nd, { startTime: 10 + k++ + ":00" });
      const balances = () =>
        db
          .select()
          .from(s.timeBalances)
          .where(inArray(s.timeBalances.workerId, people));
      expect(await balances()).toHaveLength(8);
      await db
        .update(s.timeBalances)
        .set({ executedMinutes: 135 })
        .where(eq(s.timeBalances.workerId, id));
      const active = async () =>
        (
          await db
            .select()
            .from(s.shiftAssignments)
            .where(inArray(s.shiftAssignments.workerId, people))
            .orderBy(s.shiftAssignments.id)
        ).filter((r) => r.status !== "cancelled");
      const previous = await active();
      await run(8, 4, { endTime: "00:00" });
      const updated = await active();
      expect(updated.map((r) => r.id)).toEqual(previous.map((r) => r.id));
      expect(
        updated.every(
          (r) =>
            r.endTime === "00:00:00" &&
            r.plannedMinutes === 510 &&
            r.crossesMidnight,
        ),
      ).toBe(true);
      expect((await balances()).find((r) => r.workerId === id)).toMatchObject({
        scheduledMinutes: 2160,
        executedMinutes: 135,
        remainingMinutes: 1260,
      });
      await run(8, 4, { startTime: "07:00" });
      const restored = await active();
      expect(restored).toHaveLength(32);
      expect(
        restored.every(
          (r) =>
            r.startTime === "07:00:00" &&
            r.endTime === "16:30:00" &&
            r.plannedMinutes === 540 &&
            r.supervisorId === id,
        ),
      ).toBe(true);
      expect(
        (await balances()).every(
          (r) => r.scheduledMinutes === 2280 && r.remainingMinutes === 1140,
        ),
      ).toBe(true);
      const actions = () =>
        db
          .select()
          .from(s.workPolicyOutbox)
          .where(inArray(s.workPolicyOutbox.workerId, people));
      expect(
        (await actions()).filter((r) => r.action === "refresh_worker_balances"),
      ).toHaveLength(44);
      // Compare the two individual editors using the same published schedule.
      for (const quickEdit of [true, false]) {
        await db
          .update(s.schedulePeriods)
          .set({ status: "published" })
          .where(eq(s.schedulePeriods.id, id));
        const current = (await active()).filter(
          (r) =>
            r.workerId === id && r.workDate.toISOString().slice(0, 10) === week,
        );
        const endTime = quickEdit ? "17:00" : "16:30";
        const input = {
          weekStart: week,
          supervisorId: id,
          quickEdit,
          reason: "تعديل نهاية الفترة",
          changes: [
            {
              workerId: id,
              workDate: week,
              targetPeriodId: current[0].id,
              expectedPeriods: shiftDaySnapshot(current),
              intervals: [
                {
                  startTime: "07:00",
                  endTime,
                  breakMinutes: 30,
                  locationId: id,
                  departmentId: id,
                  costCenterId: id,
                  jobTitleId: null,
                },
              ],
            },
          ],
        };
        logs.length = 0;
        const t = performance.now();
        await saveWeeklyCells(actor, input);
        console.log("Individual save", {
          quickEdit,
          sql: logs.length,
          ms: Math.round(performance.now() - t),
        });
        expect(logs.length).toBeLessThanOrEqual(20);
        expect(
          (await active()).find((r) => r.id === current[0].id)?.endTime,
        ).toBe(endTime + ":00");
        expect((await balances()).find((r) => r.workerId === id)).toMatchObject(
          { executedMinutes: 135, scheduledMinutes: quickEdit ? 2310 : 2280 },
        );
        // A second tab must not overwrite the edit with its old day snapshot.
        await expect(saveWeeklyCells(actor, input)).rejects.toMatchObject({
          code: "CONFLICT",
        });
      }
      {
        const current = (await active()).filter(
          (r) =>
            r.workerId === id && r.workDate.toISOString().slice(0, 10) === week,
        );
        const input = {
          weekStart: week,
          supervisorId: id,
          quickEdit: true,
          reason: "تعديل نهاية الفترة",
          changes: [
            {
              workerId: id,
              workDate: week,
              targetPeriodId: current[0].id,
              expectedPeriods: shiftDaySnapshot(current),
              intervals: [
                {
                  startTime: "07:00",
                  endTime: "17:00",
                  breakMinutes: 30,
                  locationId: id,
                  departmentId: id,
                  costCenterId: id,
                  jobTitleId: null,
                },
              ],
            },
          ],
        };
        const request = {
          workerId: id,
          requestDate: new Date(week),
          assignmentId: current[0].id,
          submittedBy: id,
          reason: "QA",
          startDate: new Date(week),
          endDate: new Date(week),
        };
        await db
          .insert(s.requests)
          .values({
            ...request,
            requestType: "leave",
            leaveKind: "permission",
            leaveScope: "period",
            startTime: "07:00",
            endTime: "16:30",
            status: "approved",
          });
        await expect(saveWeeklyCells(actor, input)).rejects.toMatchObject({
          code: "CONFLICT",
          message: expect.stringContaining("استئذان"),
        });
        await db
          .update(s.requests)
          .set({ status: "cancelled" })
          .where(eq(s.requests.assignmentId, current[0].id));
        await db
          .insert(s.requests)
          .values({ ...request, requestType: "correction", status: "pending" });
        await expect(saveWeeklyCells(actor, input)).rejects.toMatchObject({
          code: "CONFLICT",
          message: expect.stringContaining("طلب تصحيح"),
        });
        await db
          .update(s.requests)
          .set({ status: "cancelled" })
          .where(eq(s.requests.assignmentId, current[0].id));
        expect((await active()).find((r) => r.id === current[0].id)).toEqual(
          current[0],
        );
      }
      // Different cards must not require one template write per worker or reuse another worker's hours.
      for (let i = 0; i < 7; i++)
        await db
          .update(s.workerScheduleSettings)
          .set({ requiredHoursPerDay: (8 + i / 4).toFixed(2) })
          .where(eq(s.workerScheduleSettings.workerId, people[i]));
      await run(8, 4, { startTime: "12:15" });
      const varied = await active();
      expect(varied).toHaveLength(32);
      for (const r of varied) {
        const net =
          r.workerId === people[7] ? 540 : 480 + 15 * (r.workerId - id);
        expect(r).toMatchObject({
          startTime: "12:15:00",
          plannedMinutes: net,
          breakMinutes: 30,
        });
        expect(r.endTime).toBe(
          new Date((12 * 60 + 15 + net + 30) * 60000)
            .toISOString()
            .slice(11, 19),
        );
      }
      await run(8, 4, { startTime: "07:00" });
      // The same change affects only the worker on daily overtime, even when
      // several workers have identical hours. A prior approval blocks the full batch.
      await db
        .update(s.workerOvertimePolicies)
        .set({ mode: "daily" })
        .where(eq(s.workerOvertimePolicies.workerId, people[7]));
      await run(8, 1, { endTime: "17:30" }, false);
      const extra = await db
        .select()
        .from(s.overtimes)
        .where(inArray(s.overtimes.workerId, people));
      expect(extra).toMatchObject([
        { workerId: people[7], hours: "1.00", status: "pending" },
      ]);
      await db
        .update(s.overtimes)
        .set({ status: "approved" })
        .where(eq(s.overtimes.id, extra[0].id));
      const before = await active(),
        queue = await actions(),
        totals = await balances();
      await expect(
        run(8, 1, { endTime: "17:00" }, false),
      ).rejects.toMatchObject({ code: "CONFLICT" });
      expect(await active()).toEqual(before);
      expect(await actions()).toEqual(queue);
      expect(await balances()).toEqual(totals);

      // A supervisor editing next Sunday's confirmed shift gets a draft,
      // even when the temporary post-punch override is disabled.
      vi.setSystemTime(new Date("2032-03-31T10:00:00Z"));
      vi.stubEnv("SUPERVISOR_PUNCH_EDIT_OVERRIDE", "false");
      const sunday = before.filter(
        r => r.workerId === id && r.workDate.toISOString().slice(0, 10) === week,
      );
      expect(sunday).toMatchObject([{status:"confirmed", endTime:"17:30:00"}]);
      const edit = {
        weekStart: week, quickEdit: true, reason: "تمديد ربع ساعة",
        changes: [{
          workerId: id, workDate: week, targetPeriodId: sunday[0].id,
          expectedPeriods: shiftDaySnapshot(sunday),
          intervals: [{
            startTime: "07:00", endTime: "17:45", breakMinutes: 30,
            costCenterId: id, departmentId: id, locationId: id, jobTitleId: null,
          }],
        }],
      };
      const period = eq(s.schedulePeriods.id, id);
      await db.update(s.schedulePeriods).set({status:"locked"}).where(period);
      await expect(saveWeeklyCells(actor,edit)).rejects.toMatchObject({code:"PRECONDITION_FAILED"});
      expect(await active()).toEqual(before);
      await db.update(s.schedulePeriods).set({status:"published"}).where(period);
      await expect(saveWeeklyCells(actor,edit)).resolves.toMatchObject({savedCells:1,directEdit:false});
      expect(await db.select().from(s.schedulePeriods).where(period)).toMatchObject([{status:"draft"}]);
      const next = await active();
      expect(next.find(r => r.id === sunday[0].id)).toMatchObject({status:"planned",endTime:"17:45:00"});
      expect(next.filter(r => r.id !== sunday[0].id)).toEqual(before.filter(r => r.id !== sunday[0].id));

      // Weeks beyond next Sunday may mix planned and confirmed assignments.
      vi.setSystemTime(new Date("2032-03-12T10:00:00Z"));
      const workerId = people[1];
      const forWorker = async () => (await active()).filter(r => r.workerId === workerId);
      await db.update(s.shiftAssignments).set({status:"confirmed"})
        .where(inArray(s.shiftAssignments.id, (await forWorker()).map(r => r.id)));
      const [source, monday, tuesday, wednesday] = await forWorker();
      expect([monday.status, tuesday.status, wednesday.status]).toEqual(["confirmed","confirmed","confirmed"]);
      const copy = {
        weekStart: week, quickEdit: true, reason: "نسخ الفترة بالسحب",
        quickSource: { workDate: week, period: shiftDaySnapshot([source])[0] },
        changes: [monday, tuesday].map((target, i) => ({
          workerId, workDate: dates[i+1], targetPeriodId: target.id,
          expectedPeriods: shiftDaySnapshot([target]),
          intervals: [{startTime: source.startTime.slice(0,5), endTime: source.endTime.slice(0,5),
            breakMinutes: source.breakMinutes, costCenterId:id, locationId:id, departmentId:id,
            jobTitleId: source.jobTitleId}],
        })),
      };
      await expect(saveWeeklyCells(actor,copy)).resolves.toMatchObject({savedCells:2,directEdit:false});
      const filled = await forWorker();
      expect(filled[0]).toEqual(source);
      expect(filled.slice(1,3)).toMatchObject([1,2].map(()=>({status:"planned",endTime:source.endTime})));
      await expect(saveWeeklyCells(actor,copy)).rejects.toMatchObject({code:"CONFLICT"});
      await db.update(s.schedulePeriods).set({status:"published"}).where(period);
      const restDate = "2032-04-10";
      await expect(swapWeeklyRest(actor,{
        workerId, workDate:dates[3], restDate, periods:shiftDaySnapshot([wednesday]),
      })).resolves.toMatchObject({savedCells:2,pendingReview:false});
      expect(await db.select().from(s.schedulePeriods).where(period)).toMatchObject([{status:"draft"}]);
      const swapped = await forWorker();
      expect(swapped).toHaveLength(4);
      expect(swapped.some(r=>r.workDate.toISOString().startsWith(dates[3]))).toBe(false);
      expect(swapped.find(r=>r.workDate.toISOString().startsWith(restDate))).toMatchObject({
        status:"planned", startTime:wednesday.startTime, endTime:wednesday.endTime, supervisorId:id,
      });
    } finally {
      vi.useRealTimers();
      vi.unstubAllEnvs();
      await pool.end();
    }
  },
  30000,
);
