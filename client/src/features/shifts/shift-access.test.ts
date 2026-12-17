import { describe, expect, it } from "vitest";
import type { ShiftDayView } from "@shared/shifts";
import { shiftAccess, shiftEditTarget } from "./shift-access";

const actor = (role: string, permissions = ["*"]) =>
  shiftAccess({ id: 12, role, permissions });
const period = (id: number, supervisorId: number) => ({
  id,
  supervisorId,
  status: "approved",
  attendance: { checkInUtc: null },
});
const day = {
  date: "2026-12-17",
  kind: "work",
  periods: [period(1, 12), period(2, 40)],
} as ShiftDayView;
const empty: ShiftDayView = { ...day, kind: "unplanned", periods: [] };

describe("shared shifts permissions", () => {
  it.each(["admin", "hr_admin"])(
    "lets %s edit the selected period of its assigned supervisor",
    (role) => {
      const access = actor(role);
      expect(shiftEditTarget(access, true, day, 2)).toEqual({
        date: day.date,
        periodId: 2,
      });
      expect(access.supervisorId).toBeUndefined();
      expect(shiftEditTarget(access, false, day, 2)).toBeUndefined();
      expect(shiftEditTarget(access, true, empty)).toBeUndefined();
      expect(shiftEditTarget(access, true, day)).toBeUndefined();
      expect(
        shiftEditTarget(actor(role, ["schedule:read"]), true, day, 1),
      ).toBeUndefined();
    },
  );
  it("keeps supervisors on their own shifts and requires the create permission for empty days", () => {
    const access = actor("supervisor");
    expect(shiftEditTarget(access, true, day, 1)?.periodId).toBe(1);
    expect(shiftEditTarget(access, true, day, 2)).toBeUndefined();
    expect(shiftEditTarget(access, true, empty)?.date).toBe(day.date);
    expect(
      shiftEditTarget(access, true, { ...empty, kind: "weekly_rest" }),
    ).toBeUndefined();
    expect(
      shiftEditTarget(
        actor("supervisor", ["schedule:read", "schedule:update"]),
        true,
        empty,
      ),
    ).toBeUndefined();
  });
  it.each(["admin", "hr_admin", "supervisor"])(
    "does not let %s retarget a missing period or rewrite a punched shift",
    (role) => {
      const own = day.periods[0];
      const single = { ...day, periods: [own] };
      const access = actor(role);
      expect(shiftEditTarget(access, true, single)?.periodId).toBe(1);
      expect(shiftEditTarget(access, true, single, 2)).toBeUndefined();
      expect(shiftEditTarget(access, true, empty, 1)).toBeUndefined();
      expect(
        shiftEditTarget(access, true, {
          ...day,
          periods: [{ ...own, status: "completed" }],
        }),
      ).toBeUndefined();
      expect(
        shiftEditTarget(access, true, {
          ...day,
          periods: [
            {
              ...own,
              attendance: {
                ...own.attendance,
                checkInUtc: "2026-12-17T07:00:00Z",
              },
            },
          ],
        }),
      ).toBeUndefined();
    },
  );
  it("requires schedule read and never promotes other roles to supervisor or editor", () => {
    expect(shiftAccess(null).read).toBe(false);
    expect(
      actor("admin", ["schedule:update", "attendance:read"]),
    ).toMatchObject({
      read: false,
      edit: false,
      attendance: false,
      exportReport: false,
    });
    expect(actor("modifier")).toMatchObject({
      read: true,
      edit: false,
      supervisor: false,
    });
    expect(actor("supervisor", ["schedule:read"])).toMatchObject({
      read: true,
      edit: false,
      attendance: false,
      overtime: false,
      exportReport: false,
    });
  });
});
