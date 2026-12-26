import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ board: vi.fn(), roster: vi.fn() }));
vi.mock("./shifts.service", () => ({
  getShiftsBoard: mocks.board,
  getRosterExport: mocks.roster,
  ShiftsAccessError: class extends Error {},
}));
import { shiftsRouter } from "./shifts.router";
const caller = (user: any) => shiftsRouter.createCaller({ user } as any);
describe("Shifts read endpoint", () => {
  beforeEach(() => {
    mocks.roster.mockReset();
    mocks.board.mockReset();
    mocks.board.mockResolvedValue({ workers: [] });
  });
  it("binds downloads to the signed-in supervisor and a whole calendar week", async () => {
    const actor = {
      id: 12, role: "supervisor", permissions: ["schedule:read", "schedule:export"],
    };
    const request = { weekStart: "2026-12-27", language: "en" as const };
    await expect(caller(null).rosterExport(request)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await expect(caller({ ...actor, permissions: ["schedule:read"] }).rosterExport(request))
      .rejects.toMatchObject({ code: "FORBIDDEN" });
    for (const extra of [{ supervisorId: 13 }, { offset: 15 }, { workerIds: [99] }, { weekStart: "2026-12-28" }])
      await expect(caller(actor).rosterExport({ ...request, ...extra }))
        .rejects.toMatchObject({ code: "BAD_REQUEST" });
    await caller(actor).rosterExport(request);
    expect(mocks.roster).toHaveBeenCalledTimes(1);
    expect(mocks.roster).toHaveBeenCalledWith(actor, request);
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
