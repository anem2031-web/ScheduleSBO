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

  it("atomically edits separate days, preserving each sibling and rejecting stale or conflicting fills", async () => {
    const admin = { id: 942, role: "admin" as const };
    await fx.db.insert(s.users).values({ ...admin, openId: "qa942" });
    const dates = ["2031-01-08", "2031-01-09"];
    const selected = async () => (await rows()).filter(a =>
      dates.includes(a.workDate.toISOString().slice(0, 10)));
    const quick = { weekStart, quickEdit: true, supervisorId: supervisor.id };
    const add = (day: string, startTime: string, endTime: string) => ({
      workerId, workDate: day, targetPeriodId: null,
      expectedPeriods: shiftDaySnapshot([]), intervals: [{ ...destination, startTime, endTime }],
    });
    const first = dates.map(d => add(d, "07:00", "11:00"));
    const original = (await rows()).find(a => a.id === morning)!;
    const quickSource = { workDate, period: shiftDaySnapshot([original])[0] };
    await expect(saveWeeklyCells(admin, { ...quick, quickSource, changes: first })).resolves.toMatchObject({ savedCells: 2 });
    const mornings = await selected();
    const second = dates.map((day, i) => ({
      ...add(day, "16:00", "00:30"),
      expectedPeriods: shiftDaySnapshot([mornings[i]]),
    }));
    const overlap = { ...second[1], intervals: [{ ...destination, startTime: "10:00", endTime: "15:00" }] };
    for (const invalid of [first[1], overlap]) {
      await expect(saveWeeklyCells(admin, { ...quick, changes: [second[0], invalid] }))
        .rejects.toMatchObject({ code: "CONFLICT" });
      expect(await selected()).toEqual(mornings);
    }
    await expect(saveWeeklyCells(admin, { ...quick, changes: second })).resolves.toMatchObject({ savedCells: 2 });
    const split = await selected();
    expect(split.slice(0, 2)).toEqual(mornings);
    const edits = dates.map((day, i) => ({
      ...add(day, "16:00", "00:45"),
      targetPeriodId: split[i + 2].id,
      expectedPeriods: shiftDaySnapshot([mornings[i], split[i + 2]]),
    }));
    await expect(saveWeeklyCells(admin, { ...quick, changes: edits, reason: "تعديل وقت الانصراف" }))
      .resolves.toMatchObject({ savedCells: 2 });
    const after = await selected();
    expect(after.slice(0, 2)).toEqual(mornings);
    expect(after.slice(2).map(a => a.endTime)).toEqual(["00:45:00", "00:45:00"]);
    expect(after.slice(2).every(a => a.crossesMidnight && a.plannedMinutes === 525)).toBe(true);
    expect((await rows()).find(a => a.id === morning)).toEqual(original);
  });
});
