import { afterEach, expect, it, vi } from "vitest";
import { getShiftBreakHistory } from "../../../shared/shift-break-history";
import type {
  ShiftMovementView,
  ShiftPeriodView,
} from "../../../shared/shifts";
import { readShiftsBiometricEvidence } from "../attendance/attendance.read-model";
import { calculatePolicyDay } from "../policies/policy-engine";
import { matchShiftAttendance } from "./shift-attendance.rules";

const read = vi.hoisted(() => vi.fn());
vi.mock("../attendance/biometric-source-reader", () => ({
  readBiometricSourcePage: read,
}));
vi.mock("../attendance/attendance.repository", () => ({
  listAttendanceForWorkers: vi.fn(),
  listBiometricWorkerLinks: async () => [
    { employeeId: "E7", pin: "7", identityId: "1", eventFloorUtc: null },
  ],
}));

const workDate = "2026-12-16";
const period = {
  id: 1,
  startTime: "15:00",
  endTime: "00:30",
  breakMinutes: 30,
};
const at = (clock: string) => workDate + "T" + clock + ":00+03:00";
const event = (eventType: ShiftMovementView["eventType"], clock: string) => ({
  id: clock,
  employeeId: "E7",
  eventTimeUtc: at(clock),
  eventType,
});

afterEach(() => vi.unstubAllEnvs());

it("keeps live break exits through incremental biometric reads, matching and policy evaluation", async () => {
  vi.stubEnv("BIOMETRIC_SOURCE_STREAM_ID", "test-stream");
  read
    .mockResolvedValueOnce({
      configured: true,
      hasMore: false,
      nextCursor: "2",
      items: [event("check_in", "15:00"), event("break_out", "17:20")],
    })
    .mockResolvedValueOnce({
      configured: true,
      hasMore: false,
      nextCursor: "3",
      items: [event("break_in", "17:45")],
    });
  async function snapshot(clock: string) {
    const now = Date.parse(at(clock));
    const evidence = await readShiftsBiometricEvidence(
      [7],
      workDate,
      workDate,
      { refresh: true },
    );
    expect(evidence.state).toBe("ready");
    const match = matchShiftAttendance(workDate, [period], evidence.items, [], {
      now,
      biometricComplete: true,
      biometricAvailable: true,
      attendanceAvailable: true,
    });
    const ids = match.assignedPunchIdsByPeriod.get(period.id);
    const punches = evidence.items.filter((item) => ids?.includes(item.id));
    const evaluated = calculatePolicyDay({
      workDate,
      now,
      requiredMinutes: 540,
      periods: [period],
      punches,
    });
    expect(
      evaluated.issues.filter((issue) => issue.kind === "break_issue"),
    ).toEqual([]);
    const attendance = evaluated.periods[0];
    expect(attendance.status).toBe("active");
    return getShiftBreakHistory(
      {
        date: workDate,
        kind: "work",
        label: null,
        calendarCode: null,
        annualLeaveDay: null,
        periods: [{ ...period, attendance } as ShiftPeriodView],
        permissions: [],
        unmatchedPunches: 0,
        biometricLinked: evidence.linkedEmployeeIds.includes("E7"),
        movements: punches,
      },
      {
        attendance: "ready",
        biometric: evidence.state,
        overtime: "restricted",
      },
      now,
    );
  }
  expect(await snapshot("17:30")).toMatchObject({
    status: "out",
    active: true,
    entries: [{ outUtc: at("17:20"), inUtc: null, minutes: 10 }],
  });
  expect(await snapshot("18:15")).toMatchObject({
    status: "back",
    active: false,
    entries: [{ outUtc: at("17:20"), inUtc: at("17:45"), minutes: 25 }],
  });
  expect(read.mock.calls[1][0].afterId).toBe("2");
});
