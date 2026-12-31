import { riyadhParts } from "../../../shared/operational-day";

const hour = 3_600_000;
const day = 24 * hour;
type Scope = "hourly" | "daily" | "monthly";

export type PunchReplay = {
  scope: Scope;
  started: number;
  cursor: string;
  recovered: number;
};

export type ReplayState = {
  hourly: number;
  daily: number;
  monthly: number;
  // Earliest source page observed for each recent hour, including unlinked punches.
  anchors: Record<string, string>;
  tail: string;
  active?: PunchReplay;
};

function fourAm(now: number) {
  const { date } = riyadhParts(now);
  const today = Date.parse(date + "T04:00:00+03:00");
  const first = Date.parse(date.slice(0, 7) + "-01T04:00:00+03:00");
  const next = new Date(first);
  next.setUTCMonth(next.getUTCMonth() + 1);
  return { today, first, nextMonth: next.getTime() };
}

export function initialReplayState(now: number): ReplayState {
  const { today, first, nextMonth } = fourAm(now);
  return {
    hourly: now,
    daily: today,
    monthly: today === first ? first : nextMonth,
    anchors: {},
    tail: "0",
  };
}

export function nextReplayAt(state: ReplayState) {
  return state.active ? 0 : Math.min(state.hourly, state.daily, state.monthly);
}

export function replayStart(scope: Scope, now: number) {
  if (scope === "monthly") return undefined;
  return now - (scope === "daily" ? 8 : 2) * day;
}

export function planReplay(state: ReplayState, now: number, recoveredConnection = false) {
  if (state.active) return state.active;
  const scope = (["monthly", "daily", "hourly"] as const).find(
    key => state[key] <= now || (key === "hourly" && recoveredConnection),
  );
  if (!scope) return;
  const from = replayStart(scope, now);
  // after_id is an arrival cursor, not a timestamp. Keep a boundary overlap,
  // never stop early on an old event and never skip newly arrived pages.
  let cursor = "0";
  if (from !== undefined) {
    cursor = state.tail;
    for (const [bucket, anchor] of Object.entries(state.anchors)) {
      if (Number(bucket) >= Math.floor(from / hour) - 1 && BigInt(anchor) < BigInt(cursor))
        cursor = anchor;
    }
  }
  return { scope, started: now, cursor, recovered: 0 };
}

export function indexReplayPage(state: ReplayState, started: number, cursor: string, latest: number) {
  if (latest < started - 8 * day - 2 * hour) return;
  const bucket = Math.floor(Math.min(latest, started) / hour);
  const prior = state.anchors[bucket];
  if (prior === undefined || BigInt(cursor) < BigInt(prior)) state.anchors[bucket] = cursor;
}

export function advanceReplay(state: ReplayState, job: PunchReplay,
  page: { inserted: number; hasMore: boolean; nextCursor: string }, now: number) {
  const recovered = job.recovered + page.inserted;
  if (page.hasMore) {
    state.active = { ...job, recovered, cursor: page.nextCursor };
    return;
  }
  delete state.active;
  state.tail = page.nextCursor;
  // Keep an arrival checkpoint even through hours without a visible punch.
  indexReplayPage(state, job.started, page.nextCursor, job.started);
  for (const bucket of Object.keys(state.anchors)) {
    if (Number(bucket) < Math.floor((now - 8 * day) / hour) - 1) delete state.anchors[bucket];
  }
  state.hourly = (Math.floor(now / hour) + 1) * hour;
  // A broader run covers the smaller windows due at the same instant.
  if (job.scope !== "hourly") {
    const { today, nextMonth } = fourAm(job.started);
    state.daily = today > job.started ? today : today + day;
    if (job.scope === "monthly") state.monthly = nextMonth;
  }
  return recovered;
}
