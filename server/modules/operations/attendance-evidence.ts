import { addCalendarDays } from "../../../shared/weekly-schedule";
import { listAttendanceForWorkers, readShiftsBiometricEvidence } from "../attendance/attendance.read-model";
import { cachedShiftPunches } from "../attendance/shift-punch-cache";
import { evaluateWorkersForRange, type PolicyDayEvaluation } from "../policies/policy-evaluation";

export async function reportEvidence(ids: number[], from: string, to: string, live = false) {
  const empty = new Map<number, Map<string, PolicyDayEvaluation>>();
  if (!ids.length) return { source: "ready" as const, data: empty };
  const start = addCalendarDays(from, -1), end = addCalendarDays(to, 1);
  const cached = live ? null : await cachedShiftPunches(ids, start, end).catch(() => null);
  const biometric = cached?.state === "ready" ? cached :
    await readShiftsBiometricEvidence(ids, start, end, {refresh: true});
  if (biometric.state === "partial") return { source: biometric.state, data: empty };
  const records = await listAttendanceForWorkers(ids, start, end);
  const data = await evaluateWorkersForRange(ids, from, to, Date.now(), undefined, {
    records, biometric, attendanceAvailable: true,
  });
  return { source: biometric.state, data };
}
