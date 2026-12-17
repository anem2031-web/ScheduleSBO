import { describe, expect, it } from "vitest";
import { resolveEditRow } from "./useShiftEditRow";

const scope = {
  userId: 7,
  weekStart: "2026-12-13",
  enabled: true,
  workers: [{ id: 10 }, { id: 12 }],
};

describe("select a single worker for shift editing", () => {
  it("toggles a row, switches directly to another and ignores inaccessible rows", () => {
    const first = resolveEditRow(scope, null, 12);
    expect(first?.workerId).toBe(12);
    expect(resolveEditRow(scope, first, 10)?.workerId).toBe(10);
    expect(resolveEditRow(scope, first, 12)).toBeNull();
    expect(resolveEditRow(scope, null, 99)).toBeNull();
    expect(resolveEditRow({ ...scope, enabled: false }, null, 12)).toBeNull();
  });

  it("keeps the same identity after attendance refresh or sorting", () => {
    const first = resolveEditRow(scope, null, 12);
    const workers = [{ id: 12, present: true }, { id: 10, present: false }];
    expect(resolveEditRow({ ...scope, workers }, first)).toBe(first);
  });

  it.each([
    { enabled: false },
    { userId: 11 },
    { userId: undefined },
    { weekStart: "2026-12-20" },
    { workers: [{ id: 10 }] },
    { workers: [] },
    { workers: undefined },
  ])("clears without restoring after a scope change %j", (change) => {
    const first = resolveEditRow(scope, null, 12);
    const cleared = resolveEditRow({ ...scope, ...change }, first);
    expect(cleared).toBeNull();
    expect(resolveEditRow(scope, cleared)).toBeNull();
  });
});
