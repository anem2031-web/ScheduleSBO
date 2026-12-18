import { beforeEach, expect, it, vi } from "vitest";
import { cachedShiftPunches } from "../attendance/shift-punch-cache";
import { readShiftsBiometricEvidence, listAttendanceForWorkers } from "../attendance/attendance.read-model";
import { evaluateWorkersForRange } from "../policies/policy-evaluation";
import { reportEvidence } from "./attendance-evidence";

vi.mock("../attendance/shift-punch-cache", () => ({ cachedShiftPunches: vi.fn() }));
vi.mock("../attendance/attendance.read-model", () => ({
  listAttendanceForWorkers: vi.fn(),
  readShiftsBiometricEvidence: vi.fn(),
}));
vi.mock("../policies/policy-evaluation", () => ({ evaluateWorkersForRange: vi.fn() }));

const ready = { state: "ready" as const, items: [], linkedEmployeeIds: ["12"] };
const date = "2026-12-18";
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(listAttendanceForWorkers).mockResolvedValue([]);
  vi.mocked(evaluateWorkersForRange).mockResolvedValue(new Map());
  vi.mocked(cachedShiftPunches).mockResolvedValue(ready);
  vi.mocked(readShiftsBiometricEvidence).mockResolvedValue(ready);
});

it("uses fresh synchronized evidence with overnight margins and bypasses it for live reports", async () => {
  await reportEvidence([12], date, date);
  expect(cachedShiftPunches).toHaveBeenCalledWith([12], "2026-12-17", "2026-12-19");
  expect(readShiftsBiometricEvidence).not.toHaveBeenCalled();
  expect(evaluateWorkersForRange).toHaveBeenCalledTimes(1);
  await reportEvidence([12], date, date, true);
  expect(cachedShiftPunches).toHaveBeenCalledTimes(1);
  expect(readShiftsBiometricEvidence).toHaveBeenCalledWith([12], "2026-12-17", "2026-12-19", {refresh: true});
});

it("does not publish attendance totals during a partial scan and retries after a cache error", async () => {
  vi.mocked(cachedShiftPunches).mockResolvedValueOnce({...ready, state:"partial"})
    .mockRejectedValueOnce(new Error("cache unavailable"));
  vi.mocked(readShiftsBiometricEvidence).mockResolvedValueOnce({...ready,state:"partial"});
  expect((await reportEvidence([12], date, date)).source).toBe("partial");
  expect(evaluateWorkersForRange).not.toHaveBeenCalled();
  expect((await reportEvidence([12], date, date)).source).toBe("ready");
  expect(evaluateWorkersForRange).toHaveBeenCalledTimes(1);
});
