import { expect, it } from "vitest";
import { groupNavigation, navigationForUser } from "@shared/navigation";
it("keeps every allowed page in exactly one nonempty section", () => {
  for (const role of ["admin", "hr_admin"]) {
    for (const permissions of [
      [],
      ["workers:read", "attendance:read"],
      ["schedule:read", "schedule:approve"],
    ]) {
      const items = navigationForUser({ role, permissions });
      const groups = groupNavigation(items);
      expect(groups.every((g) => g.items.length > 0)).toBe(true);
      expect(groups.flatMap((g) => g.items.map((i) => i.key)).sort()).toEqual(
        items.map((i) => i.key).sort(),
      );
      if (role === "admin") expect(groups).toHaveLength(6);
    }
  }
});
it("limits HR shortcuts to the assigned scope", () => {
  const groups = groupNavigation(
    navigationForUser({
      role: "hr_admin",
      permissions: ["schedule:read", "schedule:approve"],
      accessScope: { costCenterIds: [1] },
    }),
  );
  expect(groups.flatMap((g) => g.items.map((i) => i.key))).toEqual([
    "today",
    "schedule",
    "shifts",
    "policyReviews",
    "policies",
  ]);
});
