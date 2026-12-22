import { beforeAll, afterAll, expect, it, vi, describe } from "vitest";
import { eq } from "drizzle-orm";
import * as s from "../../../drizzle/schema";
import { fixtureDb, seed } from "../../shared/isolated-qa";
import { closureWeek, previewClosure, saveClosure } from "./early-closure";
let fx: Awaited<ReturnType<typeof fixtureDb>>;
vi.mock("../../shared/db", () => ({ getDb: async () => fx.db }));
describe.skipIf(process.env.WARDIA_LOCAL_QA !== "1")(
  "Center closure in isolated MySQL",
  () => {
    const date = "2031-04-06",
      actor = { id: 961, role: "supervisor" as const };
    const args = { date, centerId: 961, time: "23:00", revision: 0 };
    beforeAll(async () => {
      vi.useFakeTimers({ toFake: ["Date"] }).setSystemTime(
        new Date(date + "T18:30:00Z"),
      );
      fx = await fixtureDb();
      const base = await seed(fx.db, 961, 17, date);
      await seed(fx.db, 980, 1, "2031-04-13");
      const ids = Array.from({ length: 17 }, (_, i) => 961 + i);
      await fx.db
        .insert(s.supervisorAssignments)
        .values(
          ids.map((workerId) => ({
            workerId,
            supervisorId: 961,
            effectiveFrom: new Date(date),
          })),
        );
      await fx.db
        .insert(s.shiftAssignments)
        .values(
          ids.map((workerId) => ({
            ...base,
            workerId,
            workDate: new Date(date),
            startTime: "15:00",
            endTime: "23:30",
            plannedMinutes: 510,
          })),
        );
      await fx.db
        .insert(s.shiftAssignments)
        .values({
          ...base,
          workerId: 980,
          supervisorId: 980,
          costCenterId: 980,
          workDate: new Date(date),
          startTime: "15:00",
          endTime: "23:30",
          plannedMinutes: 510,
        });
    });
    afterAll(async () => {
      vi.useRealTimers();
      await fx?.pool.end();
    });
    it("saves, recomputes, rejects stale versions and isolates centers", async () => {
      const week = await closureWeek(actor, date);
      expect(week.days).toHaveLength(1);
      await expect(
        previewClosure(actor, { ...args, centerId: 980 }),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(
        previewClosure(
          { ...actor, accessScope: { costCenterIds: [980] } },
          args,
        ),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      const { count, fingerprint } = await previewClosure(actor, args);
      expect(count).toBe(17);
      await expect(
        saveClosure(actor, { ...args, time: "22:00", fingerprint }),
      ).rejects.toMatchObject({ code: "CONFLICT" });
      await saveClosure(actor, { ...args, fingerprint });
      expect((await closureWeek(actor, date)).days[0]).toMatchObject({
        time: "23:00",
        revision: 1,
      });
      await expect(
        saveClosure(actor, { ...args, fingerprint }),
      ).rejects.toMatchObject({ code: "CONFLICT" });
      for (const a of [
        { ...args, revision: 1, time: "22:00" },
        { ...args, revision: 2, time: null },
      ]) {
        const preview = await previewClosure(actor, a);
        await saveClosure(actor, { ...a, fingerprint: preview.fingerprint });
      }
      expect((await closureWeek(actor, date)).days[0]).toMatchObject({
        time: null,
        revision: 3,
      });
      expect(
        await fx.db
          .select()
          .from(s.workPolicyOutbox)
          .where(eq(s.workPolicyOutbox.workerId, 961)),
      ).toHaveLength(3);
      expect(
        await fx.db
          .select()
          .from(s.auditLogs)
          .where(eq(s.auditLogs.entityType, "center_early_closures")),
      ).toHaveLength(3);
      expect(
        (
          await fx.db
            .select()
            .from(s.shiftAssignments)
            .where(eq(s.shiftAssignments.workerId, 961))
        )[0].endTime,
      ).toBe("23:30:00");
    });
  },
);
