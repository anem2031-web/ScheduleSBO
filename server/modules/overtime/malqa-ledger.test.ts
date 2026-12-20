import { expect, it, vi } from "vitest";
import { weeklyEvaluations } from "./malqa-week";
import { addCalendarDays } from "../../../shared/weekly-schedule";
import { evaluateWorkersForRange } from "../policies/policy-evaluation";
import { getDb } from "../../shared/db";
vi.mock("../policies/policy-evaluation", () => ({
  evaluateWorkersForRange: vi.fn(),
}));
vi.mock("../../shared/db", () => ({ getDb: vi.fn() }));
async function scenario(dailyStatus: string, ignoreId?: number, draftId?: number) {
  const start = "2025-01-05";
  const days = new Map();
  for (let i = 0; i < 7; i++) {
    const date = addCalendarDays(start, i);
    const periods = [
      {
        id: i + 1,
        actualMinutes: i === 6 ? 480 : 630,
        paidBreakMinutes: i === 6 ? 0 : 30,
      },
    ];
    if (!i) periods.push({ id: 11, actualMinutes: 120, paidBreakMinutes: 0 });
    days.set(date, {
      input: { workDate: date, baseRequiredMinutes: 570, restDay: i === 6,
        periods: periods.map(p=>({id:p.id,approvedSchedule:p.id!==draftId})) },
      ledger: { branch: "الملقا", centers: new Map([[11, 2]]) },
      result: { periods, issues: [] },
    });
  }
  vi.mocked(evaluateWorkersForRange).mockResolvedValue(new Map([[1, days]]));
  const replies = [
    [{ id: 1, nameAr: "الملقا" }],
    [],
    [],
    [
      {
        row: {
          id: 17,
          workerId: 1,
          assignmentId: 11,
          status: dailyStatus,
          hours: "2.00",
        },
      },
      {
        row: {
          id: 18,
          workerId: 1,
          assignmentId: 3,
          status: "pending",
          hours: "1.50",
        },
      },
    ],
  ];
  vi.mocked(getDb).mockResolvedValue({
    select() {
      return {
        from() {
          const data = replies.shift();
          return {
            then: (resolve: any) => resolve(data),
            where: () => data,
            leftJoin: () => ({ where: () => data }),
          };
        },
      };
    },
  } as any);
  return weeklyEvaluations([1], "2025-01-06", "2025-01-06", ignoreId);
}
it("reserves 90 minutes across the whole week and separates Saturday", async () => {
  const { evidence } = await scenario("approved");
  expect(evidence.get(1)).toMatchObject({
    limit: 90,
    summary: { attendance: 4080, daily: 120, extra: 180, remaining: 90 },
  });
  expect(evidence.get(2)?.limit).toBe(90);
  expect(evidence.get(7)).toMatchObject({ part: "independent", limit: 480 });
  expect(evidence.has(11)).toBe(false);
  expect((await scenario("approved", 18)).evidence.get(3)?.limit).toBe(180);
});
it("holds weekly allocations until the morning request is decided", async () => {
  const { evidence } = await scenario("pending");
  expect(evidence.get(1)?.limit).toBe(0);
  expect(evidence.get(7)?.limit).toBe(480);
});
it("holds weekly allocations while a worked day still has a draft shift", async () => {
  const { evidence } = await scenario("approved", undefined, 2);
  expect(evidence.get(1)).toMatchObject({limit:0,summary:{blocked:true}});
  expect(evidence.get(7)?.limit).toBe(480);
});
