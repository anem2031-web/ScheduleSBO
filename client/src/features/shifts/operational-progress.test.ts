import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import type { ShiftsWorkerView } from "@shared/shifts";
import { Progress } from "./ShiftRoster";
import { ShiftReport } from "./ShiftSummary";

vi.mock("wouter", () => ({ Link: "a" }));
afterEach(() => vi.unstubAllGlobals());

const worker = {
  id: 1,
  employeeId: "QA1",
  name: "عامل تجريبي",
  departmentName: "",
  jobTitleName: "",
  requiredDailyMinutes: 600,
  plannedMinutes: 3780,
  actualMinutes: 2520,
  days: [],
  weekly: {
    mode: "weekly",
    status: "partial",
    targetMinutes: 3780,
    plannedMinutes: 3780,
    plannedExtraMinutes: 0,
    creditedMinutes: 2520,
    actualMinutes: 2520,
    leaveMinutes: 0,
    compensationMinutes: 0,
    remainingMinutes: null,
    extraMinutes: null,
    lateMinutes: 0,
    asOfUtc: "2026-12-18T07:00:00Z",
    operational: {
      attendedDays: 5,
      scheduledDays: 6,
      creditedMinutes: 3120,
      remainingMinutes: 660,
      remainingScheduledMinutes: 660,
      reviewDays: 1,
      partial: false,
    },
  },
} satisfies ShiftsWorkerView;

function render(w: ShiftsWorkerView) {
  vi.stubGlobal("React", React);
  return renderToStaticMarkup(
    React.createElement(Progress, { worker: w, language: "ar" }),
  ).replace(/<[^>]+>/g, "");
}

it("shows the approved-day balance while the separate attendance report is incomplete", () => {
  const progress = render(worker);
  expect(progress).toContain("52:00 / 63:00");
  expect(progress).toContain("5 / 6");
  expect(progress).toContain("11:00");
  expect(progress).toContain("أيام للمراجعة · 1");
  expect(progress).not.toContain("42:00");
  const report = renderToStaticMarkup(
    React.createElement(ShiftReport, {
      workers: [worker],
      weekStart: "2026-12-13",
      overtime: true,
      showRelatedLinks: false,
      canDownload: false,
      actions: { language: "ar", photos: {}, openWorker: vi.fn() },
    }),
  );
  expect(report).toContain("42:00");
  expect(report).not.toContain('href="/attendance"');
  expect(report).not.toContain('href="/overtime"');
  expect(report).not.toContain("52:00");
});

it("labels draft progress without hiding the count or target", () => {
  const draft = structuredClone(worker) as ShiftsWorkerView;
  draft.weekly!.operational!.provisional = true;
  const progress = render(draft);
  expect(progress).toContain("رصيد مبدئي");
  expect(progress).toContain("بانتظار اعتماد الجدول");
  expect(progress).toContain("5 / 6");
  expect(progress).toContain("52:00 / 63:00");
  expect(render(worker)).not.toContain("رصيد مبدئي");
});

it("shows the upcoming schedule separately and avoids inventing zero when loading", () => {
  const value = structuredClone(worker) as ShiftsWorkerView;
  const op = value.weekly!.operational!;
  op.remainingScheduledMinutes = 540;
  expect(render(value)).toContain("باقي الجدول 09:00");
  op.partial = true;
  expect(render(value)).toContain("52:00");
  op.attendedDays = op.creditedMinutes = 0;
  expect(render(value)).toContain("بانتظار بيانات الحضور");
  expect(render(value)).not.toContain("00:00 /");
});
