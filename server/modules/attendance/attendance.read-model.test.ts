import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ read: vi.fn(), links: vi.fn() }));
vi.mock("./biometric-source-reader", () => ({
  readBiometricSourcePage: mocks.read,
}));
vi.mock("./attendance.repository", () => ({
  listBiometricWorkerLinks: mocks.links,
  listAttendanceForWorkers: vi.fn(),
}));
const stream = "78d31b88-7cc4-4a9d-b8ae-12b621ca7b5f";
const link = {
  identityId: "1",
  pin: "7",
  employeeId: "E7",
  eventFloorUtc: null,
};
const event = (id: string) => ({
  id,
  pin: "7",
  deviceName: "Device",
  employeeId: "E7",
  nameAr: "عامل",
  nameEn: null,
  nameUr: null,
  eventType: "check_in",
  eventTimeUtc: "2026-11-29T05:30:00Z",
});
const page = (cursor: string, more: boolean, items: any[] = []) => ({
  configured: true,
  items,
  nextCursor: cursor,
  hasMore: more,
});
beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-01T12:00:00Z"));
  mocks.read.mockReset();
  mocks.links.mockReset();
  mocks.links.mockResolvedValue([link]);
  vi.stubEnv("BIOMETRIC_SOURCE_STREAM_ID", stream);
  vi.stubEnv("BIOMETRIC_SOURCE_API_TOKEN", "A".repeat(43));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});
const reader = async () =>
  (await import("./attendance.read-model")).readShiftsBiometricEvidence;
describe("bounded scoped biometric evidence adapter", () => {
  it("reports missing configuration even for an empty worker page", async () => {
    vi.stubEnv("BIOMETRIC_SOURCE_STREAM_ID", undefined);
    vi.stubEnv("BIOMETRIC_SOURCE_API_TOKEN", undefined);
    expect(
      await (
        await reader()
      )([], "2026-11-29", "2026-12-05"),
    ).toMatchObject({ state: "not_configured", items: [] });
    expect(mocks.links).not.toHaveBeenCalled();
    expect(mocks.read).not.toHaveBeenCalled();
  });
  it("continues bounded cursors and never declares a partial scan complete", async () => {
    mocks.read
      .mockResolvedValueOnce(page("100", true, [event("a")]))
      .mockResolvedValueOnce(page("200", false, [event("b")]));
    const read = await reader();
    expect(await read([7], "2026-11-29", "2026-12-05")).toMatchObject({
      state: "partial",
      linkedEmployeeIds: ["E7"],
    });
    expect(mocks.links).toHaveBeenCalledWith(stream, [7]);
    const args = mocks.read.mock.calls[0];
    expect(args[0]).toMatchObject({ afterId: "0" });
    expect(args[1]).toMatchObject({
      maxScanPages: 12,
      collectPages: true,
      timeoutMs: 8000,
    });
    expect(await args[1].resolveLinks(stream)).toEqual([link]);
    expect(await args[1].resolveLinks("other")).toEqual([]);
    vi.advanceTimersByTime(11_000);
    const complete = await read([7], "2026-11-29", "2026-12-05");
    expect(complete.state).toBe("ready");
    expect(complete.items.map((item) => item.id)).toEqual(["a", "b"]);
    expect(mocks.read.mock.calls[1][0].afterId).toBe("100");
  });
  it("throttles completed scans without re-reading, then resumes from the saved cursor", async () => {
    mocks.read.mockResolvedValue(page("50", false, [event("a")]));
    const read = await reader();
    await read([7], "2026-11-29", "2026-12-05");
    await read([7], "2026-11-29", "2026-12-05");
    expect(mocks.read).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(11_000);
    await read([7], "2026-11-29", "2026-12-05");
    expect(mocks.read.mock.calls[1][0].afterId).toBe("50");
  });
  it("invalidates old observations when enrollment ownership/floor changes", async () => {
    mocks.read.mockResolvedValue(page("50", false, [event("a")]));
    const read = await reader();
    await read([7], "2026-11-29", "2026-12-05");
    mocks.links.mockResolvedValue([
      { ...link, eventFloorUtc: "2026-11-30T01:00:00.000000Z" },
    ]);
    mocks.read.mockResolvedValue(page("80", false, []));
    expect((await read([7], "2026-11-29", "2026-12-05")).items).toEqual([]);
    expect(mocks.read.mock.calls[1][0].afterId).toBe("0");
  });
  it("does not forward stale cached observations as ready after a source outage", async () => {
    mocks.read.mockResolvedValueOnce(page("50", false, [event("a")]));
    const read = await reader();
    await read([7], "2026-11-29", "2026-12-05");
    vi.advanceTimersByTime(11_000);
    mocks.read.mockRejectedValueOnce(new Error("secret upstream detail"));
    const result = await read([7], "2026-11-29", "2026-12-05");
    expect(result).toMatchObject({ state: "unavailable", items: [] });
    expect(result.message).not.toContain("secret");
  });
  it("rejects a mutated supposedly immutable source event instead of changing evidence silently", async () => {
    mocks.read.mockResolvedValueOnce(page("50", true, [event("a")]));
    const read = await reader();
    await read([7], "2026-11-29", "2026-12-05");
    vi.advanceTimersByTime(11_000);
    mocks.read.mockResolvedValueOnce(
      page("80", false, [
        { ...event("a"), eventTimeUtc: "2026-11-29T07:00:00Z" },
      ]),
    );
    expect(await read([7], "2026-11-29", "2026-12-05")).toMatchObject({
      state: "unavailable",
      items: [],
    });
  });
});
