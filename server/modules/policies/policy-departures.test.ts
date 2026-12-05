import { describe, expect, it } from "vitest";
import { permissionCoversDeparture } from "./policy-departures";

describe("departure permission coverage", () => {
  it("authorizes a fully covered observed departure", () => {
    expect(permissionCoversDeparture("21:00", "23:00", "21:30", "23:00")).toBe(true);
  });
  it("does not extend a short permission to the whole early departure", () => {
    expect(permissionCoversDeparture("21:00", "21:15", "21:00", "23:00")).toBe(false);
  });
  it("compares overnight departures within the operational day", () => {
    expect(permissionCoversDeparture("23:00", "01:00", "00:10", "01:00")).toBe(true);
    expect(permissionCoversDeparture("00:10", "00:30", "23:50", "01:00")).toBe(false);
  });
});
