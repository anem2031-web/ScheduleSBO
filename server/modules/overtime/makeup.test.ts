import { it, expect } from "vitest";
import { calculatePolicyDay } from "../policies/policy-engine";
import { settleWeek } from "./malqa-week";
import { eligibleOverrun } from "./overtime.rules";
import { settlementEvidence } from "./actual-settlement";
import type { PolicyDayEvaluation } from "../policies/policy-evaluation";

it("does not pay late makeup as daily OT or let it complete the 63 hours", () => {
  const workDate = "2026-12-14";
  const checkIn = new Date("2026-12-14T15:30:00+03:00");
  const checkOut = new Date("2026-12-15T01:30:00+03:00");
  const result = calculatePolicyDay({
    workDate,
    requiredMinutes: 600,
    periods: [{ id: 1, startTime: "15:00", endTime: "01:00", breakMinutes: 0 }],
    punches: [
      { id: "1", eventType: "check_in", eventTimeUtc: checkIn.toISOString() },
      { id: "2", eventType: "check_out", eventTimeUtc: checkOut.toISOString() },
    ],
  });
  expect(result).toMatchObject({
    actualMinutes: 570,
    lateMinutes: 30,
    overtimeMinutes: 0,
  });
  expect(
    settlementEvidence({ result } as PolicyDayEvaluation, 1),
  ).toMatchObject({ overrun: 0, planned: 0 });
  const period = result.periods[0];
  expect(
    settleWeek(
      [
        { card: 600, worked: 53 * 60 },
        { card: 600, worked: period.actualMinutes! + period.paidBreakMinutes },
      ],
      0,
    ),
  ).toMatchObject({ total: 3750, extra: 0, deficit: 30 });
  expect(eligibleOverrun(checkIn, checkOut, workDate, "15:00", "01:00")).toBe(
    0,
  );
  expect(
    eligibleOverrun(
      checkIn,
      new Date(+checkOut + 30 * 60000),
      workDate,
      "15:00",
      "01:00",
    ),
  ).toBe(30);
});
