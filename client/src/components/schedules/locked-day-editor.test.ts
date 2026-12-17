import { describe, expect, it } from "vitest";
import { dayEditChange, prepareDayEdit, stillSameDay } from "./locked-day-editor";
import type { BoardAssignment } from "./weekly-board-model";

const date = "2026-12-17";
const target = { workerId: 6, date, periodId: 10 };
const actor = { id: 4, role: "supervisor" };
const first = {
  id: 10, workerId: 6, workDate: date, supervisorId: 4, status: "planned",
  startTime: "07:00", endTime: "11:00", breakMinutes: 0,
  costCenterId: 1, locationId: 2, departmentId: 3, jobTitleId: null,
} as BoardAssignment;
const sibling = {
  ...first, id: 9, startTime: "13:00", endTime: "15:00", breakMinutes: 30,
  costCenterId: 7, locationId: 8, departmentId: 9, jobTitleId: 10,
};
const evening = {
  ...first, id: 11, supervisorId: 5, startTime: "17:00", endTime: "00:00",
};
const assignments = [first, evening, sibling];

describe("single shift editor", () => {
  it("preserves every sibling and snapshots all owners in that cell only", () => {
    const edit = prepareDayEdit(target, actor, [
      ...assignments, { ...first, workerId: 99, id: 21 }, { ...first, workDate: "2026-12-18", id: 22 },
    ])!;
    const changed = { ...edit.intervals[edit.index], startTime: "07:30" };
    const update = dayEditChange(edit, changed);
    expect(update.targetPeriodId).toBe(10);
    expect(update.expectedPeriods.map(p => p.id)).toEqual([9, 10, 11]);
    expect(update.intervals).toEqual([
      { startTime: "13:00", endTime: "15:00", breakMinutes: 30,
        costCenterId: 7, locationId: 8, departmentId: 9, jobTitleId: 10 },
      { ...changed, startTime: "07:30", costCenterId: 1, jobTitleId: null },
    ]);
    expect(update.expectedPeriods[1].startTime).toBe("07:00");
  });
  it("never changes a missing or foreign period into a new assignment", () => {
    expect(prepareDayEdit(target, actor, [])).toBeUndefined();
    expect(prepareDayEdit(target, { ...actor, id: 5 }, assignments)).toBeUndefined();
    expect(prepareDayEdit(target, { ...actor, role: "worker" }, assignments)).toBeUndefined();
    expect(prepareDayEdit({ ...target, periodId: undefined }, actor, assignments)).toBeUndefined();
  });
  it("selects the actual owner for an administrator and creates only on an empty supervisor day", () => {
    const admin = { id: 13, role: "hr_admin" };
    expect(prepareDayEdit(target, admin, assignments)?.ownerId).toBe(4);
    const empty = { workerId: 6, date };
    expect(prepareDayEdit(empty, admin, [])).toBeUndefined();
    const create = prepareDayEdit(empty, actor, [])!;
    const entered = { startTime: "14:00", endTime: "00:00" };
    expect(dayEditChange(create, entered)).toEqual({
      workerId: 6, workDate: date, targetPeriodId: null, expectedPeriods: [], intervals: [entered],
    });
  });
  it("detects concurrent changes to another owner's period and account switches", () => {
    const opened = prepareDayEdit(target, actor, assignments)!;
    expect(stillSameDay(opened, prepareDayEdit(target, actor, [...assignments].reverse()))).toBe(true);
    expect(stillSameDay(opened, prepareDayEdit(target, actor, [first, sibling]))).toBe(false);
    expect(stillSameDay(opened, prepareDayEdit(target, { id: 52, role: "admin" }, assignments))).toBe(false);
    expect(stillSameDay(opened, prepareDayEdit(target, actor,
      [first, sibling, { ...evening, endTime: "01:00" }]))).toBe(false);
  });
});
