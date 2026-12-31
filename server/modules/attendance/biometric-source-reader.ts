import { z } from "zod";
import { operationalDayBounds } from "../../../shared/operational-day";
import { isCalendarDate } from "../../../shared/weekly-schedule";

const SOURCE_ORIGIN = "https://fingerprint-production-c9df.up.railway.app";
const PAGE_SIZE = 100;
const MAX_PUNCH_PAGES = 40;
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
    employeeId: string;
    nameAr: string;
    nameEn: string | null;
    nameUr: string | null;
    deviceName: string;
    eventType: typeof eventTypes[number];
    eventTimeUtc: string;
  }>;
  nextCursor: string;
  pageStartCursor?: string;
  hasMore: boolean;
}

interface BiometricWorkerLink {
  identityId: string;
  pin: string;
  employeeId: string;
  nameAr: string;
  nameEn: string | null;
  nameUr: string | null;
  deviceName: string;
  eventFloorUtc: string | null;
}

export interface CurrentBiometricIdentity {
  streamId: string;
  identityId: string;
  pin: string;
  name: string | null;
  deviceName: string;
}

interface BiometricSourceOptions {
  env?: Record<string, string | undefined>;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
}

interface BiometricSourceSession {
  streamId: string;
  read(
    path: "/api/v1/source-punches" | "/api/v1/device-identities",
    afterId: string,
    limit: number,
  ): Promise<unknown>;
}

export class BiometricSourceReaderError extends Error {
  constructor(readonly code: "CONFIG_INVALID" | "SOURCE_UNAVAILABLE" | "SOURCE_AUTH_FAILED" | "SOURCE_RESPONSE_INVALID" | "SOURCE_LIMIT_EXCEEDED" | "LINKS_UNAVAILABLE") {
    super(code === "CONFIG_INVALID" ? "إعداد اتصال برنامج البصمة غير مكتمل أو غير صالح."
      : code === "LINKS_UNAVAILABLE" ? "تعذر قراءة روابط العمال بالبصمة."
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

const calendarDate = z.string().refine(isCalendarDate, "أدخل تاريخًا صحيحًا");
export const biometricSourcePageInput = z.object({
  afterId: z.string().refine(isBiometricCursor).optional(),
  dateRange: z.object({
    fromDate: calendarDate,
    toDate: calendarDate,
  }).strict().refine(range => range.fromDate <= range.toDate, "تاريخ النهاية يسبق البداية").optional(),
}).strict();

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
type DirectoryPage = z.infer<typeof identitiesSchema>;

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

/** Server-only GET proxy. All reads in a session share a deadline and byte limit. */
async function withBiometricSource<T>(
  { env = process.env, fetchFn = fetch, timeoutMs = 10_000 }: BiometricSourceOptions,
  action: (session: BiometricSourceSession) => Promise<T>,
): Promise<T | undefined> {
  const token = env.BIOMETRIC_SOURCE_API_TOKEN;
  const configuredStream = env.BIOMETRIC_SOURCE_STREAM_ID;
  if (token === undefined && configuredStream === undefined) return undefined;
  if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token) || !configuredStream || !UUID.test(configuredStream)
    || !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 10_000) {
    throw new BiometricSourceReaderError("CONFIG_INVALID");
  }
  const streamId = configuredStream.toLowerCase();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let totalBytes = 0;
  const read: BiometricSourceSession["read"] = async (path, after, limit) => {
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
    return await action({ streamId, read });
  } catch (error) {
    if (error instanceof BiometricSourceReaderError) throw error;
    throw new BiometricSourceReaderError("SOURCE_UNAVAILABLE");
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

async function readDirectoryPage(
  { streamId, read }: BiometricSourceSession,
  afterId: string,
  limit: number,
): Promise<DirectoryPage> {
  const result = identitiesSchema.safeParse(await read("/api/v1/device-identities", afterId, limit));
  if (!result.success || result.data.items.length > limit) {
    throw new BiometricSourceReaderError("SOURCE_RESPONSE_INVALID");
  }
  const page = result.data;
  assertPage(page, streamId, afterId);
  let previous = BigInt(afterId);
  for (const identity of page.items) {
    const identityId = BigInt(identity.identityId);
    if (identityId <= previous) throw new BiometricSourceReaderError("SOURCE_RESPONSE_INVALID");
    previous = identityId;
  }
  if (page.nextCursor !== previous.toString()) throw new BiometricSourceReaderError("SOURCE_RESPONSE_INVALID");
  return page;
}

async function visitDirectory(
  session: BiometricSourceSession,
  visit: (items: DirectoryPage["items"]) => boolean | void,
): Promise<void> {
  let afterId = "0";
  for (let index = 0; index < MAX_DIRECTORY_PAGES; index++) {
    const page = await readDirectoryPage(session, afterId, DIRECTORY_PAGE_SIZE);
    if (visit(page.items) || !page.hasMore) return;
    afterId = page.nextCursor;
  }
  throw new BiometricSourceReaderError("SOURCE_LIMIT_EXCEEDED");
}

function directoryIdentity(streamId: string, identity: DirectoryPage["items"][number]): CurrentBiometricIdentity {
  return {
    streamId,
    identityId: identity.identityId,
    pin: identity.deviceUserId,
    name: identity.displayName,
    deviceName: identity.deviceName,
  };
}

export async function readCurrentBiometricDirectory(
  options: BiometricSourceOptions = {},
): Promise<{ configured: boolean; items: CurrentBiometricIdentity[] }> {
  const result = await withBiometricSource(options, async session => {
    const items: CurrentBiometricIdentity[] = [];
    await visitDirectory(session, page => {
      for (const identity of page) {
        if (identity.status === "current") items.push(directoryIdentity(session.streamId, identity));
      }
    });
    return { configured: true, items };
  });
  return result ?? { configured: false, items: [] };
}

export async function readCurrentBiometricIdentity(
  { streamId, identityId }: Pick<CurrentBiometricIdentity, "streamId" | "identityId">,
  options: BiometricSourceOptions = {},
): Promise<CurrentBiometricIdentity | null> {
  if (!UUID.test(streamId) || !isBiometricCursor(identityId) || identityId === "0") {
    throw new BiometricSourceReaderError("SOURCE_RESPONSE_INVALID");
  }
  const result = await withBiometricSource(options, async session => {
    if (session.streamId !== streamId.toLowerCase()) return null;
    // IDs can have gaps, so the row after this cursor must still match exactly.
    const afterId = (BigInt(identityId) - BigInt(1)).toString();
    const { items: [identity] } = await readDirectoryPage(session, afterId, 1);
    if (!identity || identity.identityId !== identityId || identity.status !== "current") return null;
    return directoryIdentity(session.streamId, identity);
  });
  return result ?? null;
}

export async function readBiometricSourcePage(
  input: z.infer<typeof biometricSourcePageInput>,
  options: BiometricSourceOptions & { resolveLinks: (streamId: string) => Promise<BiometricWorkerLink[]>; maxScanPages?: number; collectPages?: boolean;
    onMatch?: (eventId: string, identityId: string) => void;
    onPage?: (count: number, afterId: string, latestUtcMs: number) => void },
): Promise<BiometricSourcePage> {
  const parsed = biometricSourcePageInput.safeParse(input);
  if (!parsed.success) throw new BiometricSourceReaderError("SOURCE_RESPONSE_INVALID");
  const { afterId = "0", dateRange } = parsed.data;
  const scanPages = options.maxScanPages ?? MAX_PUNCH_PAGES;
  if (!Number.isInteger(scanPages) || scanPages < 1 || scanPages > MAX_PUNCH_PAGES) throw new BiometricSourceReaderError("SOURCE_RESPONSE_INVALID");
  const bounds = dateRange && {
    start: operationalDayBounds(dateRange.fromDate).start.toISOString().replace(".000Z", ".000000Z"),
    endExclusive: operationalDayBounds(dateRange.toDate).endExclusive.toISOString().replace(".000Z", ".000000Z"),
  };
  const result = await withBiometricSource(options, async ({ read, streamId }): Promise<BiometricSourcePage> => {
    const stopScanningAt = Date.now() + 7_000;
    const links = new Map((await options.resolveLinks(streamId)).map(link => [link.identityId, link]));
    let nextCursor = afterId;
    let pageStartCursor: string | undefined;
    let hasMore = links.size > 0;
    const items: BiometricSourcePage["items"] = [];
    for (let scan = 0; hasMore && scan < scanPages; scan++) {
      const punchResult = punchesSchema.safeParse(await read("/api/v1/source-punches", nextCursor, PAGE_SIZE));
      if (!punchResult.success) throw new BiometricSourceReaderError("SOURCE_RESPONSE_INVALID");
      const page = punchResult.data;
      assertPage(page, streamId, nextCursor);
      if (options.onPage) {
        const latest = page.items.reduce((max, item) => Math.max(max, Date.parse(item.eventTimeUtc)), -Infinity);
        options.onPage(page.items.length, nextCursor, latest);
      }
      const seen = new Set<string>();
      for (const punch of page.items) {
        if (seen.has(punch.sourceEventId) || eventTypes.indexOf(punch.eventType) !== Number(punch.rawState)) {
          throw new BiometricSourceReaderError("SOURCE_RESPONSE_INVALID");
        }
        seen.add(punch.sourceEventId);
        const link = punch.sourceIdentityId === null ? undefined : links.get(punch.sourceIdentityId);
        if (!link || link.pin !== punch.sourceDeviceUserId) continue;
        // Older punches on a reassigned enrollment must not appear under its new worker.
        const eventUtc = punch.eventTimeUtc.replace(/(?:\.(\d+))?Z$/, (_, fraction = "") => `.${fraction.padEnd(6, "0")}Z`);
        if (link.eventFloorUtc && eventUtc < link.eventFloorUtc) continue;
        if (bounds && (eventUtc < bounds.start || eventUtc >= bounds.endExclusive)) continue;
        options.onMatch?.(punch.sourceEventId, link.identityId);
        pageStartCursor ??= nextCursor;
        items.push({
          id: punch.sourceEventId, pin: link.pin, deviceName: link.deviceName,
          employeeId: link.employeeId, nameAr: link.nameAr, nameEn: link.nameEn, nameUr: link.nameUr,
          eventType: punch.eventType, eventTimeUtc: punch.eventTimeUtc,
        });
      }
      nextCursor = page.nextCursor;
      hasMore = page.hasMore;
      if ((!options.collectPages && items.length) || Date.now() >= stopScanningAt) break;
    }
    return { configured: true, items, nextCursor, hasMore,
      ...(pageStartCursor === undefined ? {} : { pageStartCursor }) };
  });
  return result ?? { configured: false, items: [], nextCursor: afterId, hasMore: false };
}
