import { describe, expect, it } from "vitest";
import {
  displayedActionStatus,
  policyActionNote,
  previousPolicyVersion,
  type PolicyActionRow,
} from "./policy-action-model";

describe("policy action and version presentation", () => {
  it("finds the preceding effective version despite unsorted input and future versions", () => {
    const rows = [
      { effectiveFrom: "2026-12-20" },
      { effectiveFrom: "2026-12-01" },
      { effectiveFrom: "2026-12-10" },
    ];
    expect(previousPolicyVersion(rows, rows[2])).toBe(rows[1]);
    expect(previousPolicyVersion(rows, rows[1])).toBeUndefined();
  });
  it("does not label a superseded cancellation as an executed cancellation", () => {
    expect(
      displayedActionStatus({
        status: "completed",
        lastError: "STALE: تغير الجدول",
      } as PolicyActionRow),
    ).toBe("superseded");
    expect(
      displayedActionStatus({
        status: "completed",
        lastError: null,
      } as PolicyActionRow),
    ).toBe("completed");
  });
  it("shows known operational explanations while hiding raw driver failures", () => {
    expect(policyActionNote("NOT_SENT: يلزم تجهيز القالب")).toBe(
      "يلزم تجهيز القالب",
    );
    expect(policyActionNote("SQL database driver failure")).toBeNull();
  });
});
