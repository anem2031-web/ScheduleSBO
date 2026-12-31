import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { fixtureDb } from "../../shared/isolated-qa";
import {
  shiftPunchCache,
  shiftPunchSync,
  workerBiometricLinks,
  workers,
} from "../../../drizzle/schema";
import { syncShiftPunches, cachedShiftPunches, reconcileShiftPunches, runScheduledReplay } from "./shift-punch-cache";

let fx: Awaited<ReturnType<typeof fixtureDb>>;
vi.mock("../../shared/db", () => ({ getDb: async () => fx.db }));
const streamId = "72010410-08ab-44ef-9068-1158b3bfe2d1";
const date = "2031-01-05";
const fetchSource = vi.fn<typeof fetch>();
const link = (workerId: number, pin: string) => ({
  id: String(workerId),
  workerId,
  streamId,
  pin,
  identityId: pin,
  createdBy: 4600,
  deviceName: "Clock",
  createdAtUtc: "2031-01-01 00:00:00.000000",
});
const punch = (hex: string, pin = "1", time = date + "T07:00:00Z") => ({
  sourceEventId: hex.repeat(64),
  sourceDeviceId: "5",
  sourceDeviceUserId: pin,
  sourceIdentityId: pin,
  eventType: "check_in",
  rawState: "0",
  eventTimeUtc: time,
});
const respond = (items: ReturnType<typeof punch>[], nextCursor: string, hasMore = false) =>
  fetchSource.mockResolvedValueOnce(
    Response.json({
      schemaVersion: 1,
      streamId,
      nextCursor,
      items,
      hasMore,
    }),
  );
const read = (id: number) => cachedShiftPunches([id], date, date);
const position = async () =>
  (await fx.db.select().from(shiftPunchSync))[0].cursor;

describe.skipIf(process.env.WARDIA_LOCAL_QA !== "1")(
  "local-only clock mirror",
  () => {
    beforeAll(async () => {
      fx = await fixtureDb();
      vi.stubEnv("BIOMETRIC_SOURCE_STREAM_ID", streamId);
      vi.stubEnv("BIOMETRIC_SOURCE_API_TOKEN", "x".repeat(43));
      vi.stubGlobal("fetch", fetchSource);
      await fx.db.insert(workers).values(
        [4600, 4601, 4602].map((id) => ({
          id,
          employeeId: "QA" + id,
          nameAr: "اختبار",
          jobTitleId: 1,
          departmentId: 1,
        })),
      );
      await fx.db
        .insert(workerBiometricLinks)
        .values([link(4600, "1"), link(4601, "2")]);
    });
    afterAll(async () => {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
      await fx.pool.end();
    });
    it("does not wait for or call the source on page visits, including cold start", async () => {
      expect((await read(4600)).state).toBe("partial");
      respond(
        [
          punch("a"),
          punch("b", "2"),
          punch("d", "9"),
          punch("c", "1", "2031-01-06T01:30:00Z"),
        ],
        "4",
      );
      await syncShiftPunches();
      expect((await fx.db.select().from(shiftPunchCache)).length).toBe(3);
      for (const id of [4600, 4601, 4600]) {
        const out = await read(id);
        expect(out.state).toBe("ready");
        expect(out.items.map((row) => row.employeeId)).toEqual(["QA" + id]);
      }
      expect(fetchSource).toHaveBeenCalledTimes(1);
    });
    it("resumes after the committed cursor and includes late and overnight punches", async () => {
      respond(
        [
          punch("e", "1", "2031-01-06T01:29:59.999999Z"),
          punch("f", "1", date + "T04:00:00Z"),
        ],
        "6",
      );
      await syncShiftPunches();
      expect(String(fetchSource.mock.calls.at(-1)![0])).toContain("after_id=4");
      expect((await read(4600)).items.map((p) => p.id[0])).toEqual([
        "f",
        "a",
        "e",
      ]);
      expect(await position()).toBe("6");
    });
    it("can replay from zero to fill historical gaps without copying existing events twice", async () => {
      const before = await fx.db.select().from(shiftPunchSync);
      await fx.db.update(shiftPunchSync).set({
        cursor: "0", complete: false, revision: before[0].revision + 1,
      }).where(eq(shiftPunchSync.streamId, streamId));
      expect((await read(4600)).state).toBe("partial");
      respond([punch("a"), punch("9", "1", "2031-01-06T09:00:00Z")], "6");
      await syncShiftPunches();
      expect(String(fetchSource.mock.calls.at(-1)![0])).toContain("after_id=0");
      expect(await position()).toBe("6");
      expect((await read(4600)).state).toBe("ready");
      expect((await read(4600)).items).toHaveLength(3);
      expect((await cachedShiftPunches([4600], "2031-01-06", "2031-01-06")).items).toHaveLength(2);
    });
    it("recovers late visibility behind the cursor without advancing live state", async () => {
      const before = await fx.db.select().from(shiftPunchSync);
      const missing = punch("7", "2", date + "T09:00:00Z");
      for (const inserted of [1, 0]) {
        respond([punch("b", "2"), missing], "5");
        expect(await reconcileShiftPunches("0")).toEqual({
          hasMore: false, nextCursor: "5", inserted,
        });
        expect(await fx.db.select().from(shiftPunchSync)).toEqual(before);
        expect((await read(4601)).items).toHaveLength(2);
      }
      respond([punch("b", "2", date + "T10:00:00Z")], "5");
      await expect(reconcileShiftPunches("0")).rejects.toThrow("Source event changed");
      expect(await fx.db.select().from(shiftPunchSync)).toEqual(before);
    });
    it("rolls back conflicting batches and marks old evidence provisional on outage", async () => {
      respond([punch("a", "1", date + "T09:00:00Z")], "7");
      await expect(syncShiftPunches()).rejects.toThrow("Source event changed");
      expect(await position()).toBe("6");
      await fx.db
        .update(shiftPunchSync)
        .set({ checked: new Date(Date.now() - 90_000) });
      fetchSource.mockRejectedValueOnce(new Error("offline"));
      await expect(syncShiftPunches()).rejects.toThrow();
      const stale = await read(4600);
      expect(stale.state).toBe("partial");
      expect(stale.items).toHaveLength(3);
      expect(stale.checkedAtUtc).toBeDefined();
    });
    it("hides revoked links immediately and never reassigns old movements after a replay", async () => {
      await fx.db
        .update(workerBiometricLinks)
        .set({ revokedAtUtc: "2031-01-07 00:00:00.000000" })
        .where(eq(workerBiometricLinks.workerId, 4600));
      await fx.db
        .insert(workerBiometricLinks)
        .values({
          ...link(4602, "1"),
          createdAtUtc: "2031-01-08 00:00:00.000000",
        });
      expect((await read(4600)).items).toHaveLength(0);
      expect((await read(4602)).items).toHaveLength(0);
      respond([punch("a"), punch("b", "2")], "6");
      await syncShiftPunches();
      expect(String(fetchSource.mock.calls.at(-1)![0])).toContain("after_id=0");
      expect((await read(4602)).items).toHaveLength(0);
      expect((await read(4601)).items).toHaveLength(2);
    });
    it("limits repairs by punch time, reuses indexed pages and leaves the live cursor alone", async () => {
      const before = await fx.db.select().from(shiftPunchSync);
      const now = Date.parse("2031-01-15T00:00:00Z"); // 03:00 in Riyadh
      const hour = 3600_000;
      const row = (id: string, age: number) => punch(id, "2", new Date(now - age).toISOString());
      const old = row("0", 192 * hour);
      const daily = row("1", 191 * hour);
      const border = row("2", 48 * hour);
      const outside = row("3", 48 * hour + 1);
      const recent = row("4", hour);
      const saved = async () => (await fx.db.select().from(shiftPunchCache))
        .map(event => event.eventId[0]).filter(id => "012345".includes(id)).sort();
      const clock = vi.spyOn(Date, "now").mockReturnValue(now);
      try {
        respond([old], "1", true);
        respond([daily], "2", true);
        respond([border, outside], "4", true);
        respond([recent], "5");
        expect(await runScheduledReplay(now)).toBe(now + hour);
        expect(await saved()).toEqual(["2", "4"]);
        expect(fetchSource.mock.calls.at(-1)?.[0].toString()).toContain("after_id=4");
        clock.mockReturnValue(now + hour);
        // Read one boundary hour of overlap, but repair only the last eight days.
        respond([old], "1", true);
        respond([daily], "2", true);
        respond([border, outside], "4", true);
        respond([recent], "5");
        await runScheduledReplay(now + hour);
        expect(String(fetchSource.mock.calls.at(-4)![0])).toContain("after_id=0");
        expect(await saved()).toEqual(["1", "2", "3", "4"]);
        const calls = fetchSource.mock.calls.length;
        await runScheduledReplay(now + hour);
        expect(fetchSource).toHaveBeenCalledTimes(calls);
        clock.mockReturnValue(now + 2 * hour);
        respond([recent, row("5", 2 * hour)], "6");
        await runScheduledReplay(now + 2 * hour);
        expect(String(fetchSource.mock.calls.at(-1)![0])).toContain("after_id=4");
        expect(await saved()).toEqual(["1", "2", "3", "4", "5"]);
        const first = Date.parse("2031-02-01T01:00:00Z");
        clock.mockReturnValue(first);
        respond([old, daily, border, outside, recent], "6");
        await runScheduledReplay(first);
        expect(String(fetchSource.mock.calls.at(-1)![0])).toContain("after_id=0");
        expect(await saved()).toEqual(["0", "1", "2", "3", "4", "5"]);
        expect(await fx.db.select().from(shiftPunchSync)).toEqual(before);
      } finally {
        clock.mockRestore();
      }
    });
  },
);
