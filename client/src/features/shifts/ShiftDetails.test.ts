import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { ShiftDetails } from "./ShiftDetails";
import type { ShiftPeriodView } from "@shared/shifts";

const { query } = vi.hoisted(() => ({
  query: vi.fn(() => ({ data: [] as unknown[] })),
}));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    useUtils: () => ({}),
    schedules: {
      shiftCorrections: { useQuery: query },
      submitShiftCorrection: { useMutation: () => ({}) },
    },
  },
}));
vi.mock("wouter", () => ({ Link: "a" }));
afterEach(() => {
  vi.unstubAllGlobals();
  query.mockClear();
});

function render(supervisorId?: number, checkedIn = true, attendance = true) {
  vi.stubGlobal("React", React);
  const period: ShiftPeriodView = {
    id: 11,
    supervisorId: 20,
    supervisorName: "A",
    startTime: "15:00",
    endTime: "01:00",
    plannedMinutes: 600,
    breakMinutes: 30,
    status: "confirmed",
    overtime: [],
    costCenterId: null,
    locationId: null,
    departmentId: null,
    jobTitleId: null,
    costCenter: "",
    locationName: "",
    departmentName: "",
    jobTitleName: null,
    attendance: {
      source: "biometric",
      status: checkedIn ? "active" : "scheduled",
      checkInUtc: checkedIn ? "2026-12-06T12:30:00Z" : null,
      checkOutUtc: null,
      actualMinutes: null,
      lateMinutes: checkedIn ? 30 : null,
      earlyMinutes: null,
      extraMinutes: null,
      issues: [],
    },
  };
  return renderToStaticMarkup(
    React.createElement(ShiftDetails, {
      worker: {
        id: 33,
        name: "A",
        employeeId: "33",
        departmentName: "",
        jobTitleName: "",
        requiredDailyMinutes: 600,
        plannedMinutes: 600,
        actualMinutes: null,
        days: [],
      },
      day: {
        date: "2026-12-06",
        kind: "work",
        label: null,
        calendarCode: null,
        annualLeaveDay: null,
        periods: [period, { ...period, id: 12 }],
        permissions: [],
        unmatchedPunches: 0,
      },
      selectedPeriodId: 11,
      language: "ar",
      overtimeUnavailable: false,
      onClose: () => {},
      access: {
        correctionSupervisorId: supervisorId,
        attendance,
        overtime: false,
        workers: false,
        leaves: false,
        scheduleEdit: true,
      },
    }),
  );
}

it("shows a single collapsed action for the selected shift without form fields", () => {
  const html = render(20);
  expect(html.match(/طلب تعديل بعد البصمة/g)).toHaveLength(1);
  expect(html).not.toContain("<form");
  expect(query).toHaveBeenCalledTimes(1);
  expect(query).toHaveBeenCalledWith({ assignmentId: 11 }, expect.anything());
});
it("does not query or show requests before check-in or without authorized access", () => {
  for (const html of [
    render(20, false),
    render(21),
    render(),
    render(20, true, false),
  ])
    expect(html).not.toContain("طلب تعديل بعد البصمة");
  expect(query).not.toHaveBeenCalled();
});
it("replaces the action with a pending status and keeps decisions collapsed", () => {
  query.mockReturnValueOnce({ data: [{ id: 42, status: "pending" }] });
  const html = render(20);
  expect(html).toContain("طلب التعديل بانتظار الاعتماد");
  expect(html).not.toContain("طلب تعديل بعد البصمة");
  query.mockReturnValueOnce({
    data: [{ id: 42, status: "rejected", note: "سبب الرفض" }],
  });
  const closed = render(20);
  expect(closed).toContain("رُفض التعديل");
  expect(closed).not.toContain("سبب الرفض");
  expect(closed).not.toContain("<form");
});
