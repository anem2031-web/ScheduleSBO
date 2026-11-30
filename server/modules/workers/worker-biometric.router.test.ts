import { beforeEach, describe, expect, it, vi } from "vitest";

const { getDb, readDirectory, readIdentity } = vi.hoisted(() => ({
  getDb: vi.fn(),
  readDirectory: vi.fn(),
  readIdentity: vi.fn(),
}));
vi.mock("../../shared/db", () => ({ getDb }));
vi.mock("../attendance/biometric-source-reader", async importOriginal => ({
  ...await importOriginal<typeof import("../attendance/biometric-source-reader")>(),
  readCurrentBiometricDirectory: readDirectory,
  readCurrentBiometricIdentity: readIdentity,
}));

import { workerBiometricLinks } from "../../../drizzle/schema";
import { workerBiometricRouter } from "./worker-biometric.router";

const source = {
  streamId: "70c84f14-67af-4ae8-8bd2-1fccb13a9c52",
  identityId: "18446744073709551614",
  pin: "001",
  name: "Test User",
  deviceName: "Test Device",
};
const savedLinkId = "4dbd1284-216a-4b58-9b66-9caff80b1d73";
const oldLinkId = "3eec670d-ad23-4171-9ef4-844eea1ec844";
const input = { workerId: 45, streamId: source.streamId, identityId: source.identityId, expectedLinkId: null };
const caller = (role: "admin" | "hr_admin" = "admin") =>
  workerBiometricRouter.createCaller({ user: { id: 7, role } } as never);

const where = vi.fn();
const forUpdate = vi.fn();
const values = vi.fn();
const updateWhere = vi.fn();
const updateValues = vi.fn(() => ({ where: updateWhere }));
const insert = vi.fn(() => ({ values }));
const update = vi.fn(() => ({ set: updateValues }));
const select = vi.fn(() => ({ from: () => ({ where }) }));
const tx = { select, insert, update };
const database = { select, transaction: vi.fn(async (operation: (database: typeof tx) => Promise<unknown>) => operation(tx)) };

beforeEach(() => {
  vi.clearAllMocks();
  getDb.mockResolvedValue(database);
  forUpdate.mockReset();
  values.mockReset();
  updateWhere.mockReset();
  where.mockReset().mockReturnValue({ for: forUpdate });
  readDirectory.mockReset();
  readIdentity.mockReset().mockResolvedValue(source);
});

describe("worker biometric linking", () => {
  it("restricts the directory and link mutations to admins before calling storage or the source", async () => {
    const hr = caller("hr_admin");
    for (const call of [
      () => hr.directory(),
      () => hr.links({ workerIds: [45] }),
      () => hr.link(input),
      () => hr.unlink({ workerId: 45, expectedLinkId: savedLinkId }),
    ]) await expect(call()).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(getDb).not.toHaveBeenCalled();
    expect(readIdentity).not.toHaveBeenCalled();
    expect(readDirectory).not.toHaveBeenCalled();
  });

  it("returns verified link statuses and identifies directory entries already assigned", async () => {
    const linked = { ...source, linkId: savedLinkId, workerId: 45 };
    where.mockResolvedValueOnce([linked]).mockResolvedValueOnce([{ identityId: source.identityId, workerId: 45 }]);
    readDirectory.mockResolvedValue({ configured: true, items: [source, { ...source, identityId: "9" }] });
    await expect(caller().links({ workerIds: [45, 46] })).resolves.toEqual({ links: [linked] });
    await expect(caller().directory()).resolves.toMatchObject({
      configured: true, items: [{ identityId: source.identityId, linkedWorkerId: 45 }, { identityId: "9", linkedWorkerId: null }],
    });
  });

  it("persists a current identity's server-supplied PIN, name and device with the audit actor", async () => {
    forUpdate.mockResolvedValueOnce([{ id: 45, isActive: true }]).mockResolvedValueOnce([]);
    await expect(caller().link(input)).resolves.toEqual({ linkId: expect.any(String), workerId: 45, ...source });
    expect(values).toHaveBeenCalledWith({
      id: expect.any(String), workerId: 45, ...source, createdBy: 7, createdAtUtc: expect.anything(),
    });
    expect(insert).toHaveBeenCalledWith(workerBiometricLinks);
  });

  it("accepts a retry of the same link and requires explicit unlink before replacement", async () => {
    const savedLink = { ...source, linkId: savedLinkId, workerId: 45 };
    forUpdate.mockResolvedValueOnce([{ id: 45, isActive: true }]).mockResolvedValueOnce([savedLink]);
    await expect(caller().link(input)).resolves.toEqual(savedLink);
    forUpdate.mockResolvedValueOnce([{ id: 45, isActive: true }]).mockResolvedValueOnce([savedLink]);
    readIdentity.mockResolvedValueOnce({ ...source, identityId: "9" });
    await expect(caller().link({ ...input, identityId: "9", expectedLinkId: savedLinkId })).rejects.toMatchObject({ code: "CONFLICT" });
    expect(insert).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });

  it("rejects missing or archived source identities before writing", async () => {
    readIdentity.mockResolvedValue(null);
    await expect(caller().link(input)).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(database.transaction).not.toHaveBeenCalled();
  });

  it("handles a concurrent assignment using the active identity uniqueness constraint", async () => {
    forUpdate.mockResolvedValueOnce([{ id: 45, isActive: true }]).mockResolvedValueOnce([]);
    values.mockRejectedValue({ cause: { code: "ER_DUP_ENTRY" } });
    await expect(caller().link(input)).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("refuses stale unlink requests and saves who ended the current link", async () => {
    forUpdate.mockResolvedValueOnce([{ id: 45 }]).mockResolvedValueOnce([{ id: savedLinkId }]);
    await expect(caller().unlink({ workerId: 45, expectedLinkId: oldLinkId })).rejects.toMatchObject({ code: "CONFLICT" });
    expect(update).not.toHaveBeenCalled();

    forUpdate.mockResolvedValueOnce([{ id: 45 }]).mockResolvedValueOnce([{ id: savedLinkId }]);
    await expect(caller().unlink({ workerId: 45, expectedLinkId: savedLinkId })).resolves.toEqual({ success: true });
    expect(update).toHaveBeenCalledWith(workerBiometricLinks);
    expect(updateValues).toHaveBeenCalledWith({ revokedBy: 7, revokedAtUtc: expect.anything() });
  });

  it("reports a missing link table without misclassifying workers as unlinked", async () => {
    where.mockRejectedValue({ cause: { code: "ER_NO_SUCH_TABLE" } });
    await expect(caller().links({ workerIds: [45] })).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
      message: "جدول ربط البصمة غير متاح في قاعدة برنامج الجداول.",
    });
  });
});
