import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ board: vi.fn() }));
vi.mock("./shifts.service", () => ({
  getShiftsBoard: mocks.board,
  ShiftsAccessError: class extends Error {},
}));
import { shiftsRouter } from "./shifts.router";
const caller = (user: any) => shiftsRouter.createCaller({ user } as any);
describe("Shifts read endpoint", () => {
  beforeEach(() => {
    mocks.board.mockReset();
    mocks.board.mockResolvedValue({ workers: [] });
  });
  it("requires authentication and schedule read before any source access", async () => {
    await expect(
      caller(null).board({ weekStart: "2026-11-29" }),
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await expect(
      caller({ id: 12, role: "supervisor", permissions: [] }).board({
        weekStart: "2026-11-29",
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(mocks.board).not.toHaveBeenCalled();
  });
  it("forwards the authenticated actor with validated filters and rejects forged inputs", async () => {
    const actor = {
      id: 12,
      role: "supervisor",
      permissions: ["schedule:read"],
    };
    const input = {
      weekStart: "2026-11-29",
      center: "1",
      locationId: 11,
      departmentId: 5,
      language: "en" as const,
      offset: 15,
      limit: 15,
    };
    await caller(actor).board(input);
    expect(mocks.board).toHaveBeenCalledWith(actor, input);
    for (const input of [
      { weekStart: "2026-11-30" },
      { weekStart: "2026-02-30" },
      { weekStart: "2026-11-29", workerIds: [99] },
      { weekStart: "2026-11-29", language: "invalid" },
      { weekStart: "2026-11-29", locationId: -1 },
      { weekStart: "2026-11-29", limit: 101 },
      { weekStart: "2026-11-29", offset: -1 },
    ])
      await expect(caller(actor).board(input as any)).rejects.toMatchObject({
        code: "BAD_REQUEST",
      });
    expect(mocks.board).toHaveBeenCalledTimes(1);
  });
});
