import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { ShiftDetails } from "./ShiftDetails";
import { shiftWorkerTitle } from "./shifts-format";
import type { ShiftPeriodView } from "@shared/shifts";

const { query } = vi.hoisted(() => ({
  query: vi.fn(() => ({ data: [] as unknown[] })),
}));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    useUtils: () => ({}),
    policies: {
      reviews: {
        useQuery: () => ({
          data: {
            items: [
              {
                periodId: 11,
                id: "case",
                issueHash: "hash",
                status: "awaiting_explanation",
                makeup: {
                  startTime: "15:00",
                  endTime: "01:00",
                  checkInUtc: "2026-12-06T12:30:00Z",
                  checkOutUtc: "2026-12-06T22:30:00Z",
                  excludedMinutes: 30,
                },
              },
            ],
          },
        }),
      },
    },
    schedules: {
      confirmLateArrival: { useMutation: () => ({}) },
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

function render(
  supervisorId?: number,
  checkedIn = true,
  attendance = true,
  excluded = 0,
  readOnly?: boolean,
) {
  vi.stubGlobal("React", React);
  const period: ShiftPeriodView = {
    id: 11,
    supervisorId: 20,
    supervisorName: "A",
    startTime: "15:00",
    endTime: "01:00",
    plannedMinutes: 570,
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
      status: excluded ? "completed" : checkedIn ? "active" : "scheduled",
      checkInUtc: checkedIn ? "2026-12-06T12:30:00Z" : null,
      checkOutUtc: excluded ? "2026-12-06T22:30:00Z" : null,
      excludedMakeupMinutes: excluded,
      actualMinutes: excluded ? 540 : null,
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
      readOnly,
      onEditDay: () => {},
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

it("keeps the job title separate from supervision and shows the role only once", () => {
  const admin = { jobTitleName: "إداري مطاعم", departmentName: "إدارة المطاعم" };
  const lead = { ...admin, rosterSupervisor: true };
  expect(shiftWorkerTitle(admin, "ar")).toBe("إداري مطاعم");
  expect(shiftWorkerTitle(lead, "ar")).toBe("إداري مطاعم · مشرف");
  expect(shiftWorkerTitle({ ...lead, jobTitleName: "مشرف مطاعم" }, "ar")).toBe("مشرف مطاعم");
  expect(shiftWorkerTitle({ ...lead, jobTitleName: "مدير الإشراف" }, "ar")).toBe("مدير الإشراف");
  expect(shiftWorkerTitle({ ...lead, jobTitleName: "Supervisory Manager" }, "en")).toBe("Supervisory Manager");
  expect(shiftWorkerTitle({ ...lead, jobTitleName: "سپروائزری مینیجر" }, "ur")).toBe("سپروائزری مینیجر");
});

it("shows the full overnight span including the paid break in either role", () => {
  for (const supervisorId of [undefined, 20]) {
    const html = render(supervisorId, false);
    expect(html).toContain("10 س");
    expect(html).toContain("ضمن المدة");
    expect(html).not.toContain("9.5 س");
  }
});
it("keeps unselected shifts readable without edit actions or correction queries", () => {
  const html = render(20, true, true, 30, true);
  expect(html).toContain("data-shift-readonly");
  expect(html).toContain("للاطلاع فقط");
  expect(html).toContain("15:00");
  expect(html).not.toContain("تعديل الفترة");
  expect(html).not.toContain("تثبيت التأخير");
  expect(html).not.toContain("طلب تصحيح الدوام");
  expect(html).not.toContain("/schedules?");
  expect(query).not.toHaveBeenCalled();
  expect(render(20, false, true, 0, false)).toContain("تعديل الفترة");
});
it("offers both makeup actions only to the responsible supervisor and hides them during correction", () => {
  const html = render(20, true, true, 30);
  expect(html).toContain("محاولة تعويض تأخير");
  expect(html).toContain("تثبيت التأخير");
  expect(html).toContain("طلب تصحيح الدوام");
  expect(html).not.toContain("<form");
  expect(render(21, true, true, 30)).not.toContain("تثبيت التأخير");
  expect(render(20, true, true, 15)).not.toContain("تثبيت التأخير");
  query.mockReturnValueOnce({ data: [{ id: 42, status: "pending" }] });
  const pending = render(20, true, true, 30);
  expect(pending).toContain("بانتظار الاعتماد");
  expect(pending).not.toContain("تثبيت التأخير");
  expect(pending).not.toContain("طلب تصحيح الدوام");
});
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
