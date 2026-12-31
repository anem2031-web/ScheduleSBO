import { describe, expect, it } from "vitest";
import {
  advanceReplay, indexReplayPage, initialReplayState, nextReplayAt,
  planReplay, replayStart,
} from "./shift-punch-replay";

const hour = 3_600_000;
const four = Date.parse("2027-01-01T04:00:00+03:00");
const done = { inserted: 0, nextCursor: "100", hasMore: false };

describe("Riyadh shift punch replay", () => {
  it("uses rolling time windows and replaces overlapping runs at 04:00 Riyadh", () => {
    const state = initialReplayState(four - hour);
    const hourly = planReplay(state, four - hour)!;
    expect(hourly.scope).toBe("hourly");
    expect(replayStart(hourly.scope, hourly.started)).toBe(four - 49 * hour);
    advanceReplay(state, hourly, done, four - 1);
    expect(nextReplayAt(state)).toBe(four);
    expect(planReplay(state, four - 1)).toBeUndefined();
    const monthly = planReplay(state, four)!;
    expect(monthly).toMatchObject({ scope: "monthly", cursor: "0" });
    expect(replayStart(monthly.scope, monthly.started)).toBeUndefined();
    advanceReplay(state, monthly, done, four + 30_000);
    expect(planReplay(state, four + 40_000)).toBeUndefined();
    expect(state.monthly).toBe(Date.parse("2027-02-01T01:00:00Z"));
    expect(state.daily).toBe(four + 24 * hour);
    expect(nextReplayAt(state)).toBe(four + hour);
    expect(planReplay(state, four + hour)?.scope).toBe("hourly");
    const daily = planReplay(state, four + 24 * hour)!;
    expect(daily.scope).toBe("daily");
    expect(replayStart(daily.scope, daily.started)).toBe(daily.started - 192 * hour);
    advanceReplay(state, daily, done, daily.started);
    expect(planReplay(state, daily.started + 10)).toBeUndefined();
    expect(planReplay(state, daily.started + 10, true)?.scope).toBe("hourly");
  });

  it("resumes the same time window after a restart and catches a missed month boundary", () => {
    const state = initialReplayState(four - hour);
    const job = planReplay(state, four - hour)!;
    advanceReplay(state, job, { ...done, hasMore: true, inserted: 2 }, four - 1);
    const resumed = planReplay(JSON.parse(JSON.stringify(state)), four + hour)!;
    expect(resumed).toEqual({ ...job, cursor: "100", recovered: 2 });
    expect(advanceReplay(state, resumed, { ...done, inserted: 1 }, four + hour)).toBe(3);
    expect(planReplay(state, four + hour)?.scope).toBe("monthly");
  });

  it("keeps the earliest cursor for out-of-order pages and bounds the index", () => {
    const now = four + 24 * hour;
    const state = initialReplayState(now);
    const daily = planReplay(state, now)!;
    indexReplayPage(state, now, "0", now - 300 * hour);
    indexReplayPage(state, now, "3", now - 100 * hour);
    indexReplayPage(state, now, "12", now - 20 * hour);
    indexReplayPage(state, now, "9", now - 20 * hour);
    indexReplayPage(state, now, "99", now - 30 * hour);
    advanceReplay(state, daily, done, now);
    expect(planReplay(state, now + hour)?.cursor).toBe("9");
    expect(planReplay(state, now + 24 * hour)?.cursor).toBe("3");
    expect(Object.values(state.anchors)).not.toContain("0");
    expect(planReplay(state, now + 10 * 24 * hour)?.cursor).toBe("100");
  });
});
