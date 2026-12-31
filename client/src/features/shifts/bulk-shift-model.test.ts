import { describe, expect, it } from "vitest";
import { bulkTimes } from "@shared/bulk-shift";
import {
  bulkBatches,
  planBulk,
  selected,
  toggleSelected,
  type BulkSource,
  type EditRow,
} from "./bulk-shift-model";

const date = "2026-12-20";
const period = { startTime: "14:30", endTime: "00:00", breakMinutes: 30 };
const duty = { requiredMinutes: 540, includedBreak: 30 };
const scope = { center: "", departmentId: "", locationId: "", period: "" };
function source() {
  return {
    workers: [
      {
        id: 1,
        name: "A",
        employeeId: "1503",
        weeklyRestDay: 1,
        permissions: [],
        calendar: [],
        requiredDailyMinutes: 540,
        cardBreakMinutesByDate: { [date]: 30 },
        supervisors: [
          { id: 2, isActive: true, effectiveFrom: date, effectiveTo: null },
        ],
      },
    ],
    assignments: [
      {
        id: 3,
        workerId: 1,
        workDate: date,
        supervisorId: 2,
        status: "confirmed",
        ...period,
      },
    ],
    published: true,
    override: false,
  } as unknown as BulkSource;
}
const preview = (s: BulkSource, period = "") =>
  planBulk(s, [date], { startTime: "14:00" }, { ...scope, period }, date, 2)[0];
describe("bulk shifts", () => {
  it("allows targeted edits next week and in later confirmed weeks", () => {
    const edit = (today:string) => planBulk(source(), [date], {endTime:"00:15"}, scope, today, 2)[0];
    expect(edit("2026-12-16")).toMatchObject({skip:null,change:{targetPeriodId:3}});
    expect(edit("2026-12-12")).toMatchObject({skip:null,change:{targetPeriodId:3}});
  });
  it("selects across pages with exclusions, without mutating the previous selection", () => {
    const all = { all: true, ids: new Set<number>() };
    const some = toggleSelected(all, 16);
    expect(selected(some, 1)).toBe(true);
    expect(selected(some, 16)).toBe(false);
    expect(selected(all, 16)).toBe(true);
    expect(
      selected(toggleSelected({ all: false, ids: new Set() }, 16), 16),
    ).toBe(true);
  });
  it("includes a single paid break and handles overnight ends per card", () => {
    expect(preview(source())).toMatchObject({
      before: "14:30–00:00",
      after: "14:00–23:30",
      change: { targetPeriodId: 3 },
    });
    expect(
      bulkTimes({ startTime: "16:00" }, period, [], {
        ...duty,
        requiredMinutes: 480,
      }),
    ).toEqual({ startTime: "16:00", endTime: "00:30" });
    expect(
      bulkTimes({ startTime: "14:00" }, period, [], {
        ...duty,
        includedBreak: null,
      }),
    ).toEqual({ startTime: "14:00", endTime: "23:30" });
  });
  it("preserves the start on end-only edits and respects both explicit clocks", () => {
    expect(bulkTimes({ endTime: "23:00" }, period, [], duty)).toEqual({
      startTime: "14:30",
      endTime: "23:00",
    });
    expect(
      bulkTimes({ startTime: "15:00", endTime: "23:00" }, period, [], duty),
    ).toEqual({ startTime: "15:00", endTime: "23:00" });
    expect(bulkTimes({ startTime: "20:00" }, period, [], duty)).toBe(
      "boundary",
    );
    expect(bulkTimes({ endTime: "14:45" }, period, [], duty)).toBe("duration");
  });
  it("deducts the other supervisor's shift and requires a filter for two own shifts", () => {
    const s = source();
    const morning = {
      ...s.assignments[0],
      id: 5,
      supervisorId: 4,
      startTime: "06:00",
      endTime: "11:00",
      breakMinutes: 0,
    };
    s.assignments.push(morning);
    expect(preview(s)).toMatchObject({
      after: "14:00–18:30",
      change: { targetPeriodId: 3, expectedPeriods: [{ id: 3 }, { id: 5 }] },
    });
    morning.supervisorId = 2;
    expect(preview(s).skip).toBe("split");
    expect(preview(s, "evening")).toMatchObject({ after: "14:00–18:30" });
    morning.endTime = "15:00";
    expect(preview(s, "evening").skip).toBe("card");
    expect(
      bulkTimes(
        { startTime: "14:00", endTime: "16:00" },
        period,
        [morning],
        duty,
      ),
    ).toBe("overlap");
  });
  it("leaves rest, leave, inactive, unassigned and other supervisors' days alone", () => {
    const s = source();
    s.workers[0].weeklyRestDay = 0;
    expect(preview(s).skip).toBe("off");
    s.workers[0].weeklyRestDay = 1;
    s.workers[0].calendar = [{ date, label: "Leave", code: "LEAVE" }];
    expect(preview(s).skip).toBe("off");
    s.workers[0].calendar = [];
    s.workers[0].inactiveDates = [date];
    expect(preview(s).skip).toBe("off");
    s.workers[0].inactiveDates = [];
    s.assignments[0].supervisorId = 4;
    expect(preview(s).skip).toBe("scope");
    s.assignments = [];
    expect(preview(s).skip).toBe("empty");
  });
  it("honors the supervisor override for past days", () => {
    const s = source();
    const run = () =>
      planBulk(s, [date], { endTime: "23:45" }, scope, "2026-12-21", 2)[0];
    expect(run().skip).toBe("protected");
    s.override = true;
    expect(run().skip).toBeNull();
  });
  it("keeps each supervisor's worker weeks together within the write limit", () => {
    const row = preview(source()) as EditRow;
    const rows = Array.from({ length: 720 }, (_, i) => ({
      ...row,
      workerId: Math.floor(i / 6),
      owner: i < 630 ? 2 : 3,
    }));
    const batches = bulkBatches(rows);
    expect(batches.flat()).toHaveLength(720);
    expect(
      batches.every(
        (b) =>
          b.length <= 350 &&
          b.length % 6 === 0 &&
          b.every((r) => r.owner === b[0].owner),
      ),
    ).toBe(true);
  });
});
