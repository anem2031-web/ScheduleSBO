import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { DashboardLayout } from "./DashboardLayout";

const view = vi.hoisted(() => ({ path: "/shifts", search: "", language: "ar", mobile: false }));
vi.mock("wouter", () => ({
  useLocation: () => [view.path, vi.fn()],
  useSearch: () => view.search,
}));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: { role: "supervisor", name: "QA", permissions: ["*"] } }),
}));
vi.mock("@/hooks/useMobile", () => ({ useIsMobile: () => view.mobile }));
vi.mock("@/lib/i18n", () => ({ useLanguage: () => ({ language: view.language }) }));
vi.mock("./ManagementNav", () => ({}));
vi.mock("./ManagementQueue", () => ({ ManagementProvider: ({ children }: React.PropsWithChildren) => children }));
vi.mock("./LanguageSwitcher", () => ({ LanguageSwitcher: () => null }));
vi.mock("@/features/auth/components/AccountDialog", () => ({}));
vi.mock("./ui/popover", () => ({
  Popover: ({ children }: React.PropsWithChildren) => children,
  PopoverTrigger: ({ children }: React.PropsWithChildren) => children,
  PopoverContent: ({ children }: React.PropsWithChildren) =>
    React.createElement("aside", { "data-account": true }, children),
}));
afterEach(() => vi.unstubAllGlobals());

it.each([
  ["ar", "شفتات", "التقارير", "تغيير كلمة المرور", "تسجيل الخروج", "الاستراحات"],
  ["en", "Shifts", "Reports", "Change password", "Sign out", "Breaks"],
  ["ur", "شفٹیں", "رپورٹس", "پاس ورڈ تبدیل کریں", "سائن آؤٹ", "وقفے"],
])("renders two primary destinations and an account-only menu in %s", (language, shifts, reports, password, logout, breaks) => {
  vi.stubGlobal("React", React);
  view.language = language;
  for (const mobile of [false, true]) {
    view.mobile = mobile;
    for (const path of ["/shifts", "/breaks"]) {
      view.path = path;
      const html = renderToStaticMarkup(React.createElement(DashboardLayout, { children: "QA" }));
      const nav = html.match(/<nav .*?<\/nav>/s)?.[0] ?? "";
      expect(nav.match(/<button/g)).toHaveLength(2);
      expect(nav.replace(/<[^>]+>/g, "")).toBe(shifts + reports);
      const active = nav.match(/<button aria-current="page".*?<\/button>/s)?.[0] ?? "";
      expect(active.replace(/<[^>]+>/g, "")).toBe(path === "/shifts" ? shifts : reports);
      const account = html.match(/<aside .*?<\/aside>/s)?.[0] ?? "";
      expect(account).toContain(password);
      expect(account).toContain(logout);
      expect(account).not.toContain("href=");
      if (path === "/breaks") {
        expect(html).toContain(breaks + "</option>");
        expect(html).not.toContain('value="/workers"');
      } else {
        expect(html).not.toContain("<option");
      }
    }
  }
});
