import { MySqlDialect } from "drizzle-orm/mysql-core";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { getDb, getScopedWorkerIds } = vi.hoisted(() => ({
  getDb: vi.fn(),
  getScopedWorkerIds: vi.fn(),
}));
vi.mock("../../shared/db", () => ({ getDb }));
vi.mock("../../shared/worker-scope", () => ({ getScopedWorkerIds }));

import { workerPhotosRouter } from "./worker-photos.router";

const caller = (role = "supervisor", permissions = ["workers:read"]) =>
  workerPhotosRouter.createCaller({
    user: { id: 7, role, permissions, workerId: role === "worker" ? 45 : undefined },
  } as never);

const linkId = "67a86df7-e919-46c2-a21d-3de2952521a8";
const jpeg = "/9j/" + "AAAA".repeat(36) + "/9k=";
const photo = {
  workerId: 45,
  jpeg,
  employeeId: "0045",
  currentEmployeeId: "0045",
  sourcePin: "0302",
  sourceLinkId: linkId,
  activeLinkId: linkId,
  activePin: "0302",
  fingerprintId: "0045",
};
const unlinked = {
  ...photo,
  sourceLinkId: null,
  // An administrator confirmed this mapping while the card's fingerprint
  // number was its default employee number, not the device's source PIN.
  activeLinkId: null,
  activePin: null,
};
const expected = { items: [{ workerId: photo.workerId, jpeg }] };
const where = vi.fn();
const select = vi.fn(() => ({
  from: () => ({ innerJoin: () => ({ leftJoin: () => ({ where }) }) }),
}));

beforeEach(() => {
  vi.clearAllMocks();
  getDb.mockResolvedValue({ select });
  getScopedWorkerIds.mockResolvedValue([45, 46]);
  where.mockReset().mockResolvedValue([photo]);
});

describe("worker photos", () => {
  it("requires an authenticated worker reader before reading the scope or photos", async () => {
    const anonymous = workerPhotosRouter.createCaller({ user: null } as never);
    await expect(anonymous.list({ workerIds: [45] })).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
    for (const permissions of [[], ["schedule:read"], ["workers:read:self"]]) {
      await expect(
        caller("supervisor", permissions).list({ workerIds: [45] }),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
    expect(getScopedWorkerIds).not.toHaveBeenCalled();
    expect(getDb).not.toHaveBeenCalled();
  });

  it("rejects empty, oversized and invalid ID lists before storage access", async () => {
    const tooMany = Array.from({ length: 101 }, (_, index) => index + 1);
    for (const workerIds of [[], tooMany, [0], [1.1], [-1]]) {
      await expect(caller().list({ workerIds })).rejects.toMatchObject({
        code: "BAD_REQUEST",
      });
    }
    expect(getDb).not.toHaveBeenCalled();
  });

  it("does not fetch any photos when all requested workers are outside the scope", async () => {
    await expect(caller().list({ workerIds: [99] })).resolves.toEqual({ items: [] });
    expect(select).not.toHaveBeenCalled();
  });

  it("reads only the intersection of requested and scoped workers and strips identity fields", async () => {
    where.mockResolvedValueOnce([
      photo,
      { ...photo, workerId: 46 },
      { ...photo, workerId: 99 },
    ]);
    await expect(caller().list({ workerIds: [45, 99] })).resolves.toEqual(expected);
    expect(where).toHaveBeenCalledTimes(1);
    const { params } = new MySqlDialect().sqlToQuery(where.mock.calls[0][0]);
    expect(params).toContain(45);
    expect(params).not.toContain(46);
    expect(params).not.toContain(99);
  });

  it("limits workers with a self-only permission to their own profile", async () => {
    getScopedWorkerIds.mockResolvedValue([45]);
    const self = caller("worker", ["workers:read:self"]);
    await expect(self.list({ workerIds: [46] })).resolves.toEqual({ items: [] });
    await expect(self.list({ workerIds: [45] })).resolves.toEqual(expected);
  });

  it("allows an unrestricted administrator to request a full 100-worker page", async () => {
    getScopedWorkerIds.mockResolvedValue(undefined);
    const workerIds = Array.from({ length: 100 }, (_, i) => i + 1);
    await expect(caller("admin").list({ workerIds })).resolves.toEqual(expected);
    expect(select).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["employee number changed", { currentEmployeeId: "45" }],
    ["link revoked", { activeLinkId: null, activePin: null }],
    ["PIN reused on a different link", { activeLinkId: "1ba6c8b7-cb8f-43d6-88c5-53809ea5d364" }],
    ["PIN changed on the same link", { activePin: "302" }],
  ] as const)("hides a linked image when the %s", async (_, change) => {
    where.mockResolvedValueOnce([{ ...photo, ...change }]);
    await expect(caller().list({ workerIds: [45] })).resolves.toEqual({ items: [] });
  });

  it("keeps a manually mapped image when the worker obtains a link for the same exact PIN", async () => {
    where.mockResolvedValueOnce([unlinked]).mockResolvedValueOnce([
      { ...unlinked, activeLinkId: linkId, activePin: unlinked.sourcePin },
    ]);
    await expect(caller().list({ workerIds: [45] })).resolves.toEqual(expected);
    await expect(caller().list({ workerIds: [45] })).resolves.toEqual(expected);
  });

  it.each([
    { fingerprintId: "45" },
    { activeLinkId: linkId, activePin: "1099" },
    { currentEmployeeId: "1099" },
  ])("hides a previously unlinked photo on an identity mismatch %o", async (change) => {
    where.mockResolvedValueOnce([{ ...unlinked, ...change }]);
    await expect(caller().list({ workerIds: [45] })).resolves.toEqual({ items: [] });
  });

  it("does not expose the storage failure or device data when the photo read fails", async () => {
    where.mockRejectedValueOnce(new Error("private details: " + photo.sourcePin));
    await expect(caller().list({ workerIds: [45] })).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
      message: expect.not.stringContaining(photo.sourcePin),
    });
  });
});
