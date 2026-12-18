import { permits } from "@shared/access-control";
import type { navigationForUser } from "@shared/navigation";

type Items = ReturnType<typeof navigationForUser>;
type ReportKey = "hours" | "today" | "attendance" | "breaks" | "overtime" | "reviews" | "policyReviews" | "policies";

// Group the existing authorized destinations without granting any new routes.
export function supervisorNavigation(
  user: { role: string; permissions?: string[] },
  items: Items,
  location: string,
  search: string,
) {
  if (user.role !== "supervisor" || !items.some(item => item.key === "shifts")) return null;
  const reports: { key: ReportKey; path: string }[] = [];
  if (permits(user.permissions ?? [], "attendance:read")) {
    reports.push({ key: "hours", path: "/shifts?view=reports" });
    reports.push({ key: "today", path: "/dashboard?view=daily" });
  }
  for (const item of items) {
    const { key, path } = item;
    if (key === "attendance" || key === "breaks" || key === "overtime" ||
        key === "reviews" || key === "policyReviews" || key === "policies") {
      reports.push({ key, path });
    }
  }
  const view = new URLSearchParams(search).get("view");
  const current = reports.find(({key, path}) => {
    if (key === "hours") return location === "/shifts" && view === "reports";
    if (key === "today") return location === "/dashboard" && view === "daily";
    return location === path || location.startsWith(path + "/");
  });
  return { reports, current };
}
