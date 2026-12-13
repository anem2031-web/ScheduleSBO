import { describe, expect, it } from "vitest";
import { byWorkDate, workerMonth } from "./worker-month";

describe("worker calendar", () => {
  it("uses Sunday as the first day and leaves out-of-month cells empty", () => {
    const march = workerMonth("2026-03-01")!;
    expect(march.cells[0]).toBe("2026-03-01");
    expect(march.cells).toHaveLength(35);
    expect(march.cells[34]).toBeNull();
    const may = workerMonth("2026-05-31")!;
    expect(may.cells).toHaveLength(42);
    expect(may.cells[35]).toBe("2026-05-31");
  });

  it("resolves month boundaries across years and leap days", () => {
    const december = workerMonth("2026-12-31")!;
    expect(december.next).toBe("2027-01-01");
    expect(workerMonth(december.next!)?.previous).toBe("2026-12-01");
    expect(workerMonth("2028-02-13")?.toDate).toBe("2028-02-29");
  });

  it("allows a temporarily empty input without inventing another month", () => {
    expect(workerMonth("")).toBeNull();
    expect(workerMonth("2026-02-29")).toBeNull();
    expect(workerMonth("2026-13-01")).toBeNull();
  });

  it("shows both shifts on their work date without counting transfers, cancellations or another month", () => {
    const evening = { workDate: "2026-12-31", startTime: "17:30", status: "confirmed" };
    const morning = {
      workDate: new Date("2026-12-31T00:00:00Z"),
      startTime: "07:00",
      status: "planned",
    };
    const rows = [
      evening,
      { ...evening, status: "cancelled" },
      morning,
      { ...evening, status: "transferred" },
      { ...evening, workDate: "2027-01-01" },
    ];
    const result = byWorkDate(rows, "2026-12");
    expect(result.size).toBe(1);
    expect(result.get("2026-12-31")).toEqual([morning, evening]);
    expect(rows[0]).toBe(evening);
  });
});
