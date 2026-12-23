import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import PolicyReviews from "./PolicyReviews";
import { policyNote } from "@/lib/policy-note";

const locale = vi.hoisted(() => ({ language: "ar" }));
const review = vi.hoisted(() => ({
  id: "test-case", workerId: 7, employeeId: "1000", workDate: "2026-12-22",
  name: "الاسم العربي", nameEn: "Worker Name", nameUr: "کارکن کا نام",
  kind: "missing_punch", minutes: 0, status: "withdrawn",
  note: "بصمة الدخول أو الخروج ناقصة؛ يبقى حساب ساعات الحالة معلقًا حتى تصحيح الشؤون الإدارية.",
}));
vi.mock("@/lib/i18n", () => ({ useLanguage: () => locale }));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: { role: "supervisor", permissions: ["attendance:read"] } }),
}));
vi.mock("wouter", () => ({
  useLocation: () => ["/policy-reviews", vi.fn()],
  useSearch: () => "workerId=7&tab=cases&fromDate=2026-12-22&toDate=2026-12-22",
}));
vi.mock("@/components/DashboardLayout", () => ({
  DashboardLayout: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    useUtils: () => ({}),
    policies: {
      reviews: { useQuery: () => ({ data: { ready: true, canExplain: true, items: [review] } }) },
      history: { useQuery: () => ({}) },
      explain: { useMutation: () => ({}) },
      resolve: { useMutation: () => ({}) },
    },
  },
}));

afterEach(() => vi.unstubAllGlobals());

it.each([
  ["en", review.nameEn, "A check-in or check-out is missing"],
  ["ur", review.nameUr, "آمد یا روانگی کی انٹری غائب ہے"],
  ["ar", review.name, review.note],
])("renders the %s card name in both the filter and case, with the matching note", (language, name, note) => {
  vi.stubGlobal("React", React);
  locale.language = language;
  const html = renderToStaticMarkup(React.createElement(PolicyReviews));
  expect(html.split(name).length - 1).toBeGreaterThanOrEqual(2);
  expect(html).toContain(note);
  if (language !== "ar") {
    expect(html).not.toContain(review.name);
    expect(html).not.toContain(review.note);
  }
});

it("translates grouped findings without splitting sentences or losing unknown text", () => {
  const raw = review.note + "؛ أوقات الاستراحة متعارضة وتحتاج مراجعة.؛ case #7";
  expect(policyNote(raw, "ar")).toBe(raw);
  expect(policyNote(raw, "en")).toContain("record. Break times conflict and need review. case #7");
  expect(policyNote(raw, "ur")).toContain("وقفے کے اوقات");
});
