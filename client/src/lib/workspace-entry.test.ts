import { describe, expect, it } from "vitest";
import { workspaceEntry } from "./workspace-entry";

describe("workspace navigation context", () => {
  it("leaves existing defaults intact without explicit context", () => {
    expect(workspaceEntry("")).toEqual({});
    expect(workspaceEntry("?tab=biometric&search=worker")).toEqual({});
  });
  it("carries worker and exact work date and canonicalizes the scheduling week", () => {
    expect(workspaceEntry("?workerId=27&date=2026-12-01")).toEqual({ workerId: 27, date: "2026-12-01", weekStart: "2026-11-29" });
    expect(workspaceEntry("?workerId=27&weekStart=2026-12-05")).toEqual({ workerId: 27, weekStart: "2026-11-29" });
    expect(workspaceEntry("?workerId=27&weekStart=2026-12-06&date=2026-12-01")).toEqual({ workerId: 27, date: "2026-12-01", weekStart: "2026-12-06" });
    expect(workspaceEntry("?worker=27")).toEqual({ workerId: 27 });
  });
  it("rejects malformed or ambiguous worker identifiers rather than selecting an unintended worker", () => {
    for (const workerId of ["0", "-1", "1.2", "1e2", "NaN", "Infinity", "12x", "9007199254740992", "%2012"])
      expect(workspaceEntry(`?workerId=${workerId}`)).toEqual({});
    expect(workspaceEntry("?workerId=27&workerId=28")).toEqual({});
    expect(workspaceEntry("?workerId=invalid&worker=27")).toEqual({});
  });
  it("accepts only real calendar dates and does not drift dates through timezone conversion", () => {
    for (const date of ["2026-02-30", "2026-13-01", "2026-12-32", "2026-12-01T00:00:00Z", "2026-2-1"])
      expect(workspaceEntry(`?date=${date}&weekStart=${date}`)).toEqual({});
    expect(workspaceEntry("?date=2026-12-01&date=2026-12-02")).toEqual({});
    expect(workspaceEntry("?date=2028-02-29")).toEqual({ date: "2028-02-29", weekStart: "2028-02-27" });
  });
});
