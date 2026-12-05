import { describe, expect, it } from "vitest";
import { canExplainPolicies, canManagePolicies, canReadPolicies, canResolvePolicies, requirePolicyExplanation, requirePolicyManagement, requirePolicyResolution, type PolicyActor } from "./policy-access";

const user = (role: PolicyActor["role"], permissions?: string[], accessScope?: PolicyActor["accessScope"]): PolicyActor => ({ id: 1, role, permissions, accessScope });
describe("Policy Center authority boundaries", () => {
  it("lets a supervisor read and explain, without publishing global rules or resolving attendance", () => {
    const supervisor = user("supervisor");
    expect(canReadPolicies(supervisor)).toBe(true);
    expect(canExplainPolicies(supervisor)).toBe(true);
    expect(canManagePolicies(supervisor)).toBe(false);
    expect(canResolvePolicies(supervisor)).toBe(false);
    expect(() => requirePolicyManagement(supervisor)).toThrow();
    expect(() => requirePolicyResolution(supervisor)).toThrow();
  });
  it("respects explicit revoked permissions even on HR accounts", () => {
    expect(canManagePolicies(user("hr_admin", ["schedule:read"]))).toBe(false);
    expect(canResolvePolicies(user("hr_admin", ["schedule:read"]))).toBe(false);
    expect(canReadPolicies(user("hr_admin", []))).toBe(false);
  });
  it("allows scoped HR to resolve scoped cases but not change global policy", () => {
    const hr = user("hr_admin", ["workers:update", "attendance:approve"], { costCenterIds: [2] });
    expect(canManagePolicies(hr)).toBe(false);
    expect(canResolvePolicies(hr)).toBe(true);
  });
  it("does not let modifiers, guards, or workers approve HR decisions even with permission strings", () => {
    for (const role of ["modifier", "guard", "worker"] as const) {
      expect(canResolvePolicies(user(role, ["attendance:approve"]))).toBe(false);
      expect(canManagePolicies(user(role, ["workers:update"]))).toBe(false);
    }
  });
  it("requires supervisor identity for an explanation and keeps HR decisions separate", () => {
    expect(() => requirePolicyExplanation(user("hr_admin"))).toThrow();
    expect(canManagePolicies(user("admin"))).toBe(true);
    expect(canResolvePolicies(user("admin"))).toBe(true);
  });
});
