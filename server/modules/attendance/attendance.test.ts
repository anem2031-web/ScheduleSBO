import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { eq } from "drizzle-orm";
import {
  attendance,
  attendanceCorrections,
  shiftAssignments,
} from "../../../drizzle/schema";
import { fixtureDb, seed } from "../../shared/isolated-qa";
import * as service from "./attendance.service";
import { attendanceRouter } from "./attendance.router";
let fixture: Awaited<ReturnType<typeof fixtureDb>>;
vi.mock("../../shared/db", () => ({ getDb: async () => fixture.db }));
describe.skipIf(process.env.WARDIA_LOCAL_QA !== "1")(
  "Attendance System",
  () => {
    const date = new Date("2025-01-05");
    const at = (time: string) => new Date("2025-01-05T" + time + ":00+03:00");
    const checkIn = (workerId: number, time = "09:00") =>
      service.recordCheckIn({ workerId, recordedBy: 1, checkInTime: at(time) });
    const checkOut = (workerId: number, time = "18:00") =>
      service.recordCheckOut({
        workerId,
        recordedBy: 1,
        checkOutTime: at(time),
      });
    const rows = (workerId: number) =>
      fixture.db
        .select()
        .from(attendance)
        .where(eq(attendance.workerId, workerId));
    const absent = (workerId: number) =>
      service.markAbsent({ workerId, date, recordedBy: 1, reason: "QA" });
    beforeAll(async () => {
      fixture = await fixtureDb();
      const a = await seed(fixture.db, 1, 10, "2025-01-05");
      await fixture.db
        .insert(shiftAssignments)
        .values(
          Array.from({ length: 10 }, (_, i) => ({
            ...a,
            workerId: i + 1,
            workDate: date,
            startTime: "09:00",
            endTime: "18:00",
            plannedMinutes: 540,
          })),
        );
    });
    afterAll(async () => {
      await fixture?.pool.end();
    });
    it("stores a check-in", async () => {
      await checkIn(1);
      expect(await rows(1)).toMatchObject([
        { checkInTime: at("09:00"), status: "present" },
      ]);
    });
    it("rejects a duplicate open check-in", async () => {
      await checkIn(2);
      await expect(checkIn(2)).rejects.toMatchObject({ code: "BAD_REQUEST" });
      expect(await rows(2)).toHaveLength(1);
    });
    it("derives late status", async () => {
      await checkIn(3, "09:30");
      expect((await rows(3))[0].status).toBe("late");
    });
    it("persists checkout and hours", async () => {
      await checkIn(4);
      expect((await checkOut(4)).actualHours).toBe(9);
      expect((await rows(4))[0].checkOutTime).toEqual(at("18:00"));
    });
    it("rejects checkout without a record", async () => {
      await expect(checkOut(999)).rejects.toMatchObject({ code: "NOT_FOUND" });
    });
    it("derives overtime", async () => {
      await checkIn(5);
      expect((await checkOut(5, "18:30")).overtimeMinutes).toBe(30);
      expect((await rows(5))[0].status).toBe("overtime");
    });
    async function request(workerId: number) {
      await checkIn(workerId, "09:30");
      const [a] = await rows(workerId);
      await service.correctAttendance({
        attendanceId: a.id,
        correctedCheckInTime: at("09:00"),
        reason: "Clock was slow",
        correctedBy: 1,
      });
      return (
        await fixture.db
          .select()
          .from(attendanceCorrections)
          .where(eq(attendanceCorrections.attendanceId, a.id))
      )[0];
    }
    it("keeps correction pending", async () => {
      expect(await request(6)).toMatchObject({
        approvedBy: null,
        correctedCheckIn: at("09:00"),
      });
      expect((await rows(6))[0].checkInTime).toEqual(at("09:30"));
    });
    it("applies only the approved correction", async () => {
      const c = await request(7);
      await service.approveCorrection({
        correctionId: c.id,
        approvedBy: 2,
        approved: true,
      });
      expect((await rows(7))[0].checkInTime).toEqual(at("09:00"));
      expect(
        (
          await fixture.db
            .select()
            .from(attendanceCorrections)
            .where(eq(attendanceCorrections.id, c.id))
        )[0].approvedBy,
      ).toBe(2);
    });
    it("aggregates attendance statistics", async () => {
      await checkIn(8);
      await service.markAbsent({
        workerId: 8,
        date: new Date("2025-01-06"),
        recordedBy: 1,
      });
      expect(
        await service.getStats({
          workerId: 8,
          startDate: date,
          endDate: new Date("2025-01-07"),
        }),
      ).toMatchObject({ totalDays: 2, presentDays: 1, absentDays: 1 });
    });
    const caller = attendanceRouter.createCaller({
      user: { id: 42, role: "worker", workerId: 7 },
    } as any);
    it("enforces correction approval permission", async () => {
      await expect(
        caller.approveCorrection({ correctionId: 1, approved: true }),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    });
    it("restricts worker reads", async () => {
      await expect(
        caller.getByDate({ workerId: 1, date }),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    });
    it("marks absence", async () => {
      await absent(9);
      expect((await rows(9))[0].status).toBe("absent");
    });
    it("rejects absence over attendance", async () => {
      await checkIn(10);
      await expect(absent(10)).rejects.toThrow();
      expect(await rows(10)).toMatchObject([{ status: "present" }]);
    });
  },
);
