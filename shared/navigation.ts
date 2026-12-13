import { permits } from "./access-control";
const attendancePermissions = ["attendance:read", "attendance:record", "attendance:correct", "attendance:approve"];
export const biometricAttendancePath = "/attendance?tab=biometric";
export function isBiometricAttendanceSearch(search: string) {
  return new URLSearchParams(search).get("tab") === "biometric";
}
/** Primary tasks, shared by the sidebar and its regression tests. */
export const primaryNavigation = [
  {
    key: "today",
    label: "اليوم",
    path: "/dashboard",
    roles: [
      "admin",
      "hr_admin",
      "supervisor",
      "guard",
      "worker",
      "financial_reviewer",
      "finance",
      "accounting_head",
      "modifier",
    ],
  },
  {
    key: "workers",
    label: "العمال",
    path: "/workers",
    roles: ["admin", "hr_admin", "supervisor"],
  },
  {
    key: "attendance",
    label: "الحضور والانصراف",
    path: "/attendance",
    roles: ["admin", "hr_admin", "supervisor", "guard", "modifier"],
  },
  {
    key: "biometricAttendance",
    label: "حركات البصمة",
    path: biometricAttendancePath,
    roles: ["admin"],
  },
  {
    key: "schedule",
    label: "الجدول الأسبوعي",
    path: "/schedules",
    roles: ["admin", "hr_admin", "supervisor", "modifier"],
  },
  {
    key: "shifts",
    label: "شفتات",
    path: "/shifts",
    roles: ["admin", "hr_admin", "supervisor", "modifier"],
  },
  {
    key: "breaks",
    label: "الاستراحات",
    path: "/breaks",
    roles: ["admin", "hr_admin", "supervisor", "modifier"],
  },
  {
    key: "whatsappDelivery",
    label: "متابعة رسائل واتساب",
    path: "/whatsapp-delivery",
    roles: ["admin", "hr_admin"],
  },
  {
    key: "overtime",
    label: "العمل الإضافي",
    path: "/overtime",
    roles: ["admin", "hr_admin", "supervisor", "modifier"],
  },
  {
    key: "reviews",
    label: "المراجعات والاعتمادات",
    path: "/requests",
    roles: ["admin", "hr_admin", "supervisor", "modifier"],
  },
  {
    key: "policyReviews",
    label: "تحتاج إلى تفسيرك",
    path: "/policy-reviews",
    roles: ["admin", "hr_admin", "supervisor", "modifier"],
  },
  {
    key: "policies",
    label: "مركز السياسات",
    path: "/policies",
    roles: ["admin", "hr_admin", "supervisor", "modifier"],
  },
  {
    key: "setup",
    label: "التهيئة",
    path: "/settings",
    roles: ["admin", "hr_admin"],
  },
] as const;
export function navigationForRole(role: string) {
  return primaryNavigation.filter((item) =>
    (item.roles as readonly string[]).includes(role),
  );
}
export function navigationForUser(user: { role: string; permissions?: string[]; accessScope?: { costCenterIds: number[] } | null }) {
  const candidates = primaryNavigation.filter((item) =>
    (item.roles as readonly string[]).includes(user.role) ||
    (item.key === "overtime" && user.permissions !== undefined && permits(user.permissions, "overtime:read")) ||
    (item.key === "attendance" && user.permissions !== undefined
      && attendancePermissions.some(code => permits(user.permissions ?? [], code))),
  );
  if (user.role === "admin" || user.permissions === undefined) return candidates;
  const any = (...codes: string[]) => codes.some(code => permits(user.permissions ?? [], code));
  return candidates.filter(item => {
    switch (item.key) {
      case "today": return true;
      case "workers": return any("workers:read");
      case "attendance": return any(...attendancePermissions);
      case "biometricAttendance": return false;
      case "schedule": return any("schedule:read");
      case "breaks": return any("attendance:read","attendance:approve");
      case "shifts": return any("schedule:read");
      case "whatsappDelivery": return user.role === "hr_admin" && user.accessScope == null && any("schedule:approve");
      case "overtime": return any("overtime:read");
      case "reviews": return any("attendance:read", "attendance:approve", "leave:read");
      case "policyReviews":
      case "policies": return any("schedule:read", "settings:read", "attendance:read", "attendance:approve");
      case "setup": return any("org_structure:read", "users:read", "workers:create");
    }
  });
}
export const managementSections = [
 ["today"],["workers"],["schedule","shifts","whatsappDelivery"],
 ["attendance","biometricAttendance","breaks","overtime"],
 ["reviews","policyReviews"],["setup","policies"]
] as const;
export function groupNavigation(items:ReturnType<typeof navigationForUser>){
 return managementSections.map((keys,index)=>({index,items:keys.flatMap(key=>items.filter(item=>item.key===key))})).filter(group=>group.items.length);
}
export function isNavigationActive(currentPath: string, target: string) {
  const [path, search = ""] = currentPath.split("#")[0].split("?");
  const biometric = path === "/attendance" && isBiometricAttendanceSearch(search);
  if (target === biometricAttendancePath) return biometric;
  if (target === "/attendance") return path === "/attendance" && !biometric;
  if (target === "/dashboard")
    return (
      path === "/dashboard" ||
      path.endsWith("-dashboard") ||
      path === "/payroll" ||
      path === "/reports"
    );
  if (target === "/workers" && path === "/worker-hub") return true;
  return path === target || path.startsWith(`${target}/`);
}
