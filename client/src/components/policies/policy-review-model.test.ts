import { describe, expect, it } from "vitest";
import {
  policyReviewEntry,
  policyReviewSummary,
  policySnapshotChanges,
} from "./policy-review-model";

describe("Policy report navigation and summaries", () => {
  it("keeps the exact shift day and worker when opening a report directly", () => {
    expect(
      policyReviewEntry(
        "?tab=reports&kind=early&fromDate=2026-12-03&toDate=2026-12-03&workerId=1012&caseId=418d94e2-6b10-430d-8fd4-e0937b0f2b32",
        "2026-12-04",
      ),
    ).toEqual({
      tab: "reports",
      kind: "early",
      reportKind: "early",
      fromDate: "2026-12-03",
      toDate: "2026-12-03",
      workerId: 1012,
      caseId: "418d94e2-6b10-430d-8fd4-e0937b0f2b32",
    });
  });
  it("accepts a one-date link and does not convert malformed context to a worker query", () => {
    const entry = policyReviewEntry(
      "?kind=break_excess&fromDate=2026-12-05&workerId=1e3&caseId=bad",
      "2026-12-04",
    );
    expect(entry).toMatchObject({
      tab: "reports",
      reportKind: "break_excess",
      fromDate: "2026-12-05",
      toDate: "2026-12-05",
      workerId: undefined,
      caseId: null,
    });
    expect(
      policyReviewEntry(
        "?kind=invalid&tab=bad&fromDate=2026-02-30&workerId=-4",
        "2026-12-04",
      ),
    ).toMatchObject({
      tab: "cases",
      kind: "all",
      fromDate: "2026-12-01",
      toDate: "2026-12-04",
      workerId: undefined,
    });
  });
  it("does not count withdrawn durations or combine different causes", () => {
    const summary = policyReviewSummary([
      { workerId: 1, kind: "late", status: "awaiting_explanation", minutes: 4 },
      { workerId: 1, kind: "break_excess", status: "awaiting_hr", minutes: 4 },
      { workerId: 2, kind: "late", status: "withdrawn", minutes: 100 },
      { workerId: 2, kind: "late", status: "resolved", minutes: 12 },
    ]);
    expect(summary).toEqual({
      count: 4,
      workers: 2,
      awaitingExplanation: 1,
      awaitingHr: 1,
      resolved: 1,
      withdrawn: 1,
      minutesByKind: { late: 16, break_excess: 4 },
    });
  });
});

describe("Policy before/after view model", () => {
  it("keeps the entered-hours mode and custom break duration in before/after history", () => {
    const rows = policySnapshotChanges(
      { hoursIncludeBreak: false, breakMinutes: null, requiredMinutes: 600 },
      {
        hoursIncludeBreak: true,
        breakMinutes: 45,
        requiredMinutes: 555,
        enteredMinutes: 600,
      },
    );
    expect(rows.find((row) => row.key === "hoursIncludeBreak")).toMatchObject({
      kind: "boolean",
      before: { available: true, value: false },
      after: { available: true, value: true },
    });
    expect(rows.find((row) => row.key === "breakMinutes")).toMatchObject({
      kind: "duration",
      before: { available: true, value: null },
      after: { available: true, value: 45 },
    });
    expect(rows.find((row) => row.key === "enteredMinutes")).toMatchObject({
      before: { available: false },
      after: { available: true, value: 600 },
    });
  });
  it("treats after snapshots as patches rather than deleting omitted fields", () => {
    const rows = policySnapshotChanges(
      {
        status: "awaiting_explanation",
        note: "original description",
        explanation: null,
      },
      { status: "awaiting_hr", explanation: "Supervisor statement" },
    );
    expect(rows.map((row) => row.key)).toEqual(["status", "explanation"]);
    expect(rows[1]).toMatchObject({
      before: { available: true, value: null },
      after: { available: true, value: "Supervisor statement" },
    });
  });
  it("distinguishes a genuinely missing original punch from an old snapshot that did not record it", () => {
    const known = policySnapshotChanges(
      {},
      {
        correction: {
          beforeCheckInTime: null,
          beforeCheckOutTime: "2026-12-03T18:00:00Z",
          checkInTime: "2026-12-03T12:00:00Z",
          checkOutTime: "2026-12-03T19:00:00Z",
        },
      },
    );
    expect(known[0].before).toEqual({ available: true, value: null });
    expect(known[1].before).toEqual({
      available: true,
      value: "2026-12-03T18:00:00Z",
    });
    const legacy = policySnapshotChanges(
      {},
      {
        correction: {
          checkInTime: "2026-12-03T12:00:00Z",
          checkOutTime: "2026-12-03T19:00:00Z",
        },
      },
    );
    expect(legacy.every((row) => !row.before.available)).toBe(true);
  });
  it("shows explicit clearing, skips unchanged numeric values, and does not expose arbitrary nested JSON", () => {
    const rows = policySnapshotChanges(
      { requiredMinutes: "540.00", explanation: "old" },
      {
        requiredMinutes: 540,
        explanation: null,
        internalPayload: { password: "not displayed" },
      },
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      key: "explanation",
      after: { available: true, value: null },
    });
  });
});
