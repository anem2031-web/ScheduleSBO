import { z } from "zod";
import { shiftBounds } from "../shifts/shift-attendance.rules";
import type { PolicySimulationInput } from "./policy-engine";

const manual = z.object({
  source: z.literal("approved_manual_attendance"),
  attendanceId: z.number().int().positive(),
  workerId: z.number().int().positive(),
  workDate: z.string(),
  assignmentId: z.number().int().positive(),
  checkInUtc: z.string().datetime(),
  checkOutUtc: z.string().datetime().nullable(),
  breakOutUtc: z.string().datetime(),
  breakInUtc: z.string().datetime(),
  awaitDeviceCheckout: z.boolean(),
});

// Only the approval audit payload can supply a manual interval. Never parse notes
// as evidence or write anything to the device feed or its cache.
export function withManualAttendance(
  input: PolicySimulationInput,
  workerId: number,
  approval: unknown,
): PolicySimulationInput {
  const parsed = manual.safeParse(approval);
  if (!parsed.success || input.periods.length !== 1 || input.records?.length !== 1)
    return input;
  const a = parsed.data, row = input.records[0], shift = input.periods[0];
  if (!row.policyCorrected || a.attendanceId !== row.id || workerId !== a.workerId ||
      a.assignmentId !== shift.id || input.workDate !== a.workDate ||
      !row.checkInTime || +new Date(row.checkInTime) !== Date.parse(a.checkInUtc) ||
      (row.checkOutTime ? +new Date(row.checkOutTime) : null) !==
        (a.checkOutUtc ? Date.parse(a.checkOutUtc) : null)) return input;
  const bounds = shiftBounds(input.workDate, shift);
  const start = Date.parse(a.breakOutUtc), end = Date.parse(a.breakInUtc);
  const now = input.now ?? Date.now();
  if (start < bounds.start || end > bounds.end || end > now || end <= start ||
      start < Date.parse(a.checkInUtc) || (a.checkOutUtc && end > Date.parse(a.checkOutUtc)))
    return input;

  let records = input.records;
  const exits = input.punches.filter(p => p.eventType === "check_out");
  if (a.awaitDeviceCheckout && !row.checkOutTime && input.biometricComplete &&
      input.biometricAvailable && exits.length === 1 && !input.reviewPeriodIds?.includes(shift.id)) {
    const t = Date.parse(exits[0].eventTimeUtc);
    if (t >= end && t <= now && t <= bounds.end + 120 * 60_000)
      records = [{ ...row, checkOutTime: exits[0].eventTimeUtc }];
  }
  // A late device break must never be counted twice or silently paired with a manual one.
  if (input.punches.some(p => p.eventType.startsWith("break_")))
    return { ...input, records };
  const punches = [
    ...input.punches,
    { id: `manual:${row.id}:out`, eventType: "break_out" as const, eventTimeUtc: a.breakOutUtc },
    { id: `manual:${row.id}:in`, eventType: "break_in" as const, eventTimeUtc: a.breakInUtc },
  ].sort((x, y) => Date.parse(x.eventTimeUtc) - Date.parse(y.eventTimeUtc));
  return { ...input, records, punches };
}
