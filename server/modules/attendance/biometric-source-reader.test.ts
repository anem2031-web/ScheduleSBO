import { describe, expect, it, vi } from "vitest";
import {
  BiometricSourceReaderError,
  readBiometricSourcePage as readPage,
  readCurrentBiometricDirectory,
  readCurrentBiometricIdentity,
} from "./biometric-source-reader";

const streamId = "78d31b88-7cc4-4a9d-b8ae-12b621ca7b5f";
const env = { BIOMETRIC_SOURCE_API_TOKEN: "A".repeat(43), BIOMETRIC_SOURCE_STREAM_ID: streamId };
const time = "2026-11-30T11:21:13.123456Z";
const link = { identityId: "1", pin: "1", employeeId: "W10", nameAr: "عامل", nameEn: "Worker",
  nameUr: null, deviceName: "SpeedFace", eventFloorUtc: null };
const readBiometricSourcePage = (
  input: Parameters<typeof readPage>[0],
  options: Omit<Parameters<typeof readPage>[1], "resolveLinks">,
) => readPage(input, { ...options, resolveLinks: async () => [link] });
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

describe("opt-in bounded operational collection",()=>{
  it("returns cursor progress after a bounded page with no matching worker events",async()=>{
    const fetchFn=fetchPages(page([punch("9")],"100",true));
    const result=await readBiometricSourcePage({}, {env,fetchFn,maxScanPages:1,collectPages:true});
    expect(result).toMatchObject({items:[],nextCursor:"100",hasMore:true});expect(fetchFn).toHaveBeenCalledTimes(1);
  });
  it("collects matching movements across pages only when explicitly requested",async()=>{
    const fetchFn=fetchPages(page([punch()],"1",true),page([punch("1",{sourceEventId:"b".repeat(64),eventType:"check_out",rawState:"1"})],"2",false));
    const result=await readBiometricSourcePage({}, {env,fetchFn,maxScanPages:2,collectPages:true});
    expect(result.items).toHaveLength(2);expect(result.nextCursor).toBe("2");expect(result.hasMore).toBe(false);
  });
  it("rejects unbounded or invalid scan options before source access",async()=>{
    const fetchFn=vi.fn<typeof fetch>();for(const maxScanPages of [0,41,1.5])await expect(readBiometricSourcePage({}, {env,fetchFn,maxScanPages})).rejects.toMatchObject({code:"SOURCE_RESPONSE_INVALID"});
    expect(fetchFn).not.toHaveBeenCalled();
  });
});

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

  it("uses the fixed HTTPS endpoint and the linked worker's name, preserving original UTC microseconds", async () => {
    const fetchFn = fetchPages(page([punch()], "112", true));
    const result = await readBiometricSourcePage({ afterId: "100" }, { env, fetchFn });
    expect(result).toEqual({ configured: true, items: [{ id: "a".repeat(64), pin: "1", employeeId: "W10",
      nameAr: "عامل", nameEn: "Worker", nameUr: null, deviceName: "SpeedFace", eventType: "check_in", eventTimeUtc: time }],
      nextCursor: "112", pageStartCursor: "100", hasMore: true });
    const [punchUrl, options] = fetchFn.mock.calls[0];
    expect(String(punchUrl)).toBe("https://fingerprint-production-c9df.up.railway.app/api/v1/source-punches?after_id=100&limit=100");
    expect(options).toMatchObject({ method: "GET", redirect: "error", cache: "no-store",
      headers: { Authorization: `Bearer ${env.BIOMETRIC_SOURCE_API_TOKEN}`, Accept: "application/json" } });
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(result)).not.toContain(env.BIOMETRIC_SOURCE_API_TOKEN);
  });

  it.each([
    [null, "1"],
    ["2", "1"],
    ["1", "2"],
  ])("hides unlinked movements and reused PINs (%s, %s)", async (sourceIdentityId, sourceDeviceUserId) => {
    const fetchFn = fetchPages(page([punch(sourceIdentityId, { sourceDeviceUserId })]));
    const result = await readBiometricSourcePage({}, { env, fetchFn });
    expect(result.items).toEqual([]);
  });

  it("advances past empty filtered batches without leaving matching movements out of the page", async () => {
    const fetchFn = fetchPages(page([punch("2")], "9", true), page([punch()], "10"));
    const result = await readBiometricSourcePage({}, { env, fetchFn });
    expect(result.items[0].employeeId).toBe("W10");
    expect(result.nextCursor).toBe("10");
    expect(result.pageStartCursor).toBe("9");
    expect(String(fetchFn.mock.calls[1][0])).toContain("after_id=9");
  });

  it.each([
    { streamId: "00000000-0000-0000-0000-000000000001" }, { schemaVersion: 2 },
    { nextCursor: "0" }, { hasMore: "true" }, { extra: "untrusted" },
  ])("rejects a mismatched or non-advancing punch contract: %j", async overrides => {
    await expect(readBiometricSourcePage({}, { env, fetchFn: fetchPages(page([punch()], "1", false, overrides)) }))
      .rejects.toMatchObject({ code: "SOURCE_RESPONSE_INVALID" });
  });

  it("does not show a previous worker's movements after an identity is reassigned", async () => {
    const floor = "2026-11-30T11:21:13.123457Z";
    const fetchFn = fetchPages(page([punch(), punch("1", { sourceEventId: "b".repeat(64), eventTimeUtc: floor })], "2"));
    const result = await readPage({}, { env, fetchFn, resolveLinks: async () => [{ ...link, eventFloorUtc: floor }] });
    expect(result.items.map(item => item.eventTimeUtc)).toEqual([floor]);
  });

  it.each([{ eventType: "break_in", rawState: "0" }, { eventTimeUtc: "2026-02-30T11:00:00Z" },
    { eventTimeUtc: "2026-11-30T14:21:13+03:00" }, { sourceEventId: "not-a-source-id" }])(
    "rejects invalid source event data: %j", async overrides => {
      await expect(readBiometricSourcePage({}, { env, fetchFn: fetchPages(page([punch("1", overrides)])) }))
        .rejects.toMatchObject({ code: "SOURCE_RESPONSE_INVALID" });
    });

  it("accepts the six source states without interpreting or promoting them", async () => {
    const types = ["check_in", "check_out", "break_out", "break_in", "overtime_in", "overtime_out"];
    const events = types.map((eventType, index) => punch("1", { sourceEventId: String(index).repeat(64), eventType, rawState: String(index) }));
    const result = await readBiometricSourcePage({}, { env, fetchFn: fetchPages(page(events, "6")) });
    expect(result.items.map(item => item.eventType)).toEqual(types);
  });

  it("filters the complete Riyadh operational day including after-midnight movements and exact microseconds", async () => {
    const eventTimes = [
      "2026-11-30T01:29:59.999999Z",
      "2026-11-30T01:30:00Z",
      "2026-11-30T21:00:00Z",
      "2026-12-01T01:29:59.999999Z",
      "2026-12-01T01:30:00Z",
    ];
    const fetchFn = fetchPages(page(eventTimes.map((eventTimeUtc, index) =>
      punch("1", { sourceEventId: String(index).repeat(64), eventTimeUtc })), "5"));
    const result = await readBiometricSourcePage({
      dateRange: { fromDate: "2026-11-30", toDate: "2026-11-30" },
    }, { env, fetchFn });
    expect(result.items.map(item => item.eventTimeUtc)).toEqual(eventTimes.slice(1, 4));
    expect(result.pageStartCursor).toBe("0");
  });

  it("includes all six movement types through the final selected operational date", async () => {
    const types = ["check_in", "check_out", "break_out", "break_in", "overtime_in", "overtime_out"];
    const events = types.map((eventType, index) => punch("1", {
      sourceEventId: String(index).repeat(64), eventType, rawState: String(index),
      eventTimeUtc: index === 0 ? "2026-11-30T01:30:00.000001Z" : "2026-12-03T01:29:59.999999Z",
    }));
    const result = await readBiometricSourcePage({
      dateRange: { fromDate: "2026-11-30", toDate: "2026-12-02" },
    }, { env, fetchFn: fetchPages(page(events, "6")) });
    expect(result.items.map(item => item.eventType)).toEqual(types);
  });

  it("keeps scanning when an earlier event arrives after a movement outside the selected dates", async () => {
    const fetchFn = fetchPages(
      page([punch("1", { eventTimeUtc: "2026-12-05T14:00:00Z" })], "8", true),
      page([punch("1", { eventTimeUtc: "2026-11-30T21:00:00Z" })], "9"),
    );
    const result = await readBiometricSourcePage({
      dateRange: { fromDate: "2026-11-30", toDate: "2026-11-30" },
    }, { env, fetchFn });
    expect(result.items.map(item => item.eventTimeUtc)).toEqual(["2026-11-30T21:00:00Z"]);
    expect(result.nextCursor).toBe("9");
    expect(result.pageStartCursor).toBe("8");
  });

  it("retains the re-assignment cutoff alongside the selected operational dates", async () => {
    const fetchFn = fetchPages(page([
      punch("1", { eventTimeUtc: "2026-11-30T10:00:00Z" }),
      punch("1", { eventTimeUtc: "2026-11-30T13:00:00Z", sourceEventId: "b".repeat(64) }),
    ], "2"));
    const result = await readPage({
      dateRange: { fromDate: "2026-11-30", toDate: "2026-11-30" },
    }, { env, fetchFn, resolveLinks: async () => [{ ...link, eventFloorUtc: "2026-11-30T12:00:00.000000Z" }] });
    expect(result.items.map(item => item.eventTimeUtc)).toEqual(["2026-11-30T13:00:00Z"]);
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

  it.each([
    { fromDate: "2026-11-30" },
    { fromDate: "2026-02-30", toDate: "2026-03-01" },
    { fromDate: "2025-02-29", toDate: "2025-03-01" },
    { fromDate: "2026-12-01", toDate: "2026-11-30" },
    { fromDate: "", toDate: "" },
  ])("rejects invalid date ranges before accessing the source (%j)", async dateRange => {
    const fetchFn = vi.fn<typeof fetch>();
    await expect(readBiometricSourcePage({ dateRange } as never, { env, fetchFn }))
      .rejects.toMatchObject({ code: "SOURCE_RESPONSE_INVALID" });
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("bounds a streamed body even when no content length is declared", async () => {
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValue(new Response("x".repeat(1024 * 1024 + 1), {
      headers: { "content-type": "application/json" },
    }));
    await expect(readBiometricSourcePage({}, { env, fetchFn })).rejects.toMatchObject({ code: "SOURCE_LIMIT_EXCEEDED" });
  });

  it("returns a resumable cursor when all scanned movements are unlinked", async () => {
    const fetchFn = fetchPages(...Array.from({ length: 40 }, (_, index) => page([punch(null)], String(index + 1), true)));
    await expect(readBiometricSourcePage({}, { env, fetchFn })).resolves.toEqual({
      configured: true, items: [], nextCursor: "40", hasMore: true,
    });
    expect(fetchFn).toHaveBeenCalledTimes(40);
  });

  it("does not request source movements when no workers are linked", async () => {
    const fetchFn = vi.fn<typeof fetch>();
    const resolveLinks = vi.fn().mockResolvedValue([]);
    await expect(readPage({}, { env, fetchFn, resolveLinks })).resolves.toEqual({
      configured: true, items: [], nextCursor: "0", hasMore: false,
    });
    expect(resolveLinks).toHaveBeenCalledWith(streamId);
    expect(fetchFn).not.toHaveBeenCalled();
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
