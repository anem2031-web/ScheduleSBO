import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as s from "../../../drizzle/schema";
import { shiftDaySnapshot } from "../../../shared/shift-day-snapshot";
import { fixtureDb, seed } from "../../shared/isolated-qa";
import { saveWeeklyCells } from "./weekly-board.service";

let fx: Awaited<ReturnType<typeof fixtureDb>>;
vi.mock("../../shared/db", () => ({ getDb: async () => fx.db }));

describe.skipIf(process.env.WARDIA_LOCAL_QA !== "1")("Single-shift save on isolated MySQL", () => {
  const workerId = 941;
  const supervisor = { id: 941, role: "supervisor" as const };
  const weekStart = "2031-01-05";
  const workDate = "2031-01-06";
  const morning = 9411;
  const evening = 9412;
  const destination = { costCenterId: 941, locationId: 941, departmentId: 941, jobTitleId: null };
  const rows = () => fx.db.select().from(s.shiftAssignments)
    .where(eq(s.shiftAssignments.workerId, workerId)).orderBy(s.shiftAssignments.id);

  beforeAll(async () => {
    // Tomorrow in the supervisor's current week. No current-day device lookup.
    vi.useFakeTimers({ toFake: ["Date"] }).setSystemTime(new Date(weekStart + "T12:00:00Z"));
    fx = await fixtureDb();
    const { db } = fx;
    const base = await seed(db, workerId, 1, weekStart);
    await db.insert(s.supervisorAssignments).values({
      workerId, supervisorId: supervisor.id, effectiveFrom: new Date(weekStart),
    });
    await db.insert(s.departments).values({ id: 941, code: "QA941", nameAr: "قسم اختبار الفترة" });
    await db.insert(s.locations).values({ id: 941, code: "QA941", nameAr: "موقع اختبار الفترة" });
    await db.insert(s.branchLocations).values({ branchId: 941, locationId: 941 });
    await db.insert(s.locationDepartments).values({ locationId: 941, departmentId: 941 });
    await db.insert(s.workerScheduleSettings).values({
      workerId, branch: "941", weeklyRestDay: 6, requiredHoursPerDay: "10.00",
      standardMonthlyHours: "240", maxDailyHours: "12", breakMinutes: 30,
    });
    const slot = { ...base, ...destination, workerId, workDate: new Date(workDate) };
    await db.insert(s.shiftAssignments).values([
      { ...slot, id: morning, startTime: "07:00", endTime: "11:00", plannedMinutes: 240 },
      { ...slot, id: evening, startTime: "16:00", endTime: "21:00", plannedMinutes: 270, breakMinutes: 30 },
    ]);
  });
  afterAll(async () => {
    vi.useRealTimers();
    await fx?.pool.end();
  });

  const save = (targetPeriodId: number, expectedPeriods: ReturnType<typeof shiftDaySnapshot>) =>
    saveWeeklyCells(supervisor, {
      weekStart, supervisorId: supervisor.id, reason: "تعديل موعد انتهاء الفترة المسائية",
      changes: [{
        workerId, workDate, targetPeriodId, expectedPeriods,
        intervals: [
          { ...destination, startTime: "07:00", endTime: "11:00", breakMinutes: 0 },
          { ...destination, startTime: "16:00", endTime: "21:30", breakMinutes: 30, preserveEndTime: true },
        ],
      }],
    });

  it("rejects a different target or a stale sibling without writing anything", async () => {
    const before = await rows();
    const snapshot = shiftDaySnapshot(before);
    await expect(save(99999, snapshot)).rejects.toMatchObject({ code: "CONFLICT" });
    const stale = snapshot.map(p => p.id === morning ? { ...p, endTime: "11:30" } : p);
    await expect(save(evening, stale)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(await rows()).toEqual(before);
  });

  it("updates the selected evening period and leaves the same owner's confirmed morning untouched", async () => {
    const before = await rows();
    expect(before[0]).toMatchObject({ id: morning, status: "confirmed" });
    const snapshot = shiftDaySnapshot(before);
    await expect(save(evening, snapshot)).resolves.toMatchObject({ savedCells: 1 });
    const after = await rows();
    expect(after).toHaveLength(2);
    expect(after[0]).toEqual(before[0]);
    expect(after[1]).toMatchObject({
      id: evening, supervisorId: supervisor.id, status: "planned",
      startTime: "16:00:00", endTime: "21:30:00", breakMinutes: 30, ...destination,
    });
    await expect(save(evening, snapshot)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(await rows()).toEqual(after);
  });
});
