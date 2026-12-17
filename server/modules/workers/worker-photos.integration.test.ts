import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as s from "../../../drizzle/schema";
import { fixtureDb, seed } from "../../shared/isolated-qa";
import { workerBiometricRouter } from "./worker-biometric.router";
import { workerPhotosRouter } from "./worker-photos.router";

let fx: Awaited<ReturnType<typeof fixtureDb>>;
vi.mock("../../shared/db", () => ({ getDb: async () => fx.db }));

describe.skipIf(process.env.WARDIA_LOCAL_QA !== "1")(
  "Worker photos on isolated MySQL",
  () => {
    const linked = 810, manual = 811;
    const linkId = "420acbd3-9b6a-4e37-a739-e03a79c8675f";
    const admin = { id: 812, role: "admin" as const };
    const worker = { id: 813, role: "worker" as const };
    const supervisor = { id: 810, role: "supervisor" as const };
    const list = (user: typeof admin | typeof worker | typeof supervisor) =>
      workerPhotosRouter.createCaller({ user } as never)
        .list({ workerIds: [linked, manual] });
    const linkedJpeg = "/9j/" + "AAAA".repeat(36) + "/9k=";
    const manualJpeg = "/9j/" + "BBBB".repeat(36) + "/9k=";

    beforeAll(async () => {
      fx = await fixtureDb();
      const { db } = fx;
      const day = "2025-06-01";
      await seed(db, linked, 2, day);
      await db.insert(s.users).values([admin, worker].map(user => ({
        ...user, openId: "qa" + user.id,
      })));
      await db.insert(s.supervisorAssignments).values({
        workerId: linked, supervisorId: supervisor.id, effectiveFrom: new Date(day),
      });
      await db.update(s.workers).set({ userId: worker.id, fingerprintId: "QA811" })
        .where(eq(s.workers.id, manual));
      await db.insert(s.workerBiometricLinks).values({
        id: linkId, workerId: linked, streamId: "29285a2b-61e6-4369-ae24-04bf0b803923",
        identityId: "810", pin: "0810", deviceName: "QA", createdBy: admin.id,
        createdAtUtc: day + " 00:00:00",
      });
      await db.insert(s.workerProfilePhotos).values([
        {
          workerId: linked, employeeId: "QA810", sourcePin: "0810",
          sourceLinkId: linkId, sourceSha256: "a".repeat(64), jpegBase64: linkedJpeg,
        },
        {
          workerId: manual, employeeId: "QA811", sourcePin: "0911",
          sourceLinkId: null, sourceSha256: "b".repeat(64), jpegBase64: manualJpeg,
        },
      ]);
    });
    afterAll(async () => { await fx?.pool.end(); });

    it("scopes both photos and hides each one as soon as its mapping expires", async () => {
      const ownPhoto = { workerId: manual, jpeg: manualJpeg };
      expect(await list(worker)).toEqual({ items: [ownPhoto] });
      expect(await list(supervisor)).toEqual({
        items: [{ workerId: linked, jpeg: linkedJpeg }],
      });
      await workerBiometricRouter.createCaller({ user: admin } as never)
        .unlink({ workerId: linked, expectedLinkId: linkId });
      expect(await list(admin)).toEqual({ items: [ownPhoto] });
      await fx.db.update(s.workers).set({ fingerprintId: "QA912" })
        .where(eq(s.workers.id, manual));
      expect(await list(admin)).toEqual({ items: [] });
    });
  },
);
