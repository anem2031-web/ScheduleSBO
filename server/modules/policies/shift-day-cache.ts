import { createHash } from "node:crypto";
import { shiftBounds } from "../shifts/shift-attendance.rules";
import {
  calculatePolicyDay,
  type PolicyDayResult,
  type PolicySimulationInput,
} from "./policy-engine";

// Reuse only the pure day calculation. Access, calendar, approvals, cross-day
// attribution and live weekly elapsed time are always evaluated on fresh inputs.
const days = new Map<string, { hash: string; value: PolicyDayResult }>();

export function calculateShiftDay(
  workerId: number,
  input: PolicySimulationInput,
) {
  const { now, ...evidence } = input;
  if (now == null) return calculatePolicyDay(input);
  // Crossing a shift boundary or a future-dated punch changes the result
  // even if the database rows themselves have not changed.
  const phases = input.periods.map((p) => {
    const { start, end } = shiftBounds(input.workDate, p);
    return now < start ? 0 : now < end ? 1 : 2;
  });
  const future =
    input.punches.some((p) => Date.parse(p.eventTimeUtc) > now) ||
    input.records?.some((r) =>
      [r.checkInTime, r.checkOutTime].some((t) => t && +new Date(t) > now),
    );
  if (future) return calculatePolicyDay(input);
  const key = workerId + ":" + input.workDate;
  const hash = createHash("sha256")
    .update(JSON.stringify([evidence, phases]))
    .digest("hex");
  const cached = days.get(key);
  // Consumers annotate conflicts on the result. Never let those edits leak
  // into the next request, another roster or the approval engine.
  if (cached?.hash === hash) return structuredClone(cached.value);
  const value = calculatePolicyDay(input);
  if (days.size >= 2000) days.delete(days.keys().next().value!);
  days.set(key, { hash, value: structuredClone(value) });
  return value;
}
