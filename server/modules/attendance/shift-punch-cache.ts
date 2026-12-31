import { createHash } from "node:crypto";
import { and, eq, gte, inArray, lt } from "drizzle-orm";
import {
  shiftPunchCache as events,
  shiftPunchSync as sync,
  systemSettings,
} from "../../../drizzle/schema";
import { operationalDayBounds } from "../../../shared/operational-day";
import { getDb } from "../../shared/db";
import { listBiometricWorkerLinks } from "./attendance.repository";
import { BiometricSourceReaderError, readBiometricSourcePage } from "./biometric-source-reader";
import type { ShiftsBiometricEvidence } from "./attendance.read-model";
import {
  advanceReplay, indexReplayPage, initialReplayState, nextReplayAt, planReplay,
  replayStart, type ReplayState, type PunchReplay,
} from "./shift-punch-replay";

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

// Avoid logging raw driver errors, source payloads, identities or credentials.
function failureCode(error: unknown) {
  if (error instanceof BiometricSourceReaderError) return error.code;
  if (error instanceof Error) {
    if (error.message === "Source event changed") return "EVENT_CONFLICT";
    if (error.message === "Source binding changed") return "LINK_CONFLICT";
    if (error.message === "Ambiguous source event") return "AMBIGUOUS_EVENT";
    const code = (error.cause as {code?: string} | undefined)?.code;
    if (code && /^(ER_[A-Z_]+|ETIMEDOUT|ECONNRESET)$/.test(code)) return code;
  }
  return "SYNC_ERROR";
}

/** One cursor per source across all weeks, languages, filters and roster pages.
 * Only persist matched clock events. No sensor templates, PINs, names or credentials. */
export async function syncShiftPunches() {
  return (await syncBatch())?.hasMore ?? false;
}

// A source cursor records arrival order, not historical completeness. An
// older event may become readable after that cursor has already passed it.
// Reconcile in bounded slices without moving the live cursor or freshness.
export async function reconcileShiftPunches(afterId: string) {
  return syncBatch(afterId);
}

async function syncBatch(replayAfter?: string, scheduled?: { job: PunchReplay; state: ReplayState }) {
  const replay = replayAfter !== undefined;
  const streamId = process.env.BIOMETRIC_SOURCE_STREAM_ID?.toLowerCase();
  if (!streamId || !process.env.BIOMETRIC_SOURCE_API_TOKEN) return;
  const db = await getDb();
  if (!db) return;
  const [[previous], links] = await Promise.all([
    db.select().from(sync).where(eq(sync.streamId, streamId)),
    listBiometricWorkerLinks(streamId),
  ]);
  if (!links.length) return;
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
  if (replay && (restart || !previous?.complete)) return;
  const matched = new Map<string, string>();
  const afterId = replayAfter ?? (restart ? "0" : (previous?.cursor ?? "0"));
  const from = scheduled && replayStart(scheduled.job.scope, scheduled.job.started);
  let scanned = 0;
  const page = await readBiometricSourcePage(
    { afterId },
    {
      resolveLinks: async (id) => (id === streamId ? links : []),
      collectPages: true,
      maxScanPages: replay ? 4 : 12,
      timeoutMs: 8_000,
      onMatch: (id, identity) => matched.set(id, identity),
      onPage: (count, cursor, latest) => {
        scanned += count;
        if (scheduled) indexReplayPage(scheduled.state, scheduled.job.started, cursor, latest);
      },
    },
  );
  if (!page.configured) return;
  const batch = new Map<string, typeof events.$inferInsert>();
  for (const item of page.items) {
    if (from !== undefined && scheduled) {
      const time = Date.parse(item.eventTimeUtc);
      if (time < from || time > scheduled.job.started) continue;
    }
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
  const inserted = await db.transaction(async (tx) => {
    if (replay) {
      const [current] = await tx.select({revision:sync.revision}).from(sync)
        .where(eq(sync.streamId, streamId)).for("update");
      if (!current || current.revision !== previous?.revision) return;
    } else if (previous) {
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
    if (!batch.size) return 0;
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
    return batch.size;
  });
  if (inserted === undefined) return;
  if (replay || afterId !== page.nextCursor) {
    console.info("[shifts] Clock batch", {
      mode: scheduled?.job.scope ?? (replay ? "replay" : "live"), afterId, nextCursor: page.nextCursor,
      scanned, matched: page.items.length, inserted, complete: !page.hasMore,
    });
  }
  return { hasMore: page.hasMore, nextCursor: page.nextCursor, inserted };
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

// Persist progress only after the punch transaction commits. A crash between
// the two writes repeats a deduplicated slice instead of skipping movements.
export async function runScheduledReplay(now: number, recoveredConnection = false) {
  const stream = process.env.BIOMETRIC_SOURCE_STREAM_ID?.toLowerCase();
  if (!stream || !process.env.BIOMETRIC_SOURCE_API_TOKEN) return 0;
  const db = await getDb();
  if (!db) return 0;
  const settingKey = "wardia.shifts.replay." + stream;
  const [saved] = await db.select({ value: systemSettings.settingValue })
    .from(systemSettings).where(eq(systemSettings.settingKey, settingKey));
  const state: ReplayState = saved ? JSON.parse(saved.value) : initialReplayState(now);
  const job = planReplay(state, now, recoveredConnection);
  if (!job) return nextReplayAt(state);
  const page = await syncBatch(job.cursor, { job, state });
  if (!page) return 0;
  const recovered = advanceReplay(state, job, page, Date.now());
  const settingValue = JSON.stringify(state);
  if (saved) {
    const [result] = await db.update(systemSettings).set({ settingValue }).where(and(
      eq(systemSettings.settingKey, settingKey), eq(systemSettings.settingValue, saved.value),
    ));
    if (!result.affectedRows) return 0;
  } else {
    await db.insert(systemSettings).values({ settingKey, settingValue, dataType: "json" })
      .onDuplicateKeyUpdate({ set: { settingKey } });
  }
  if (recovered !== undefined) {
    console.info("[shifts] Historical replay complete", { scope: job.scope, recovered });
  }
  return nextReplayAt(state);
}

export function startShiftPunchSync() {
  if (
    !process.env.BIOMETRIC_SOURCE_STREAM_ID ||
    !process.env.BIOMETRIC_SOURCE_API_TOKEN ||
    process.env.NODE_ENV === "test"
  )
    return;
  let reconcileAt = Date.now() + interval;
  let recoveredConnection = false;
  let offlineSince: number | undefined;
  const run = async () => {
    const started = Date.now();
    let delay = interval;
    try {
      const live = await syncBatch();
      if (live && offlineSince !== undefined) {
        if (Date.now() - offlineSince >= maxAge) {
          recoveredConnection = true;
          reconcileAt = Date.now();
        }
        offlineSince = undefined;
      }
      if (live?.hasMore) delay = 1000;
      else if (live && Date.now() >= reconcileAt) {
        try {
          reconcileAt = await runScheduledReplay(Date.now(), recoveredConnection);
          if (reconcileAt) recoveredConnection = false;
        } catch (error) {
          reconcileAt = Date.now() + 5 * 60_000;
          console.warn("[shifts] Historical replay paused", { code: failureCode(error) });
        }
      }
    } catch (error) {
      offlineSince ??= started;
      console.warn(
        "[shifts] Clock synchronization failed. Retaining the last committed cursor.",
        { code: failureCode(error) },
      );
    }
    setTimeout(run, Math.max(1000, delay - (Date.now() - started))).unref();
  };
  void run();
}
