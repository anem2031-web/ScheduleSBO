import { it, expect } from "vitest";
import {
  calculatePolicyDay,
  type PolicySimulationInput,
} from "../policies/policy-engine";
import {
  monthlyClosures,
  plannedClosureMinutes,
} from "../../../shared/early-closure";
import { settleWeek } from "../overtime/malqa-week";
import { reviewEvidenceHash } from "../policies/policy-storage";
const input = (out: string): PolicySimulationInput => ({
  workDate: "2026-12-21",
  requiredMinutes: 510,
  biometricComplete: true,
  biometricAvailable: true,
  periods: [
    {
      id: 10,
      startTime: "15:00",
      endTime: "23:30",
      closureTime: "23:00",
      breakMinutes: 0,
      approvedSchedule: true,
    },
  ],
  punches: [
    {
      id: "a",
      eventTimeUtc: "2026-12-21T15:00:00+03:00",
      eventType: "check_in",
    },
    {
      id: "b",
      eventTimeUtc: "2026-12-21T" + out + ":00+03:00",
      eventType: "check_out",
    },
  ],
});
it.each([
  ["23:00", 30, 0],
  ["23:10", 20, 0],
  ["22:40", 30, 20],
  ["23:35", 0, 0],
] as const)("classifies departure %s exactly once", (out, closed, early) => {
  const raw = input(out),
    r = calculatePolicyDay(raw);
  expect(r.periods[0].closureMinutes ?? 0).toEqual(closed);
  expect(r.earlyMinutes).toEqual(early);
  expect(r.issues.some((i) => i.kind === "early")).toEqual(early > 0);
  raw.periods[0].closureTime = undefined;
  expect(r.actualMinutes).toEqual(calculatePolicyDay(raw).actualMinutes);
});
it("handles next morning and skips unaffected shifts", () => {
  expect(
    plannedClosureMinutes({ startTime: "15:00", endTime: "01:00" }, "00:15"),
  ).toBe(45);
  expect(
    plannedClosureMinutes({ startTime: "07:00", endTime: "14:00" }, "23:00"),
  ).toBe(0);
  const raw = input("23:00");
  raw.periods[0].endTime = "01:00";
  raw.periods[0].closureTime = "00:15";
  raw.punches[1].eventTimeUtc = "2026-12-22T00:25:00+03:00";
  expect(calculatePolicyDay(raw).periods[0].closureMinutes).toBe(35);
});
it("does not reopen a lateness or break review for the same evidence", () => {
  const p = input("23:00");
  p.punches[0].eventTimeUtc = "2026-12-21T15:15:47+03:00";
  const withClosure = calculatePolicyDay(p).periods[0];
  p.periods[0].closureTime = undefined;
  const original = calculatePolicyDay(p).periods[0];
  for (const kind of ["late", "break_second"] as const) {
    const issue = { kind, minutes: 15, note: "test", code: kind };
    expect(reviewEvidenceHash([issue], 1, withClosure)).toBe(
      reviewEvidenceHash([issue], 1, original),
    );
  }
});
it("never credits missing punches, rest days, leave, or drafts", () => {
  const p = input("23:00");
  for (const x of [
    { ...p, biometricComplete: false },
    { ...p, restDay: true },
    { ...p, fullDayLeave: true },
    { ...p, punches: p.punches.slice(0, 1) },
    { ...p, periods: [{ ...p.periods[0], approvedSchedule: false }] },
  ])
    expect(calculatePolicyDay(x).periods[0]?.closureMinutes).toBeUndefined();
});
it("settles only approved overtime for the same month and person", () => {
  const r = {
    workerId: 1,
    date: "2026-12-01",
    name: "A",
    employeeId: "100",
    approved: 120,
    closure: 0,
    pending: false,
  };
  expect(
    monthlyClosures([
      r,
      { ...r, date: "2026-12-21", closure: 180, approved: 0 },
      { ...r, workerId: 2, approved: 0, closure: 30 },
      { ...r, date: "2027-01-01", closure: 30 },
    ]),
  ).toMatchObject([
    { net: 0, paid: 60, offset: 120 },
    { net: 0, paid: 30, offset: 0 },
    { net: 90, paid: 0, offset: 30 },
  ]);
  expect(
    settleWeek([{ card: 570, worked: 540, closure: 50 }], 0, 570),
  ).toMatchObject({ extra: 0, deficit: 0, attendance: 540 });
});
