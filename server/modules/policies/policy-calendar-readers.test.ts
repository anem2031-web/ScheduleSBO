import { beforeEach, describe, expect, it, vi } from "vitest";
import { findWorkerCalendarForDate, findWorkerCalendarInRange } from "../schedules/assignments.repository";
import { dayCalendar } from "../operations/operations.repository";
import { buildWeeklyTemplateValues } from "../schedules/whatsapp-trial";

const mocks = vi.hoisted(() => ({ rows: [] as any[] }));
vi.mock("../../shared/db", () => ({ getDb: async () => ({ select: () => {
  const chain: any = { then: (resolve: any) => Promise.resolve(mocks.rows).then(resolve) };
  for (const method of ["from", "where", "innerJoin"]) chain[method] = () => chain;
  return chain;
} }) }));
beforeEach(() => { mocks.rows = []; });

describe("Operational calendar readers retain history but apply the latest dated decision", () => {
  it("does not block a moved original rest day using its older REST row", async () => {
    mocks.rows = [{ id: 2, dayTypeCode: "WORKDAY_OVERRIDE" }, { id: 1, dayTypeCode: "REST" }];
    expect(await findWorkerCalendarForDate(12, "2026-12-04")).toEqual([{ id: 2, dayTypeCode: "WORKDAY_OVERRIDE" }]);
  });
  it("selects the highest ID for each date rather than the first returned row", async () => {
    const friday = new Date("2026-12-04T00:00:00Z"), saturday = new Date("2026-12-05T00:00:00Z");
    mocks.rows = [{ id: 1, date: friday, dayTypeCode: "REST" }, { id: 3, date: saturday, dayTypeCode: "REST" }, { id: 2, date: friday, dayTypeCode: "WORKDAY_OVERRIDE" }];
    const rows = await findWorkerCalendarInRange(12, "2026-12-04", "2026-12-05");
    expect(rows.find((row) => row.date === friday)?.dayTypeCode).toBe("WORKDAY_OVERRIDE");
    expect(rows).toHaveLength(2);
  });
  it("deduplicates each worker independently in the daily operations report", async () => {
    mocks.rows = [{ id: 1, workerId: 12, code: "REST" }, { id: 2, workerId: 13, code: "REST" }, { id: 3, workerId: 12, code: "WORKDAY_OVERRIDE" }];
    const rows = await dayCalendar("2026-12-04");
    expect(rows).toHaveLength(2);
    expect(rows.find((row) => row.workerId === 12)?.code).toBe("WORKDAY_OVERRIDE");
    expect(rows.find((row) => row.workerId === 13)?.code).toBe("REST");
  });
});

describe("Weekly WhatsApp values follow dated rest policy", () => {
  it("uses the rest weekday effective on each day when the worker card changes during the week", () => {
    const restDayByDate = { "2026-11-29": 0, "2026-11-30": 0, "2026-12-01": 0, "2026-12-02": 5, "2026-12-03": 5, "2026-12-04": 5, "2026-12-05": 5 };
    const result = buildWeeklyTemplateValues({ start: "2026-11-29", end: "2026-12-05", weeklyRestDay: 5, restDayByDate, rows: [] });
    expect(result[1]).toBe("إجازة أسبوعية");
    expect(result[4]).toBe("لم يُحدد الدوام");
    expect(result[16]).toBe("إجازة أسبوعية");
  });
  it("respects an explicit no-fixed-rest entry instead of falling back to the newer usual rest day", () => {
    const result = buildWeeklyTemplateValues({ start: "2026-11-29", end: "2026-12-05", weeklyRestDay: 5, restDayByDate: { "2026-12-04": null }, rows: [{ date: "2026-12-04", from: "16:00", to: "01:00" }] });
    expect(result[16]).toBe("FROM 04:00 PM TO 01:00 AM");
  });
  const input = { start: "2026-11-29", end: "2026-12-05", weeklyRestDay: 0, rows: [{ date: "2026-11-29", from: "07:00", to: "11:00" }] };
  it("retains the legacy conflict check before policy activation", () => {
    expect(() => buildWeeklyTemplateValues(input)).toThrow("متعارضة");
  });
  it("shows work times alongside the rest/overtime label when the policy is active", () => {
    const result = buildWeeklyTemplateValues({ ...input, allowRestWorkDates: ["2026-11-29"] });
    expect(result).toHaveLength(21);
    expect(result[1]).toContain("راحة أسبوعية — عمل إضافي");
    expect(result[1]).toContain("FROM 07:00 AM TO 11:00 AM");
  });
  it("preserves both work periods on a worked rest day", () => {
    const result = buildWeeklyTemplateValues({ ...input, rows: [...input.rows, { date: "2026-11-29", from: "18:00", to: "01:00" }], allowRestWorkDates: ["2026-11-29"] });
    expect(result[1]).toContain("07:00 AM");
    expect(result[2]).toContain("06:00 PM TO 01:00 AM");
  });
  it("lets an approved workday override suppress the usual rest weekday", () => {
    const result = buildWeeklyTemplateValues({ ...input, calendar: [{ date: "2026-11-29", code: "WORKDAY_OVERRIDE", approved: true }] });
    expect(result[1]).toBe("FROM 07:00 AM TO 11:00 AM");
  });
  it("does not permit rest-work mode to bypass an approved annual leave", () => {
    expect(() => buildWeeklyTemplateValues({ ...input, allowRestWorkDates: ["2026-11-29"], leaves: [{ start: "2026-11-29", end: "2026-11-29", kind: "annual" }] })).toThrow("متعارضة");
  });
});
