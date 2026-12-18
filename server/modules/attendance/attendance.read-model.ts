import { createHash } from "node:crypto";
import {
  readBiometricSourcePage,
  type BiometricSourcePage,
} from "./biometric-source-reader";
import {
  listAttendanceForWorkers,
  listBiometricWorkerLinks,
} from "./attendance.repository";

export { listAttendanceForWorkers };
export type ShiftsBiometricEvidence = {
  checkedAtUtc?: string;
  state: "ready" | "not_configured" | "unavailable" | "partial";
  items: BiometricSourcePage["items"];
  linkedEmployeeIds: string[];
  message?: string;
};
type Cache = {
  cursor: string;
  complete: boolean;
  items: Map<string, BiometricSourcePage["items"][number]>;
  accessed: number;
  checked: number;
  pending?: Promise<ShiftsBiometricEvidence>;
};
const scans = new Map<string, Cache>();
const MAX_CACHED_EVENTS = 12_000;

/** Public read adapter. It retains progressive cursors, not credentials or unrelated identities. */
export async function readShiftsBiometricEvidence(
  workerIds: number[],
  fromDate: string,
  toDate: string,
  options: { refresh?: boolean } = {},
): Promise<ShiftsBiometricEvidence> {
  const stream = process.env.BIOMETRIC_SOURCE_STREAM_ID;
  if (
    stream === undefined &&
    process.env.BIOMETRIC_SOURCE_API_TOKEN === undefined
  )
    return { state: "not_configured", items: [], linkedEmployeeIds: [] };
  try {
    if (!workerIds.length) {
      const result = await readBiometricSourcePage(
        {},
        { resolveLinks: async () => [], maxScanPages: 1 },
      );
      return {
        state: result.configured ? "ready" : "not_configured",
        items: [],
        linkedEmployeeIds: [],
      };
    }
    const links = await listBiometricWorkerLinks(
      stream?.toLowerCase() ?? "",
      workerIds,
    );
    const digest = createHash("sha256")
      .update(
        JSON.stringify([
          stream,
          process.env.BIOMETRIC_SOURCE_API_TOKEN,
          links
            .map((link) => [
              link.identityId,
              link.pin,
              link.employeeId,
              link.eventFloorUtc,
            ])
            .sort(),
        ]),
      )
      .digest("hex");
    const key = `${fromDate}:${toDate}:${[...workerIds].sort((a, b) => a - b).join(",")}:${digest}`;
    const now = Date.now();
    for (const [id, cached] of Array.from(scans))
      if (now - cached.accessed > 900_000 && !cached.pending) scans.delete(id);
    if (scans.size >= 24 && !scans.has(key)) {
      const oldest = Array.from(scans)
        .filter(([, item]) => !item.pending)
        .sort((a, b) => a[1].accessed - b[1].accessed)[0];
      if (oldest) scans.delete(oldest[0]);
      else
        return {
          state: "unavailable",
          items: [],
          linkedEmployeeIds: [],
          message: "قراءة الحركات مشغولة؛ أعد التحديث بعد قليل.",
        };
    }
    const cache: Cache = scans.get(key) ?? {
      cursor: "0",
      complete: false,
      items: new Map(),
      accessed: now,
      checked: 0,
    };
    scans.set(key, cache);
    cache.accessed = now;
    const snapshot = (): ShiftsBiometricEvidence => ({
      state: cache.complete ? "ready" : "partial",
      items: Array.from(cache.items.values()),
      linkedEmployeeIds: links.map((link) => link.employeeId),
      ...(cache.complete
        ? {}
        : {
            message:
              "جاري استكمال قراءة حركات البصمة؛ البيانات غير المكتملة لا تثبت الغياب.",
          }),
    });
    if (cache.pending) return cache.pending;
    if (!options.refresh && now - cache.checked < (cache.complete ? 10_000 : 1_000)) return snapshot();
    cache.pending = (async () => {
      const result = await readBiometricSourcePage(
        { afterId: cache.cursor, dateRange: { fromDate, toDate } },
        {
          resolveLinks: async (requested) =>
            requested === stream?.toLowerCase() ? links : [],
          timeoutMs: 8_000,
          maxScanPages: 12,
          collectPages: true,
        },
      );
      if (!result.configured)
        return {
          state: "not_configured" as const,
          items: [],
          linkedEmployeeIds: [],
        };
      for (const item of result.items) {
        const original = cache.items.get(item.id);
        if (
          original &&
          (original.eventType !== item.eventType ||
            original.eventTimeUtc !== item.eventTimeUtc ||
            original.employeeId !== item.employeeId)
        ) {
          scans.delete(key);
          throw new Error("Source event changed during cursor scan");
        }
        cache.items.set(item.id, item);
      }
      if (cache.items.size > MAX_CACHED_EVENTS) {
        scans.delete(key);
        return {
          state: "unavailable" as const,
          items: [],
          linkedEmployeeIds: [],
          message: "حجم الحركات أكبر من حد العرض؛ اختر نطاق عمال أصغر.",
        };
      }
      cache.cursor = result.nextCursor;
      cache.complete = !result.hasMore;
      cache.checked = Date.now();
      return snapshot();
    })();
    try {
      return await cache.pending;
    } finally {
      cache.pending = undefined;
    }
  } catch {
    // A previous partial scan is never returned as current, complete evidence after an outage.
    return {
      state: "unavailable",
      items: [],
      linkedEmployeeIds: [],
      message:
        "تعذر تحديث حركات البصمة. تظل أوقات الجدول وسجلات وردية المتاحة ظاهرة.",
    };
  }
}
