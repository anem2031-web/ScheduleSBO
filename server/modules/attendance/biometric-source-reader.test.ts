import { describe, expect, it, vi } from "vitest";
import {
  BiometricSourceReaderError,
  readBiometricSourcePage,
  readCurrentBiometricDirectory,
  readCurrentBiometricIdentity,
} from "./biometric-source-reader";

const streamId = "78d31b88-7cc4-4a9d-b8ae-12b621ca7b5f";
const env = { BIOMETRIC_SOURCE_API_TOKEN: "A".repeat(43), BIOMETRIC_SOURCE_STREAM_ID: streamId };
const time = "2026-11-30T11:21:13.123456Z";
const punch = (identityId: string | null = "1", overrides: Record<string, unknown> = {}) => ({
  sourceEventId: "a".repeat(64), sourceDeviceId: "7", sourceDeviceUserId: "1", sourceIdentityId: identityId,
  eventType: "check_in", rawState: "0", eventTimeUtc: time, ...overrides,
});
const identity = (id = "1", overrides: Record<string, unknown> = {}) => ({
  identityId: id, deviceId: "7", deviceUserId: "1", displayName: "Old Name", deviceName: "SpeedFace",
  serialNumber: "AJE1261900133", status: "historical", firstSeenAtUtc: null, lastSeenAtUtc: time,
  identityStartedAtUtc: null, identityEndedAtUtc: time, ...overrides,
});
const page = (items: unknown[], nextCursor = "1", hasMore = false, overrides: Record<string, unknown> = {}) => ({
  schemaVersion: 1, streamId, items, nextCursor, hasMore, ...overrides,
});
const json = (body: unknown, init: ResponseInit = {}) => new Response(JSON.stringify(body), {
  ...init, headers: { "content-type": "application/json; charset=utf-8", ...init.headers },
});
const fetchPages = (...pages: unknown[]) => {
  const fetchFn = vi.fn<typeof fetch>();
  for (const item of pages) fetchFn.mockResolvedValueOnce(json(item));
  return fetchFn;
};

describe("read-only biometric source page", () => {
  it("reports unconfigured only when both server settings are absent", async () => {
    const fetchFn = vi.fn<typeof fetch>();
    await expect(readBiometricSourcePage({}, { env: {}, fetchFn })).resolves.toEqual({
      configured: false, items: [], nextCursor: "0", hasMore: false,
    });
    expect(fetchFn).not.toHaveBeenCalled();
    for (const settings of [{ BIOMETRIC_SOURCE_API_TOKEN: env.BIOMETRIC_SOURCE_API_TOKEN },
      { BIOMETRIC_SOURCE_STREAM_ID: streamId }, { ...env, BIOMETRIC_SOURCE_API_TOKEN: "" },
      { ...env, BIOMETRIC_SOURCE_STREAM_ID: "https://other.example" }]) {
      await expect(readBiometricSourcePage({}, { env: settings, fetchFn })).rejects.toMatchObject({ code: "CONFIG_INVALID" });
    }
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("uses fixed HTTPS GET endpoints and exact historical identity, preserving original UTC microseconds", async () => {
    const fetchFn = fetchPages(page([punch()], "112", true), page([identity()]));
    const result = await readBiometricSourcePage({ afterId: "100" }, { env, fetchFn });
    expect(result).toEqual({ configured: true, items: [{ id: "a".repeat(64), pin: "1", name: "Old Name",
      deviceName: "SpeedFace", eventType: "check_in", eventTimeUtc: time }], nextCursor: "112", hasMore: true });
    const [punchUrl, options] = fetchFn.mock.calls[0];
    expect(String(punchUrl)).toBe("https://fingerprint-production-c9df.up.railway.app/api/v1/source-punches?after_id=100&limit=100");
    expect(options).toMatchObject({ method: "GET", redirect: "error", cache: "no-store",
      headers: { Authorization: `Bearer ${env.BIOMETRIC_SOURCE_API_TOKEN}`, Accept: "application/json" } });
    expect(String(fetchFn.mock.calls[1][0])).toBe("https://fingerprint-production-c9df.up.railway.app/api/v1/device-identities?after_id=0&limit=500");
    expect(JSON.stringify(result)).not.toContain(env.BIOMETRIC_SOURCE_API_TOKEN);
    expect(Object.keys(result.items[0]).sort()).toEqual(["deviceName", "eventTimeUtc", "eventType", "id", "name", "pin"]);
  });

  it.each([
    [null, [identity()]],
    ["2", [identity("1")]],
    ["1", [identity("1", { deviceId: "8" })]],
    ["1", [identity("1", { deviceUserId: "2" })]],
  ])("never resolves a name by PIN or another enrollment (%s)", async (sourceIdentityId, directory) => {
    const fetchFn = fetchPages(page([punch(sourceIdentityId)]), page(directory));
    const result = await readBiometricSourcePage({}, { env, fetchFn });
    expect(result.items[0]).toMatchObject({ name: null, deviceName: null, pin: "1" });
    if (sourceIdentityId === null) expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it("follows directory cursors, including historical records after the first page", async () => {
    const fetchFn = fetchPages(page([punch("2")], "9"), page([identity("1")], "1", true),
      page([identity("2", { displayName: "Exact Enrollment" })], "2"));
    const result = await readBiometricSourcePage({}, { env, fetchFn });
    expect(result.items[0].name).toBe("Exact Enrollment");
    expect(String(fetchFn.mock.calls[2][0])).toContain("after_id=1&limit=500");
  });

  it.each([
    { streamId: "00000000-0000-0000-0000-000000000001" }, { schemaVersion: 2 },
    { nextCursor: "0" }, { hasMore: "true" }, { extra: "untrusted" },
  ])("rejects a mismatched or non-advancing punch contract: %j", async overrides => {
    await expect(readBiometricSourcePage({}, { env, fetchFn: fetchPages(page([punch()], "1", false, overrides)) }))
      .rejects.toMatchObject({ code: "SOURCE_RESPONSE_INVALID" });
  });

  it.each([
    { streamId: "00000000-0000-0000-0000-000000000001" }, { schemaVersion: 2 },
    { nextCursor: "2" }, { items: [identity(), identity()] },
  ])("validates the directory independently: %j", async overrides => {
    await expect(readBiometricSourcePage({}, { env, fetchFn: fetchPages(page([punch()]), page([identity()], "1", false, overrides)) }))
      .rejects.toMatchObject({ code: "SOURCE_RESPONSE_INVALID" });
  });

  it.each([{ eventType: "break_in", rawState: "0" }, { eventTimeUtc: "2026-02-30T11:00:00Z" },
    { eventTimeUtc: "2026-11-30T14:21:13+03:00" }, { sourceEventId: "not-a-source-id" }])(
    "rejects invalid source event data: %j", async overrides => {
      await expect(readBiometricSourcePage({}, { env, fetchFn: fetchPages(page([punch("1", overrides)])) }))
        .rejects.toMatchObject({ code: "SOURCE_RESPONSE_INVALID" });
    });

  it("accepts the six source states without interpreting or promoting them", async () => {
    const types = ["check_in", "check_out", "break_out", "break_in", "overtime_in", "overtime_out"];
    const events = types.map((eventType, index) => punch(null, { sourceEventId: String(index).repeat(64), eventType, rawState: String(index) }));
    const result = await readBiometricSourcePage({}, { env, fetchFn: fetchPages(page(events, "6")) });
    expect(result.items.map(item => item.eventType)).toEqual(types);
  });

  it("returns an empty final page without requesting a directory", async () => {
    const fetchFn = fetchPages(page([], "123"));
    await expect(readBiometricSourcePage({ afterId: "123" }, { env, fetchFn })).resolves.toEqual({
      configured: true, items: [], nextCursor: "123", hasMore: false,
    });
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it("rejects oversized pages and invalid input cursors before source access", async () => {
    const fetchFn = vi.fn<typeof fetch>();
    for (const afterId of ["-1", "01", "18446744073709551616", "1&limit=500", ""]) {
      await expect(readBiometricSourcePage({ afterId }, { env, fetchFn })).rejects.toBeInstanceOf(BiometricSourceReaderError);
    }
    expect(fetchFn).not.toHaveBeenCalled();
    await expect(readBiometricSourcePage({}, { env, fetchFn: fetchPages(page(Array.from({ length: 101 }, () => punch()))) }))
      .rejects.toMatchObject({ code: "SOURCE_RESPONSE_INVALID" });
  });

  it("bounds a streamed body even when no content length is declared", async () => {
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValue(new Response("x".repeat(1024 * 1024 + 1), {
      headers: { "content-type": "application/json" },
    }));
    await expect(readBiometricSourcePage({}, { env, fetchFn })).rejects.toMatchObject({ code: "SOURCE_LIMIT_EXCEEDED" });
  });

  it("limits the directory walk rather than returning incomplete metadata as successful", async () => {
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValueOnce(json(page([punch("99999")])));
    for (let index = 1; index <= 20; index++) fetchFn.mockResolvedValueOnce(json(page([identity(String(index))], String(index), true)));
    await expect(readBiometricSourcePage({}, { env, fetchFn })).rejects.toMatchObject({ code: "SOURCE_LIMIT_EXCEEDED" });
    expect(fetchFn).toHaveBeenCalledTimes(21);
  });

  it("aborts stalled source requests and response bodies within the overall deadline", async () => {
    const stalledFetch = vi.fn<typeof fetch>(() => new Promise(() => undefined));
    await expect(readBiometricSourcePage({}, { env, fetchFn: stalledFetch, timeoutMs: 15 }))
      .rejects.toMatchObject({ code: "SOURCE_UNAVAILABLE" });
    expect(stalledFetch.mock.calls[0][1]?.signal?.aborted).toBe(true);
    const body = new ReadableStream<Uint8Array>({ start() {} });
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValue(new Response(body, { headers: { "content-type": "application/json" } }));
    await expect(readBiometricSourcePage({}, { env, fetchFn, timeoutMs: 15 }))
      .rejects.toMatchObject({ code: "SOURCE_UNAVAILABLE" });
  });

  it("does not include upstream bodies, network errors or credentials in public failures", async () => {
    for (const status of [401, 403, 503, 302]) {
      const fetchFn = vi.fn<typeof fetch>().mockResolvedValue(new Response(`private ${env.BIOMETRIC_SOURCE_API_TOKEN}`, { status }));
      const error = await readBiometricSourcePage({}, { env, fetchFn }).catch(value => value as BiometricSourceReaderError);
      expect(error).toBeInstanceOf(BiometricSourceReaderError);
      expect(String(error)).not.toContain(env.BIOMETRIC_SOURCE_API_TOKEN);
      expect(String(error)).not.toContain("private");
    }
    const fetchFn = vi.fn<typeof fetch>().mockRejectedValue(new Error(`network ${env.BIOMETRIC_SOURCE_API_TOKEN}`));
    await expect(readBiometricSourcePage({}, { env, fetchFn })).rejects.toMatchObject({ code: "SOURCE_UNAVAILABLE" });
  });
});

describe("current biometric identities for worker linking", () => {
  it("reads each directory page and omits a historical enrollment with the same PIN", async () => {
    const fetchFn = fetchPages(
      page([identity()], "1", true),
      page([identity("5", { status: "current", displayName: "New Name", identityEndedAtUtc: null })], "5"),
    );
    await expect(readCurrentBiometricDirectory({ env, fetchFn })).resolves.toEqual({
      configured: true,
      items: [{ streamId, identityId: "5", name: "New Name", pin: "1", deviceName: "SpeedFace" }],
    });
    expect(fetchFn.mock.calls.map(([url]) => new URL(String(url)).search)).toEqual([
      "?after_id=0&limit=500",
      "?after_id=1&limit=500",
    ]);
  });

  it("revalidates the exact current identity using a lossless cursor", async () => {
    const identityId = "18446744073709551615";
    const fetchFn = fetchPages(page([identity(identityId, { status: "current", identityEndedAtUtc: null })], identityId));
    await expect(readCurrentBiometricIdentity({ streamId: streamId.toUpperCase(), identityId }, { env, fetchFn }))
      .resolves.toMatchObject({ streamId, identityId, pin: "1" });
    expect(String(fetchFn.mock.calls[0][0])).toContain("?after_id=18446744073709551614&limit=1");
  });

  it.each([
    page([identity("1")], "1"),
    page([identity("2", { status: "current", identityEndedAtUtc: null })], "2"),
    page([], "0"),
  ])("rejects a historical, different or missing identity", async directoryPage => {
    const fetchFn = fetchPages(directoryPage);
    await expect(readCurrentBiometricIdentity({ streamId, identityId: "1" }, { env, fetchFn })).resolves.toBeNull();
  });

  it("does not read the upstream directory for an unconfigured or different stream", async () => {
    const fetchFn = vi.fn<typeof fetch>();
    await expect(readCurrentBiometricDirectory({ env: {}, fetchFn })).resolves.toEqual({ configured: false, items: [] });
    await expect(readCurrentBiometricIdentity({ streamId, identityId: "1" }, { env: {}, fetchFn })).resolves.toBeNull();
    await expect(readCurrentBiometricIdentity(
      { streamId: "00000000-0000-0000-0000-000000000001", identityId: "1" }, { env, fetchFn },
    )).resolves.toBeNull();
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("rejects a directory that returns more than the requested identity", async () => {
    const fetchFn = fetchPages(page([identity("1"), identity("2")], "2"));
    await expect(readCurrentBiometricIdentity({ streamId, identityId: "1" }, { env, fetchFn }))
      .rejects.toMatchObject({ code: "SOURCE_RESPONSE_INVALID" });
  });
});
