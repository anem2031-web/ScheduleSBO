import { createHash } from "node:crypto";
import { and, eq, gte, inArray, lt } from "drizzle-orm";
import {
  shiftPunchCache as events,
  shiftPunchSync as sync,
} from "../../../drizzle/schema";
import { operationalDayBounds } from "../../../shared/operational-day";
import { getDb } from "../../shared/db";
import { listBiometricWorkerLinks } from "./attendance.repository";
import { readBiometricSourcePage } from "./biometric-source-reader";
import type { ShiftsBiometricEvidence } from "./attendance.read-model";

type Link = Awaited<ReturnType<typeof listBiometricWorkerLinks>>[number];
const binding = (link: Link) =>
  createHash("sha256")
    .update(
      JSON.stringify([
        link.workerId,
        link.identityId,
        link.pin,
        link.eventFloorUtc,
      ]),
    )
    .digest("hex");
const precise = (utc: string) =>
  utc.replace(
    /(?:\.(\d+))?Z$/,
    (_, fraction = "") => "." + fraction.padEnd(6, "0") + "Z",
  );
const interval = 15_000;
const maxAge = 45_000;

/** One cursor per source across all weeks, languages, filters and roster pages.
 * Only persist matched clock events. No sensor templates, PINs, names or credentials. */
export async function syncShiftPunches() {
  const streamId = process.env.BIOMETRIC_SOURCE_STREAM_ID?.toLowerCase();
  if (!streamId || !process.env.BIOMETRIC_SOURCE_API_TOKEN) return false;
  const db = await getDb();
  if (!db) return false;
  const [[previous], links] = await Promise.all([
    db.select().from(sync).where(eq(sync.streamId, streamId)),
    listBiometricWorkerLinks(streamId),
  ]);
  if (!links.length) return false;
  const bindings = new Map(
    links.map((link) => [
      link.identityId,
      {
        workerId: link.workerId,
        linkKey: binding(link),
      },
    ]),
  );
  const linkSet = [...bindings.values()].map((row) => row.linkKey).sort();
  // Newly linked identities need historical movements, including late enrolments.
  const known = new Set(previous?.linkSet);
  const restart = linkSet.some((key) => !known.has(key));
  const matched = new Map<string, string>();
  const page = await readBiometricSourcePage(
    { afterId: restart ? "0" : (previous?.cursor ?? "0") },
    {
      resolveLinks: async (id) => (id === streamId ? links : []),
      collectPages: true,
      maxScanPages: 12,
      timeoutMs: 8_000,
      onMatch: (id, identity) => matched.set(id, identity),
    },
  );
  if (!page.configured) return false;
  const batch = new Map<string, typeof events.$inferInsert>();
  for (const item of page.items) {
    const link = bindings.get(matched.get(item.id) ?? "");
    if (!link || batch.has(item.id)) throw new Error("Ambiguous source event");
    batch.set(item.id, {
      streamId,
      eventId: item.id,
      ...link,
      eventUtc: precise(item.eventTimeUtc),
      eventType: item.eventType,
    });
  }
  const state = {
    streamId,
    linkSet,
    cursor: page.nextCursor,
    complete: !page.hasMore,
    checked: new Date(),
    revision: (previous?.revision ?? 0) + 1,
  };
  // Never hold a transaction open during the external read. A second instance
  // must win the revision check before it can write any part of this batch.
  await db.transaction(async (tx) => {
    if (previous) {
      const [result] = await tx
        .update(sync)
        .set(state)
        .where(
          and(
            eq(sync.streamId, streamId),
            eq(sync.revision, previous.revision),
          ),
        );
      if (!result.affectedRows) return;
    } else {
      await tx.insert(sync).values(state);
    }
    if (!batch.size) return;
    const existing = await tx
      .select()
      .from(events)
      .where(
        and(
          eq(events.streamId, streamId),
          inArray(events.eventId, [...batch.keys()]),
        ),
      );
    for (const old of existing) {
      const row = batch.get(old.eventId);
      if (
        !row ||
        row.eventType !== old.eventType ||
        row.eventUtc !== old.eventUtc
      )
        throw new Error("Source event changed");
      // Do not assign an old event to another worker on a replay.
      if (row.workerId !== old.workerId || row.linkKey !== old.linkKey)
        throw new Error("Source binding changed");
      batch.delete(old.eventId);
    }
    if (batch.size) await tx.insert(events).values([...batch.values()]);
  });
  return page.hasMore;
}

/** Display only. Approval and correction guards still consult the live source. */
export async function cachedShiftPunches(
  ids: number[],
  from: string,
  to: string,
): Promise<ShiftsBiometricEvidence> {
  const streamId = process.env.BIOMETRIC_SOURCE_STREAM_ID?.toLowerCase();
  const token = process.env.BIOMETRIC_SOURCE_API_TOKEN;
  const empty = { items: [], linkedEmployeeIds: [] };
  if (!streamId && !token) return { ...empty, state: "not_configured" };
  if (!streamId || !token) return { ...empty, state: "unavailable" };
  if (!ids.length) return { ...empty, state: "ready" };
  const db = await getDb();
  if (!db) return { ...empty, state: "unavailable" };
  const [[state], links] = await Promise.all([
    db.select().from(sync).where(eq(sync.streamId, streamId)),
    listBiometricWorkerLinks(streamId, ids),
  ]);
  const linkedEmployeeIds = links.map((link) => link.employeeId);
  if (!state) return { items: [], linkedEmployeeIds, state: "partial" };
  const byId = new Map(
    links.map((link) => [link.workerId, { link, key: binding(link) }]),
  );
  const start = precise(operationalDayBounds(from).start.toISOString());
  const end = precise(operationalDayBounds(to).endExclusive.toISOString());
  const rows = await db
    .select()
    .from(events)
    .where(
      and(
        eq(events.streamId, streamId),
        inArray(events.workerId, ids),
        gte(events.eventUtc, start),
        lt(events.eventUtc, end),
      ),
    )
    .orderBy(events.eventUtc, events.eventId)
    .limit(12_001);
  if (rows.length > 12_000) return { ...empty, state: "unavailable" };
  const items = rows.flatMap((row) => {
    const match = byId.get(row.workerId);
    if (!match || match.key !== row.linkKey) return [];
    const {
      pin,
      employeeId,
      deviceName,
      nameAr,
      nameEn,
      nameUr,
      eventFloorUtc,
    } = match.link;
    if (eventFloorUtc && row.eventUtc < eventFloorUtc) return [];
    return [
      {
        id: row.eventId,
        eventType: row.eventType,
        eventTimeUtc: row.eventUtc,
        pin,
        employeeId,
        deviceName,
        nameAr,
        nameEn,
        nameUr,
      },
    ];
  });
  const known = new Set(state.linkSet);
  const age = Date.now() - state.checked.getTime();
  const ready =
    state.complete &&
    age >= 0 &&
    age <= maxAge &&
    [...byId.values()].every((row) => known.has(row.key));
  return {
    state: ready ? "ready" : "partial",
    items,
    linkedEmployeeIds,
    checkedAtUtc: state.checked.toISOString(),
  };
}

export function startShiftPunchSync() {
  if (
    !process.env.BIOMETRIC_SOURCE_STREAM_ID ||
    !process.env.BIOMETRIC_SOURCE_API_TOKEN ||
    process.env.NODE_ENV === "test"
  )
    return;
  const run = async () => {
    let delay = interval;
    try {
      if (await syncShiftPunches()) delay = 1000;
    } catch {
      console.warn(
        "[shifts] Clock synchronization failed. Retaining the last committed cursor.",
      );
    }
    setTimeout(run, delay).unref();
  };
  void run();
}
