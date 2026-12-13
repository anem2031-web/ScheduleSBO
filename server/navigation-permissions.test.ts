import { describe, expect, it } from "vitest";
import { biometricAttendancePath, isNavigationActive, navigationForUser } from "../shared/navigation";
describe("Navigation uses account grants", () => {
  it("retains all admin tasks, including the existing attendance biometric tab", () => {
    expect(navigationForUser({ role: "admin", permissions: ["*"] }).map(item => item.key))
      .toEqual(["today", "workers", "attendance", "biometricAttendance", "schedule", "shifts", "breaks", "whatsappDelivery", "overtime", "reviews", "policyReviews", "policies", "setup"]);
    expect(isNavigationActive(biometricAttendancePath, biometricAttendancePath)).toBe(true);
    expect(isNavigationActive(biometricAttendancePath, "/dashboard")).toBe(false);
    expect(isNavigationActive("/attendance", "/dashboard")).toBe(false);
    expect(isNavigationActive("/attendance", "/attendance")).toBe(true);
    expect(isNavigationActive(biometricAttendancePath, "/attendance")).toBe(false);
    expect(navigationForUser({ role: "hr_admin", permissions: ["*"] }).some(item => item.key === "biometricAttendance")).toBe(false);
  });
  it("hides task links after revoking all HR permissions", () => expect(navigationForUser({ role: "hr_admin", permissions: [] }).map(item => item.key)).toEqual(["today"]));
  it("allows independent absence review without schedule access", () => expect(navigationForUser({ role: "hr_admin", permissions: ["leave:read"] }).map(item => item.key)).toEqual(["today", "reviews"]));
  it("routes overtime-only readers to the independent overtime page", () => expect(navigationForUser({ role: "hr_admin", permissions: ["overtime:read"] }).map(item => item.path)).toEqual(["/dashboard", "/overtime"]));
  it("honors an explicit overtime grant independently of the role template", () => expect(navigationForUser({ role: "financial_reviewer", permissions: ["overtime:read"] }).map(item => item.key)).toEqual(["today", "overtime"]));
  it("preserves worker self-service without links to all workers", () => expect(navigationForUser({ role: "worker", permissions: ["workers:read:self"] }).map(item => item.key)).toEqual(["today"]));
  it("requires explicit read grants for policy and explanation pages within permitted roles", () => {
    for (const role of ["hr_admin", "supervisor", "modifier"]) {
      const visible = navigationForUser({
        role,
        permissions: ["schedule:read"],
      });
      expect(visible.some((item) => item.path === "/policies")).toBe(true);
      expect(visible.some((item) => item.path === "/policy-reviews")).toBe(
        true,
      );
      expect(
        navigationForUser({ role, permissions: [] }).some((item) =>
          ["policies", "policyReviews"].includes(item.key),
        ),
      ).toBe(false);
    }
    for (const role of ["worker", "guard", "financial_reviewer"]) {
      expect(
        navigationForUser({
          role,
          permissions: ["schedule:read", "attendance:read"],
        }).some((item) => ["policies", "policyReviews"].includes(item.key)),
      ).toBe(false);
    }
    expect(isNavigationActive("/policy-reviews", "/policies")).toBe(false);
    expect(isNavigationActive("/policies", "/policy-reviews")).toBe(false);
  });
  it("uses the existing schedule grant and role scope for the independent shifts page", () => {
    for (const role of ["hr_admin", "supervisor", "modifier"]) {
      const withSchedule = navigationForUser({ role, permissions: ["schedule:read"] });
      expect(withSchedule.some(item => item.key === "shifts" && item.path === "/shifts")).toBe(true);
      expect(withSchedule.some(item => item.key === "schedule" && item.path === "/schedules")).toBe(true);
      expect(navigationForUser({ role, permissions: ["attendance:read", "overtime:read"] }).some(item => item.key === "shifts")).toBe(false);
    }
    expect(navigationForUser({ role: "worker", permissions: ["schedule:read:self"] }).some(item => item.key === "shifts")).toBe(false);
    expect(navigationForUser({ role: "guard", permissions: ["attendance:record"] }).some(item => item.key === "shifts")).toBe(false);
  });
  it("limits the break report to attendance oversight roles",()=>{
    expect(navigationForUser({role:"supervisor",permissions:["attendance:read"]}).some(item=>item.key==="breaks")).toBe(true);
    for(const role of ["worker","guard","supervisor"] as const)
      expect(navigationForUser({role,permissions:["schedule:read"]}).some(item=>item.key==="breaks")).toBe(false);
  });
  it("keeps shifts navigation distinct from schedules, attendance and biometric movements", () => {
    expect(isNavigationActive("/shifts", "/shifts")).toBe(true);
    expect(isNavigationActive("/shifts?weekStart=2026-11-29", "/shifts")).toBe(true);
    for (const path of ["/dashboard", "/schedules", "/attendance", biometricAttendancePath]) {
      expect(isNavigationActive(path, "/shifts")).toBe(false);
      expect(isNavigationActive("/shifts", path)).toBe(false);
    }
  });
  it("shows attendance according to existing account permissions and hides it when those grants are revoked", () => {
    const visible = (role: string, permissions: string[]) =>
      navigationForUser({ role, permissions }).some(item => item.key === "attendance");
    expect(visible("guard", ["attendance:record"])).toBe(true);
    expect(visible("modifier", ["attendance:correct"])).toBe(true);
    expect(visible("financial_reviewer", ["attendance:read"])).toBe(true);
    expect(visible("hr_admin", [])).toBe(false);
    expect(visible("worker", ["attendance:read:self"])).toBe(false);
    expect(isNavigationActive("/attendance?tab=today", "/attendance")).toBe(true);
    expect(isNavigationActive("/attendance?tab=biometric", "/attendance")).toBe(false);
  });
});
