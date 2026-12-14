import { it, expect } from "vitest";
import {
  describeDay,
  reportRange,
  attendanceReport,
} from "./attendance-report";
import type { PolicyDayEvaluation } from "../policies/policy-evaluation";
it("uses Sunday through Saturday and calendar months", () => {
  expect(reportRange("2026-12-31", "week")).toEqual({
    from: "2026-12-27",
    to: "2027-01-02",
  });
  expect(reportRange("2024-02-15", "month").to).toBe("2024-02-29");
  expect(() => reportRange("2026-02-29", "today")).toThrow();
});
it("only counts confirmed absences without conflicting evidence", () => {
  const day = {
    input: { punches: [] },
    result: { periods: [], missingAttendance: true },
  } as unknown as PolicyDayEvaluation;
  expect(describeDay(day).status).not.toBe("absent");
  day.officialAbsent = true;
  expect(describeDay(day).status).toBe("absent");
  day.input.punches.push({
    id: "1",
    eventType: "check_in",
    eventTimeUtc: "2026-12-14T05:00:00Z",
  });
  expect(describeDay(day).status).toBe("conflict");
  day.officialAbsent = false;
  expect(describeDay(day).status).toBe("present");
});
it("denies accounts without attendance access", async () => {
  await expect(
    attendanceReport(
      { id: 1, role: "worker", permissions: [] },
      "2026-12-14",
      "month",
    ),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
});
