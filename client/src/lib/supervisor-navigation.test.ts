import { describe, expect, it } from "vitest";
import { navigationForUser } from "@shared/navigation";
import { supervisorNavigation } from "./supervisor-navigation";
import { shiftAccess } from "@/features/shifts/shift-access";

function model(path: string, permissions = ["*"], role = "supervisor") {
  const user = { role, permissions };
  const [location, search = ""] = path.split("?");
  return supervisorNavigation(user, navigationForUser(user), location, search);
}

describe("supervisor navigation", () => {
  it("keeps planning and profiles out of the report selector", () => {
    const workspace = model("/shifts")!;
    expect(workspace.current).toBeUndefined();
    expect(workspace.reports.map(r => r.path)).toEqual([
      "/shifts?view=reports", "/dashboard?view=daily", "/attendance",
      "/breaks", "/overtime", "/requests", "/policy-reviews", "/policies",
    ]);
    for (const report of workspace.reports) {
      expect(model(report.path)?.current).toEqual(report);
    }
    expect(model("/policy-reviews?tab=rest&workerId=12")?.current?.key).toBe("policyReviews");
    expect(model("/shifts?weekStart=2026-12-13&view=reports")?.current?.key).toBe("hours");
  });

  it("respects restricted accounts even on bookmarked routes", () => {
    const restricted = model("/shifts?view=reports", ["schedule:read", "leave:read"])!;
    expect(restricted.current).toBeUndefined();
    expect(restricted.reports.map(r => r.key)).toEqual(["reviews", "policyReviews", "policies"]);
    expect(model("/shifts", ["attendance:read"])).toBeNull();
    expect(model("/attendance", ["schedule:read", "attendance:record"])?.current?.key).toBe("attendance");
  });

  it.each(["admin", "hr_admin", "modifier"])("keeps the %s workspace unchanged", role => {
    expect(model("/shifts", ["*"], role)).toBeNull();
    expect(shiftAccess({ id: 1, role, permissions: ["*"] }).workers).toBe(true);
  });

  it("retains supervisor operations without the profile link", () => {
    expect(shiftAccess({ id: 1, role: "supervisor", permissions: ["*"] })).toMatchObject({
      workers: false, edit: true, copyCreate: true, attendance: true,
      overtime: true, leaves: true, exportReport: true, policyReviews: true,
    });
  });
});
