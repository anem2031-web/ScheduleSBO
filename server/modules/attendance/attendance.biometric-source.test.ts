import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./attendance.service", () => ({ AttendanceError: class extends Error {} }));
vi.mock("./attendance.repository", () => ({}));
vi.mock("../../shared/worker-scope", () => ({ assertWorkerInScope: vi.fn(), getScopedWorkerIds: vi.fn() }));
vi.mock("./biometric-source-reader", async importOriginal => {
  const actual = await importOriginal<typeof import("./biometric-source-reader")>();
  return { ...actual, readBiometricSourcePage: vi.fn() };
});
import { attendanceRouter } from "./attendance.router";
import { BiometricSourceReaderError, readBiometricSourcePage } from "./biometric-source-reader";

const caller = (role: string | null) => attendanceRouter.createCaller({ user: role ? { id: 1, role } : null } as any);

describe("biometric source page authorization", () => {
  beforeEach(() => {
    vi.mocked(readBiometricSourcePage).mockReset();
    vi.mocked(readBiometricSourcePage).mockResolvedValue({ configured: false, items: [], nextCursor: "0", hasMore: false });
  });

  it("permits the existing admin role only, regardless of other attendance permissions", async () => {
    for (const role of [null, "hr_admin", "supervisor", "worker", "accountant"]) {
      await expect(caller(role).biometricSourcePage({})).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
    expect(readBiometricSourcePage).not.toHaveBeenCalled();
    await caller("admin").biometricSourcePage({ afterId: "25" });
    expect(readBiometricSourcePage).toHaveBeenCalledTimes(1);
    expect(readBiometricSourcePage).toHaveBeenCalledWith({ afterId: "25" }, { resolveLinks: expect.any(Function) });
  });

  it("rejects URL, limit and malformed cursor input before any source access", async () => {
    for (const input of [{ afterId: "-1" }, { afterId: "18446744073709551616" }, { limit: 500 },
      { url: "http://127.0.0.1" }, { afterId: "1&limit=500" }]) {
      await expect(caller("admin").biometricSourcePage(input as any)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    }
    expect(readBiometricSourcePage).not.toHaveBeenCalled();
  });

  it("accepts validated custom calendar dates and rejects incomplete, impossible or reversed date ranges", async () => {
    const input = { afterId: "25", dateRange: { fromDate: "2026-11-30", toDate: "2026-12-02" } };
    await caller("admin").biometricSourcePage(input);
    expect(readBiometricSourcePage).toHaveBeenCalledWith(input, { resolveLinks: expect.any(Function) });
    vi.mocked(readBiometricSourcePage).mockClear();
    for (const dateRange of [
      { fromDate: "2026-11-30" },
      { fromDate: "2026-02-30", toDate: "2026-03-01" },
      { fromDate: "2026-12-01", toDate: "2026-11-30" },
    ]) await expect(caller("admin").biometricSourcePage({ dateRange } as never)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(readBiometricSourcePage).not.toHaveBeenCalled();
  });

  it("returns safe errors without logging or forwarding source secrets", async () => {
    const logger = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      vi.mocked(readBiometricSourcePage).mockRejectedValueOnce(new BiometricSourceReaderError("CONFIG_INVALID"));
      await expect(caller("admin").biometricSourcePage({})).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
      vi.mocked(readBiometricSourcePage).mockRejectedValueOnce(new Error("private source credential"));
      const error = await caller("admin").biometricSourcePage({}).catch(error => error);
      expect(error.code).toBe("BAD_GATEWAY");
      expect(error.message).not.toContain("private source credential");
      expect(logger).not.toHaveBeenCalled();
    } finally { logger.mockRestore(); }
  });
});
