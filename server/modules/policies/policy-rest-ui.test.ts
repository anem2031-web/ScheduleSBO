import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorkerRestMoves } from "@/components/policies/WorkerRestMoves";
import { PolicyRestReviews } from "@/components/policies/PolicyRestReviews";

const view = vi.hoisted(() => ({
  role: "supervisor",
  language: "ar",
  rows: [] as Record<string, unknown>[],
}));

vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({
    user: {
      role: view.role,
      permissions: ["schedule:read", "schedule:update"],
    },
  }),
}));
vi.mock("@/lib/i18n", () => ({
  useLanguage: () => ({ language: view.language }),
}));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    useUtils: () => ({}),
    policies: {
      rest: {
        list: {
          useQuery: () => ({
            data: { ready: true, canRequest: true, items: view.rows },
          }),
        },
        request: { useMutation: () => ({}) },
        evidence: {
          useQuery: () => ({
            data: {
              state: "incomplete",
              entries: 1,
              exits: 0,
              checkedAt: "2026-12-12T10:00:00Z",
            },
          }),
        },
        decide: { useMutation: () => ({}) },
      },
    },
  },
}));

// Render the dialog contents inline so the server renderer can check the form.
vi.mock("@/components/ui/dialog", async (importOriginal) => {
  const inline = ({ children }: React.PropsWithChildren) => children;
  return {
    ...(await importOriginal<typeof import("@/components/ui/dialog")>()),
    Dialog: inline,
    DialogContent: inline,
    DialogDescription: inline,
    DialogFooter: inline,
    DialogHeader: inline,
    DialogTitle: inline,
  };
});
const worker = () =>
  renderToStaticMarkup(React.createElement(WorkerRestMoves, { workerId: 12 }));
const reviews = () =>
  renderToStaticMarkup(
    React.createElement(PolicyRestReviews, {
      fromDate: "2026-12-06",
      toDate: "2026-12-12",
    }),
  );
beforeEach(() => {
  // Vitest uses the classic JSX transform without the application's Vite React plugin.
  vi.stubGlobal("React", React);
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-12T10:00:00Z"));
  view.role = "supervisor";
  view.language = "ar";
  view.rows = [];
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("Weekly rest approval controls", () => {
  it("keeps the original week bound and allows later weeks as a destination", () => {
    const html = worker();
    expect(html).toContain("أوافق وأرسل للشؤون الإدارية");
    expect(html.match(/<input[^>]*id="rest-original-12"[^>]*>/)?.[0]).toContain(
      'max="2026-12-12"',
    );
    const date = html.match(/<input[^>]*id="rest-replacement-12"[^>]*>/)?.[0];
    expect(date).toContain('min="2026-12-12"');
    expect(date).not.toContain("max=");
  });
  it("routes a day already underway to review even inside the current week", () => {
    view.role = "admin";
    expect(worker()).toContain("إرسال للمشرف");
    expect(worker()).not.toContain("أوافق وأرسل للشؤون الإدارية");
    vi.setSystemTime(new Date("2026-12-09T10:00:00Z"));
    expect(worker()).toContain("إرسال للمشرف");
    expect(worker()).toContain("حركات الحضور غير مكتملة");
    expect(worker()).toContain("تحديث البصمات");
    expect(worker()).not.toContain("تنفيذ النقل");
  });
  it.each([
    ["en", "Approve and send to administration"],
    ["ur", "منظور کر کے انتظامیہ کو بھیجیں"],
  ])("renders the one-step action in %s", (language, label) => {
    view.language = language;
    expect(worker()).toContain(label);
  });
  it("separates the two queues and limits action buttons to the current reviewer", () => {
    const base = {
      status: "pending",
      workerId: 12,
      employeeId: "0012",
      name: "عامل",
      requestedAt: new Date(),
      originalDate: "2026-12-12",
      replacementDate: "2027-02-03",
      reason: "نقل الراحة",
    };
    view.rows = [
      { ...base, id: "a", stage: "supervisor", canReview: true },
      { ...base, id: "b", stage: "administration", canReview: false },
    ];
    const html = reviews();
    expect(html).toContain("بانتظار موافقة المشرف");
    expect(html).toContain("بانتظار الشؤون الإدارية");
    expect(html).toContain("تحتاج مراجعة البصمات");
    expect(html).toContain("مراجعة للموافقة");
    expect(html).not.toContain("اعتماد النقل");
    view.rows[0].canReview = false;
    view.rows[1].canReview = true;
    expect(reviews()).toContain("اعتماد النقل");
    expect(reviews()).not.toContain("مراجعة للموافقة");
  });
});
