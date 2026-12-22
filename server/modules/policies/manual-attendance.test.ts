import { expect, it } from "vitest";
import { calculatePolicyDay, type PolicySimulationInput } from "./policy-engine";
import { withManualAttendance } from "./manual-attendance";

const workDate = "2026-12-21";
const stamp = (clock: string) => new Date(workDate + "T" + clock + "+03:00").toISOString();
const approval = {
  source: "approved_manual_attendance", workerId: 2, attendanceId: 3, assignmentId: 1,
  workDate, checkInUtc: stamp("06:00"), checkOutUtc: null, awaitDeviceCheckout: true,
  breakOutUtc: stamp("12:00"), breakInUtc: stamp("12:30"),
};
const day = (): PolicySimulationInput => ({
  workDate, requiredMinutes: 540, now: Date.parse(stamp("13:40")),
  periods: [{ id: 1, startTime: "06:00", endTime: "15:30", breakMinutes: 30 }],
  punches: [{ id: "device-entry", eventTimeUtc: stamp("13:34:28"), eventType: "check_in" }],
  records: [{ id: 3, policyCorrected: true, checkInTime: stamp("06:00"), checkOutTime: null }],
  biometricComplete: true, biometricAvailable: true,
});
const exit = { id: "device-exit", eventTimeUtc: stamp("15:32"), eventType: "check_out" as const };
it("keeps the source entry intact and leaves the manual entry open until checkout arrives", () => {
  const input = day();
  const merged = withManualAttendance(input, 2, approval);
  expect(input.punches).toEqual(day().punches);
  expect(merged.punches).toContainEqual(input.punches[0]);
  expect(calculatePolicyDay(merged).periods[0]).toMatchObject({
    checkInUtc: stamp("06:00"), checkOutUtc: null, observedBreakMinutes: 30, status: "active",
  });
  input.now = Date.parse(stamp("16:00"));
  input.punches.push(exit);
  const closed = calculatePolicyDay(withManualAttendance(input, 2, approval));
  expect(closed.periods[0]).toMatchObject({
    checkInUtc: stamp("06:00"), checkOutUtc: stamp("15:32"), observedBreakMinutes: 30,
  });
  expect(input.records![0].checkOutTime).toBeNull();
});
it("keeps the approved full day with one paid break and no device events", () => {
  const input = day();
  input.now = Date.parse(stamp("16:00"));
  input.punches = [];
  input.records![0].checkOutTime = stamp("15:30");
  const result = calculatePolicyDay(withManualAttendance(input, 2, {
    ...approval, checkOutUtc: stamp("15:30"), awaitDeviceCheckout: false,
  }));
  expect(result.issues).toEqual([]);
  expect(result.periods[0]).toMatchObject({ observedBreakMinutes: 30, status: "completed", actualMinutes: 540 });
});
it("does not invent a departure from partial, future or ambiguous evidence", () => {
  const input = day();
  input.punches.push(exit);
  const read = () => withManualAttendance(input, 2, approval).records![0].checkOutTime;
  expect(read()).toBeNull();
  input.now = Date.parse(stamp("17:00"));
  input.biometricComplete = false;
  expect(read()).toBeNull();
  input.biometricComplete = true;
  input.punches.push({ ...exit, id: "another", eventTimeUtc: stamp("15:42") });
  expect(read()).toBeNull();
});
it("rejects stale approvals and never doubles a real break", () => {
  const input = day();
  for (const change of [{ workerId: 8 }, { attendanceId: 9 }, { workDate: "2026-12-20" },
    { assignmentId: 4 }, { checkInUtc: stamp("06:05") }, { breakInUtc: stamp("11:00") }])
    expect(withManualAttendance(input, 2, { ...approval, ...change })).toBe(input);
  input.punches.push({ id: "device-break", eventTimeUtc: stamp("12:01"), eventType: "break_out" });
  expect(withManualAttendance(input, 2, approval).punches).toEqual(input.punches);
});
