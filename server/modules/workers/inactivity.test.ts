import { describe, it, expect, vi } from "vitest";
import { dayWorkers } from "../operations/operations.repository";
import {
  getWeeklyBoardPage,
  getOperationalShiftsPage,
} from "../schedules/weekly-board-page.service";
import { sundayOf } from "../../../shared/weekly-schedule";
import { recordEvaluation } from "../policies/policy-storage";
let connection: Awaited<ReturnType<typeof fixtureDb>>["db"];
vi.mock("../../shared/db", () => ({ getDb: async () => connection }));
import { eq, and } from "drizzle-orm";
import { fixtureDb, seed } from "../../shared/isolated-qa";
import * as s from "../../../drizzle/schema";
import {
  checkStopDate,
  isStopped,
  transitionWorker,
  readStops,
  visibleDuring,
} from "./inactivity";
import { operationalDate } from "../../../shared/operational-day";
import { addCalendarDays } from "../../../shared/weekly-schedule";

describe("worker inactivity", () => {
  it("includes the stop day and excludes each return day", () => {
    const stops = [
      { stoppedOn: "2026-12-20", resumedOn: "2026-12-23" },
      { stoppedOn: "2026-12-25", resumedOn: null },
    ];
    expect(
      [19, 20, 22, 23, 24, 25, 26].map((n) => isStopped(stops, "2026-12-" + n)),
    ).toEqual([false, true, true, false, false, true, true]);
  });
  it("rejects missing dates, future dates, dates before hire and overlapping periods", () => {
    for (const date of [undefined, "2026-12-22", "2026-11-03", "2026-12-14"])
      expect(() =>
        checkStopDate(date, "2026-12-21", "2026-12-01", "2026-12-15"),
      ).toThrow();
    expect(checkStopDate("2026-12-20", "2026-12-21", undefined, null)).toBe(
      "2026-12-20",
    );
  });
  it.skipIf(process.env.WARDIA_LOCAL_QA !== "1")(
    "retains prior shifts, withdraws only open cases, and keeps the gap after restoration",
    async () => {
      const { db, pool } = await fixtureDb();
      connection = db;
      const id = 88001,
        today = operationalDate(),
        stop = addCalendarDays(sundayOf(today), -7),
        previous = addCalendarDays(stop, -1);
      try {
        const base = await seed(db, id, 2, previous);
        for (const day of [previous, stop, today]) {
          await db
            .insert(s.shiftAssignments)
            .values({
              ...base,
              workerId: id,
              startTime: "15:00",
              endTime: "00:30",
              crossesMidnight: true,
              plannedMinutes: 570,
              workDate: new Date(day),
            });
          await db
            .insert(s.workPolicyReviews)
            .values({
              id: "case-" + day,
              caseKey: "key-" + day,
              workerId: id,
              workDate: day,
              kind: "possible_absence",
              note: "QA",
              evaluationId: "qa",
              issueHash: "qa",
              status: day === today ? "resolved" : "awaiting_explanation",
            });
        }
        const change = async (
          status: "inactive" | "active",
          expectedStatus: "inactive" | "active",
        ) =>
          db.transaction(async (tx) => {
            const isActive = await transitionWorker(tx, id, status, {
              actorId: id,
              effectiveFrom: stop,
              expectedStatus,
            });
            await tx
              .update(s.workers)
              .set({ status, isActive })
              .where(eq(s.workers.id, id));
          });
        const shown = async (day: string) =>
          (
            await db
              .select()
              .from(s.workers)
              .where(and(eq(s.workers.id, id), visibleDuring(day)))
          ).length;
        await change("inactive", "active");
        await expect(change("inactive", "active")).rejects.toThrow();
        expect(await shown(previous)).toBe(1);
        expect(await shown(stop)).toBe(0);
        expect(await shown(today)).toBe(0);
        expect(await dayWorkers([id], previous)).toHaveLength(1);
        expect(await dayWorkers([id], stop)).toHaveLength(0);
        const admin = { role: "admin" as const, id };
        for (const page of [getWeeklyBoardPage, getOperationalShiftsPage]) {
          expect(
            (await page(admin, stop, { workerIds: [id] })).workers,
          ).toHaveLength(0);
          expect(
            (await page(admin, sundayOf(previous), { workerIds: [id] }))
              .workers,
          ).toHaveLength(1);
        }
        const stale = await recordEvaluation({
          workerId: id,
          workDate: stop,
          policyVersionId: 1,
          input: {},
          result: {},
        });
        expect(stale.stale).toBe(true);
        expect(
          (
            await db
              .select()
              .from(s.shiftAssignments)
              .where(eq(s.shiftAssignments.workerId, id))
              .orderBy(s.shiftAssignments.workDate)
          ).map((r) => r.status),
        ).toEqual(["confirmed", "cancelled", "cancelled"]);
        expect(
          (
            await db
              .select()
              .from(s.workPolicyReviews)
              .where(eq(s.workPolicyReviews.workerId, id))
              .orderBy(s.workPolicyReviews.workDate)
          ).map((r) => r.status),
        ).toEqual(["awaiting_explanation", "withdrawn", "resolved"]);
        await change("active", "inactive");
        expect(await shown(today)).toBe(1);
        expect(await shown(stop)).toBe(0);
        expect((await readStops(db, [id, id + 1], previous, today)).size).toBe(
          1,
        );
      } finally {
        await pool.end();
      }
    },
  );
});
