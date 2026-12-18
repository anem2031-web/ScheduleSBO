import { describe, expect, it } from "vitest";
import type { OvertimeRow } from "@/components/overtime/overtime-model";
import {
  buildTasks,
  taskSources,
  taskWindow,
  tasksInWeek,
  type Explanation,
  type RestMove,
} from "./supervisor-tasks-model";

const worker = { workerId: 27, name: "Worker", employeeId: "1042" };
it("counts a cross-week transfer once in either relevant roster week", () => {
  const task = { ...worker, key: "transfer", type: "rest" as const, row: {} as RestMove,
    workDate: "2026-12-12", dates: ["2026-12-12", "2026-12-13"] };
  expect(tasksInWeek([task], "2026-12-06")).toEqual([task]);
  expect(tasksInWeek([task], "2026-12-19")).toEqual([task]);
  expect(tasksInWeek([task], "2026-12-20")).toEqual([]);
});
const review = (overrides: Partial<Explanation> = {}) =>
  ({
    ...worker,
    id: "issue",
    workDate: "2026-12-15",
    kind: "break_excess",
    status: "awaiting_explanation",
    ...overrides,
  }) as Explanation;
const move = (overrides: Partial<RestMove> = {}) =>
  ({
    ...worker,
    id: "move",
    originalDate: "2026-12-10",
    replacementDate: "2026-12-17",
    canReview: true,
    stage: "supervisor",
    status: "pending",
    ...overrides,
  }) as RestMove;
const extra = (key: string, overrides: Partial<OvertimeRow> = {}) =>
  ({
    ...worker,
    id: null,
    key,
    assignmentId: 1,
    attendanceId: null,
    workDate: "2026-12-16",
    minutes: 40,
    status: "pending",
    reviewStatus: "pending",
    canReview: true,
    canSubmit: false,
    settlementPart: "weekly",
    ...overrides,
  }) as OvertimeRow;

describe("supervisor shift task queue", () => {
  it("uses the worker's selected language for every type of task, even off the current page", () => {
    const names = { name: "عامل", nameEn: "Worker", nameUr: "کارکن" };
    const reviews = { ready: true, canExplain: true, items: [review(names)] };
    const rest = { ready: true, items: [move(names)] };
    const rows = [extra("a", names)];
    for (const [language, label] of [["ur", names.nameUr], ["en", names.nameEn], ["ar", names.name]] as const) {
      const tasks = buildTasks(reviews, rest, rows, [], language);
      expect(tasks.items.map(item => item.name)).toEqual([label, label, label]);
      expect([...tasks.workerIds]).toEqual([worker.workerId]);
    }
  });
  it("only reads queues available to the signed-in supervisor", () => {
    const all = { role: "supervisor", permissions: ["*"] };
    expect(taskSources(false, all).active).toBe(false);
    expect(taskSources(true, { ...all, role: "hr_admin" }).active).toBe(false);
    expect(taskSources(true, undefined).active).toBe(false);
    expect(
      taskSources(true, {
        role: "supervisor",
        permissions: ["attendance:read", "overtime:read"],
      }),
    ).toEqual({ active: true, reviews: true, rest: false, overtime: false });
    expect(
      taskSources(true, {
        role: "supervisor",
        permissions: ["schedule:*", "overtime:read", "overtime:review"],
      }),
    ).toEqual({ active: true, reviews: true, rest: true, overtime: true });
  });
  it("uses full Sunday weeks including previous work and future decisions", () => {
    expect(taskWindow("2026-12-16")).toEqual({
      fromDate: "2026-11-22",
      toDate: "2026-12-26",
    });
    expect(taskWindow("2027-01-02")).toEqual({
      fromDate: "2026-12-06",
      toDate: "2027-01-09",
    });
  });
  it("limits actions to active reviews and indexes pending moves on both days", () => {
    const result = buildTasks(
      {
        ready: true,
        canExplain: true,
        items: [
          review(),
          review({ id: "hr", workerId: 18, status: "awaiting_hr" }),
          review({ id: "end", status: "resolved" }),
        ],
      },
      {
        ready: true,
        items: [
          move(),
          move({ id: "admin", stage: "administration" }),
          move({ id: "other", canReview: false }),
        ],
      },
      [
        extra("refused", { status: "rejected" }),
        extra("approved", { reviewStatus: "approved" }),
        extra("no-scope", { canReview: false }),
      ],
    );
    expect(result.items.map((item) => item.type)).toEqual(["explain", "rest"]);
    expect(Array.from(result.workerIds)).toEqual([27]);
    expect(result.hasDay(27, "2026-12-10")).toBe(true);
    expect(result.hasDay(27, "2026-12-17")).toBe(true);
    expect(result.hasDay(27, "2026-12-15")).toBe(true);
    expect(result.hasDay(27, "2026-12-16")).toBe(false);
    expect(result.hasDay(18, "2026-12-15")).toBe(false);
  });
  it("hides stale rows when a source is unavailable or no longer permits action", () => {
    expect(
      buildTasks(
        { ready: false, canExplain: true, items: [review()] },
        { ready: false, items: [move()] },
        [],
      ).items,
    ).toEqual([]);
    expect(
      buildTasks(
        { ready: true, canExplain: false, items: [review()] },
        undefined,
        [],
      ).items,
    ).toEqual([]);
  });
  it("defers late makeup when its own correction is awaiting administration", () => {
    const late = review({
      kind: "late",
      makeup: {
        id: 11,
        startTime: "13:00",
        endTime: "22:00",
        excludedMinutes: 10,
        checkInUtc: "2026-12-15T10:10:00Z",
        checkOutUtc: "2026-12-15T19:10:00Z",
      },
    });
    const list = { ready: true, canExplain: true, items: [late] };
    expect(
      buildTasks(list, undefined, [], [{ assignmentId: 11, status: "pending" }])
        .items,
    ).toHaveLength(0);
    expect(
      buildTasks(
        list,
        undefined,
        [],
        [
          { assignmentId: 11, status: "rejected" },
          { assignmentId: 12, status: "pending" },
        ],
      ).items,
    ).toHaveLength(1);
  });
  it("offers a weekly balance once, keeps separate periods selectable and preserves independent work", () => {
    const result = buildTasks(undefined, undefined, [
      extra("evening"),
      extra("evening"),
      extra("morning", { assignmentId: 2 }),
      extra("sunday", { workDate: "2026-12-13", assignmentId: 3 }),
      extra("saturday", { workDate: "2026-12-12", assignmentId: 4 }),
      extra("different", { workerId: 28 }),
      extra("weekly-existing", { id: 312 }),
      extra("rest", { settlementPart: "independent" }),
      extra("break", { settlementPart: "break_work" }),
    ]);
    const weekly = result.items.find(
      (item) => item.key === "weekly:27:2026-12-13",
    );
    expect(result.items).toHaveLength(6);
    expect(
      weekly?.type === "overtime" && weekly.rows.map((row) => row.key),
    ).toEqual(["evening", "morning", "sunday"]);
    expect(weekly?.dates).toEqual(["2026-12-16", "2026-12-13"]);
    expect(result.hasDay(27, "2026-12-13")).toBe(true);
    expect(result.hasDay(28, "2026-12-13")).toBe(false);
  });
  it("does not expose malformed candidates as actionable requests", () => {
    const result = buildTasks(undefined, undefined, [
      extra("missing", { assignmentId: null }),
      extra("bad", { settlementPart: undefined }),
      extra("eligible", {
        canReview: false,
        canSubmit: true,
        attendanceId: 4,
        settlementPart: undefined,
      }),
    ]);
    expect(result.items.map((task) => task.key)).toEqual(["overtime:eligible"]);
  });
});
