import { z } from "zod";

const SOURCE_ORIGIN = "https://fingerprint-production-c9df.up.railway.app";
const PAGE_SIZE = 100;
const DIRECTORY_PAGE_SIZE = 500;
const MAX_DIRECTORY_PAGES = 20;
const MAX_RESPONSE_BYTES = 1024 * 1024;
const MAX_TOTAL_BYTES = 4 * MAX_RESPONSE_BYTES;
const MAX_UINT64 = BigInt("18446744073709551615");
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const eventTypes = ["check_in", "check_out", "break_out", "break_in", "overtime_in", "overtime_out"] as const;

export interface BiometricSourcePage {
  configured: boolean;
  items: Array<{
    id: string;
    pin: string;
    name: string | null;
    deviceName: string | null;
    eventType: typeof eventTypes[number];
    eventTimeUtc: string;
  }>;
  nextCursor: string;
  hasMore: boolean;
}

export class BiometricSourceReaderError extends Error {
  constructor(readonly code: "CONFIG_INVALID" | "SOURCE_UNAVAILABLE" | "SOURCE_AUTH_FAILED" | "SOURCE_RESPONSE_INVALID" | "SOURCE_LIMIT_EXCEEDED") {
    super(code === "CONFIG_INVALID" ? "إعداد اتصال برنامج البصمة غير مكتمل أو غير صالح."
      : code === "SOURCE_AUTH_FAILED" ? "تعذر التحقق من مفتاح اتصال برنامج البصمة."
        : code === "SOURCE_LIMIT_EXCEEDED" ? "تجاوز دليل البصمة حد القراءة المسموح لهذه الصفحة."
          : code === "SOURCE_RESPONSE_INVALID" ? "استجابة برنامج البصمة غير صالحة."
            : "تعذر قراءة برنامج البصمة. أعد المحاولة لاحقًا.");
    this.name = "BiometricSourceReaderError";
  }
}

export function isBiometricCursor(value: unknown): value is string {
  return typeof value === "string" && /^(0|[1-9][0-9]{0,19})$/.test(value) && BigInt(value) <= MAX_UINT64;
}

function validUtc(value: string): boolean {
  const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}:\d{2})(?:\.(\d{1,6}))?Z$/.exec(value);
  if (!match || Number(match[1].slice(0, 4)) < 1) return false;
  const seconds = `${match[1]}T${match[2]}`;
  const date = new Date(`${seconds}.${(match[3] ?? "").padEnd(3, "0").slice(0, 3)}Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 19) === seconds;
}

const text = (max: number, allowEmpty = false) => z.string().refine(value => {
  const characters = Array.from(value);
  return (allowEmpty || value.length > 0) && characters.length <= max
    && !/[\u0000-\u001f\u007f]/.test(value) && characters.every(character => {
      const point = character.codePointAt(0)!;
      return point < 0xd800 || point > 0xdfff;
    });
});
const cursor = z.string().refine(isBiometricCursor);
const sourceId = cursor.refine(value => value !== "0");
const utc = z.string().refine(validUtc);
const pageShape = {
  schemaVersion: z.literal(1),
  streamId: z.string().regex(UUID),
  nextCursor: cursor,
  hasMore: z.boolean(),
};
const punchesSchema = z.object({ ...pageShape, items: z.array(z.object({
  sourceEventId: z.string().regex(/^[0-9a-f]{64}$/i),
  sourceDeviceId: sourceId,
  sourceDeviceUserId: text(128),
  sourceIdentityId: sourceId.nullable(),
  eventType: z.enum(eventTypes),
  rawState: z.string().regex(/^[0-5]$/),
  eventTimeUtc: utc,
}).strict()).max(PAGE_SIZE) }).strict();
const identitiesSchema = z.object({ ...pageShape, items: z.array(z.object({
  identityId: sourceId,
  deviceId: sourceId,
  deviceUserId: text(128),
  displayName: text(255, true).nullable(),
  deviceName: text(255),
  serialNumber: text(128),
  status: z.enum(["current", "historical"]),
  firstSeenAtUtc: utc.nullable(),
  lastSeenAtUtc: utc.nullable(),
  identityStartedAtUtc: utc.nullable(),
  identityEndedAtUtc: utc.nullable(),
}).strict()).max(DIRECTORY_PAGE_SIZE) }).strict();

function assertPage(page: { streamId: string; nextCursor: string; hasMore: boolean; items: unknown[] }, streamId: string, afterId: string) {
  const next = BigInt(page.nextCursor);
  if (page.streamId.toLowerCase() !== streamId || next < BigInt(afterId)
    || (page.items.length > 0 && next <= BigInt(afterId))
    || (page.items.length === 0 && (page.hasMore || page.nextCursor !== afterId))) {
    throw new BiometricSourceReaderError("SOURCE_RESPONSE_INVALID");
  }
}

function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(new BiometricSourceReaderError("SOURCE_UNAVAILABLE"));
    if (signal.aborted) { void promise.catch(() => undefined); abort(); return; }
    signal.addEventListener("abort", abort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

/** Server-only GET proxy. No database, persistence, attendance processing or source writes. */
export async function readBiometricSourcePage(
  { afterId = "0" }: { afterId?: string } = {},
  { env = process.env, fetchFn = fetch, timeoutMs = 10_000 }: {
    env?: Record<string, string | undefined>;
    fetchFn?: typeof fetch;
    timeoutMs?: number;
  } = {},
): Promise<BiometricSourcePage> {
  if (!isBiometricCursor(afterId)) throw new BiometricSourceReaderError("SOURCE_RESPONSE_INVALID");
  const token = env.BIOMETRIC_SOURCE_API_TOKEN;
  const configuredStream = env.BIOMETRIC_SOURCE_STREAM_ID;
  if (token === undefined && configuredStream === undefined) {
    return { configured: false, items: [], nextCursor: afterId, hasMore: false };
  }
  if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token) || !configuredStream || !UUID.test(configuredStream)
    || !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 10_000) {
    throw new BiometricSourceReaderError("CONFIG_INVALID");
  }
  const streamId = configuredStream.toLowerCase();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let totalBytes = 0;
  const read = async (path: "/api/v1/source-punches" | "/api/v1/device-identities", after: string, limit: number) => {
    const url = new URL(path, SOURCE_ORIGIN);
    url.searchParams.set("after_id", after);
    url.searchParams.set("limit", String(limit));
    const response = await abortable(fetchFn(url, {
      method: "GET",
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      redirect: "error",
      cache: "no-store",
      signal: controller.signal,
    }), controller.signal);
    if (!response.ok) {
      void response.body?.cancel().catch(() => undefined);
      throw new BiometricSourceReaderError(response.status === 401 || response.status === 403 ? "SOURCE_AUTH_FAILED" : "SOURCE_UNAVAILABLE");
    }
    const length = response.headers.get("content-length");
    if (!response.body || !/^application\/json(?:\s*;|$)/i.test(response.headers.get("content-type") ?? "")
      || (length !== null && (!/^[0-9]{1,20}$/.test(length) || BigInt(length) > BigInt(MAX_RESPONSE_BYTES)))) {
      void response.body?.cancel().catch(() => undefined);
      throw new BiometricSourceReaderError("SOURCE_RESPONSE_INVALID");
    }
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    try {
      while (true) {
        const part = await abortable(reader.read(), controller.signal);
        if (part.done) break;
        bytes += part.value.byteLength;
        totalBytes += part.value.byteLength;
        if (bytes > MAX_RESPONSE_BYTES || totalBytes > MAX_TOTAL_BYTES) throw new BiometricSourceReaderError("SOURCE_LIMIT_EXCEEDED");
        chunks.push(part.value);
      }
    } finally {
      void reader.cancel().catch(() => undefined);
      reader.releaseLock();
    }
    try { return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))) as unknown; }
    catch { throw new BiometricSourceReaderError("SOURCE_RESPONSE_INVALID"); }
  };

  try {
    const punchResult = punchesSchema.safeParse(await read("/api/v1/source-punches", afterId, PAGE_SIZE));
    if (!punchResult.success) throw new BiometricSourceReaderError("SOURCE_RESPONSE_INVALID");
    const page = punchResult.data;
    assertPage(page, streamId, afterId);
    const seen = new Set<string>();
    for (const punch of page.items) {
      if (seen.has(punch.sourceEventId) || eventTypes.indexOf(punch.eventType) !== Number(punch.rawState)) {
        throw new BiometricSourceReaderError("SOURCE_RESPONSE_INVALID");
      }
      seen.add(punch.sourceEventId);
    }
    const wanted = new Set(page.items.flatMap(item => item.sourceIdentityId === null ? [] : [item.sourceIdentityId]));
    const identities = new Map<string, z.infer<typeof identitiesSchema>["items"][number]>();
    if (wanted.size > 0) {
      let directoryCursor = "0";
      for (let index = 0; index < MAX_DIRECTORY_PAGES; index++) {
        const result = identitiesSchema.safeParse(await read("/api/v1/device-identities", directoryCursor, DIRECTORY_PAGE_SIZE));
        if (!result.success) throw new BiometricSourceReaderError("SOURCE_RESPONSE_INVALID");
        const directory = result.data;
        assertPage(directory, streamId, directoryCursor);
        let previous = BigInt(directoryCursor);
        for (const identity of directory.items) {
          if (BigInt(identity.identityId) <= previous) throw new BiometricSourceReaderError("SOURCE_RESPONSE_INVALID");
          previous = BigInt(identity.identityId);
          if (wanted.has(identity.identityId)) identities.set(identity.identityId, identity);
        }
        if (directory.items.length && directory.nextCursor !== previous.toString()) throw new BiometricSourceReaderError("SOURCE_RESPONSE_INVALID");
        if (!directory.hasMore || identities.size === wanted.size) break;
        if (index === MAX_DIRECTORY_PAGES - 1) throw new BiometricSourceReaderError("SOURCE_LIMIT_EXCEEDED");
        directoryCursor = directory.nextCursor;
      }
    }
    return {
      configured: true,
      items: page.items.map(punch => {
        const identity = punch.sourceIdentityId === null ? undefined : identities.get(punch.sourceIdentityId);
        const matches = identity?.deviceId === punch.sourceDeviceId && identity.deviceUserId === punch.sourceDeviceUserId;
        return { id: punch.sourceEventId, pin: punch.sourceDeviceUserId,
          name: matches ? identity.displayName : null, deviceName: matches ? identity.deviceName : null,
          eventType: punch.eventType, eventTimeUtc: punch.eventTimeUtc };
      }),
      nextCursor: page.nextCursor,
      hasMore: page.hasMore,
    };
  } catch (error) {
    if (error instanceof BiometricSourceReaderError) throw error;
    throw new BiometricSourceReaderError("SOURCE_UNAVAILABLE");
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}
