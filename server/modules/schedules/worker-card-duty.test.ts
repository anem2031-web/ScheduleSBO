import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getWorkerCard } from "./worker-card.service";
const mocks = vi.hoisted(() => ({
  settings: null as any,
  history: [] as any[],
}));
vi.mock("./assignments.repository", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./assignments.repository")>()),
  findWorkerScheduleSettings: async () => mocks.settings,
}));
vi.mock("../../shared/db", () => ({
  getDb: async () => ({
    select: () => {
      const query: any = {
        then: (resolve: any) => Promise.resolve(mocks.history).then(resolve),
      };
      for (const method of ["from", "where", "orderBy"])
        query[method] = () => query;
      return query;
    },
    insert: () => {
      throw new Error("Read DTO must not write");
    },
    update: () => {
      throw new Error("Read DTO must not write");
    },
  }),
}));
beforeEach(() => {
  mocks.settings = null;
  mocks.history = [];
});
afterEach(() => vi.restoreAllMocks());
describe("Worker card duty DTO keeps net storage separate from the entered duration", () => {
  it("returns gross display metadata while preserving each historical day's net budget", async () => {
    mocks.settings = {
      workerId: 12,
      requiredHoursPerDay: "8.58",
      weeklyRestDay: 5,
      hoursIncludeBreak: true,
      breakMinutes: 25,
    };
    mocks.history = [
      {
        id: 1,
        effectiveFrom: "1000-01-01",
        requiredMinutes: 540,
        weeklyRestDay: 5,
        hoursIncludeBreak: false,
        breakMinutes: null,
      },
      {
        id: 2,
        effectiveFrom: "2099-01-01",
        requiredMinutes: 515,
        weeklyRestDay: 5,
        hoursIncludeBreak: true,
        breakMinutes: 25,
      },
    ];
    const card = await getWorkerCard(12);
    expect(card).toMatchObject({
      requiredHoursPerDay: "8.58",
      hoursIncludeBreak: true,
      breakMinutes: 25,
      enteredMinutes: 540,
      enteredHours: 9,
      hoursState: {
        currentMinutes: 540,
        currentHoursIncludeBreak: false,
        currentBreakMinutes: null,
        currentEnteredMinutes: 540,
        scheduled: [
          {
            requiredMinutes: 515,
            hoursIncludeBreak: true,
            breakMinutes: 25,
            enteredMinutes: 540,
          },
        ],
      },
    });
  });
  it("preserves legacy net hours when no override or history exists", async () => {
    mocks.settings = {
      workerId: 12,
      requiredHoursPerDay: "9.50",
      weeklyRestDay: 5,
    };
    expect(await getWorkerCard(12)).toMatchObject({
      requiredHoursPerDay: "9.50",
      hoursIncludeBreak: false,
      breakMinutes: null,
      enteredMinutes: 570,
      hoursState: null,
    });
  });
});
