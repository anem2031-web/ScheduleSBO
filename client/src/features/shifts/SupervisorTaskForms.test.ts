import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { SupervisorTaskForm } from "./SupervisorTaskForms";
import { SupervisorTaskActions, SupervisorTasks } from "./SupervisorTasks";
import type { SupervisorTask } from "./supervisor-tasks-model";

const { mocks } = vi.hoisted(() => {
  const mutation = { useMutation: () => ({}) };
  return {
    mocks: {
      useUtils: () => ({}),
      policies: {
        explain: mutation,
        rest: { evidence: { useQuery: vi.fn(() => ({})) }, decide: mutation },
      },
      schedules: {
        shiftCorrections: { useQuery: () => ({ data: [] }) },
        confirmLateArrival: mutation,
        submitShiftCorrection: mutation,
      },
      overtime: { create: mutation, review: mutation },
    },
  };
});
vi.mock("@/lib/trpc", () => ({ trpc: mocks }));
const locale = vi.hoisted(() => ({ language: "ar" }));
vi.mock("@/lib/i18n", () => ({ useLanguage: () => locale }));
afterEach(() => {
  locale.language = "ar";
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function render(task: unknown, date?: string) {
  vi.stubGlobal("React", React);
  return renderToStaticMarkup(
    React.createElement(SupervisorTaskForm, {
      task: task as SupervisorTask,
      date,
      onBack: vi.fn(),
      onSaved: vi.fn(),
      canCorrect: true,
    }),
  );
}

it("asks for the correct supervisor evidence for attendance, early departure and break issues", () => {
  const explain = (kind: string) => render({ type: "explain", row: { kind } });
  expect(explain("possible_absence")).toContain("هل حضر العامل؟");
  const earlyForm = explain("early");
  expect(earlyForm).toContain("هل استأذن قبل الانصراف؟");
  expect(earlyForm).toContain('value="authorized">نعم');
  expect(earlyForm).toContain('value="unauthorized">لا');
  expect(earlyForm).toContain('value="early_closure">إغلاق مبكر');
  expect(explain("possible_absence")).not.toContain("early_closure");
  const breakForm = explain("break_excess");
  expect(breakForm).toContain("إفادة المشرف");
  expect(breakForm).not.toContain("<select");
  expect(breakForm).not.toContain("خصم");
});

it("uses the existing late-makeup workflow instead of a free-form explanation", () => {
  const form = render({
    type: "explain",
    row: {
      kind: "late",
      makeup: {
        id: 17,
        startTime: "15:00",
        endTime: "01:00",
        excludedMinutes: 30,
        checkInUtc: "2026-12-13T12:30:00Z",
        checkOutUtc: "2026-12-13T22:30:00Z",
      },
    },
  });
  expect(form).toContain("تثبيت التأخير");
  expect(form).toContain("طلب تصحيح الدوام");
  expect(form).not.toContain("إفادة المشرف");
});

it.each([
  ["en", "The full delay was recorded", "Excluded from overtime"],
  ["ur", "پوری تاخیر درج کی گئی", "اوور ٹائم سے خارج"],
])("translates stored late arrival notes in the %s makeup form", (language, note, label) => {
  locale.language = language;
  const original = "تأخير عن البداية المجدولة؛ تجاوز مجموع اليوم السماح، فتسجل المدة كاملة.";
  const html = render({
    type: "explain",
    row: {
      kind: "late",
      note: original,
      makeup: {
        id: 17, startTime: "13:30", endTime: "23:00", excludedMinutes: 2.72,
        checkInUtc: "2026-12-22T10:56:00Z", checkOutUtc: "2026-12-22T20:02:00Z",
      },
    },
  });
  expect(html).toContain(note);
  expect(html).toContain(label);
  expect(html).toContain("2.72");
  expect(html).not.toContain(original);
});

it("prevents approval of an expired rest transfer and delays biometric reads until approval is chosen", () => {
  const form = render({
    type: "rest",
    row: {
      workerId: 30,
      originalDate: "2000-01-01",
      replacementDate: "2000-01-08",
    },
  });
  expect(form).toContain("انتهى تاريخ الراحة البديلة");
  expect(form).toMatch(/<option value="approve" disabled/);
  expect(mocks.policies.rest.evidence.useQuery).toHaveBeenCalledWith(
    { workerId: 30, originalDate: "2000-01-01" },
    expect.objectContaining({ enabled: false }),
  );
});

it("renders the real overtime decision within the drawer and offers a single weekly allocation", () => {
  const row = {
    workerId: 30,
    id: null,
    name: "A",
    employeeId: "1150",
    settlementPart: "weekly",
    minutes: 65,
    status: "pending",
    reviewStatus: "pending",
    history: [],
    canReview: true,
  };
  const task = {
    type: "overtime",
    rows: [
      { ...row, key: "a", workDate: "2026-12-13" },
      { ...row, key: "b", workDate: "2026-12-14" },
    ],
  };
  expect(render(task)).not.toContain("<form");
  const form = render(task, "2026-12-14");
  expect(form).toContain("اختر يوم وفترة الزيادة");
  expect(form).toContain("قبول مبدئي");
  expect(form).toContain("رفض الزيادة");
  expect(form.match(/<form/g)).toHaveLength(1);
  expect(form).not.toContain("اعتماد نهائي");
});

it("does not report an empty queue as complete while loading or when sources fail", () => {
  vi.stubGlobal("React", React);
  const button = (data: Record<string, unknown>) =>
    renderToStaticMarkup(
      React.createElement(SupervisorTasks, {
        tasks: { items: [], sources: { active: true }, ...data } as any,
      }),
    );
  expect(button({ loading: true })).toContain("<b>…</b>");
  expect(button({ partial: true })).toContain("<b>!</b>");
  expect(button({})).toContain("<b>0</b>");
  expect(button({ sources: { active: false } })).toEqual("");
  const day = renderToStaticMarkup(
    React.createElement(SupervisorTaskActions, {
      workerId: 3,
      date: "2026-12-13",
      tasks: {
        sources: { active: true },
        items: [
          { workerId: 5, dates: ["2026-12-13"] },
          { workerId: 3, dates: ["2026-12-14"] },
        ],
      } as any,
    }),
  );
  expect(day).toEqual("");
});
