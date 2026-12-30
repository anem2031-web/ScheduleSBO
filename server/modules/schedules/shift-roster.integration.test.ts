import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import * as s from "../../../drizzle/schema";
import { fixtureDb } from "../../shared/isolated-qa";
import { getOperationalShiftsPage, getWeeklyBoardPage } from "./weekly-board-page.service";
import { createTRPCClient, httpBatchStreamLink } from "@trpc/client";
import { fetchRequestHandler } from "@trpc/server/adapters/fetch";
import { QueryClient } from "@tanstack/react-query";
import superjson from "superjson";
import { shiftsRouter } from "../shifts/shifts.router";

let fx: Awaited<ReturnType<typeof fixtureDb>>;
vi.mock("../../shared/db", () => ({ getDb: async () => fx.db }));

describe.skipIf(process.env.WARDIA_LOCAL_QA !== "1")(
  "Shifts roster ordering on isolated MySQL",
  () => {
    const actor = { id: 2200, role: "supervisor" as const };
    const week = "2031-01-05";
    const effectiveFrom = new Date(week);
    // Alef variants sort together at the start and within a name.
    // The two identical Arabic names straddle the page boundary.
    const staff = [
      "ابراهيم",
      "أحمد",
      "إسماعيل",
      "آمال",
      "حسن احمد",
      "حسن إقبال",
      "داود",
      "رامي",
      "زيد",
      "سامي",
      "شريف",
      "صلاح",
      "صلاح",
      "عمر",
    ].map((nameAr, i) => ({
      id: 2210 + i,
      nameAr,
      nameEn: "Crew " + (99 - i),
      departmentId: 2201,
    }));
    const team = [
      ...staff,
      { id: 2231, nameAr: "مروان", nameEn: "Marwan", departmentId: 2200 },
      { id: 2232, nameAr: "سليم", nameEn: "Salim", departmentId: 2200 },
      {
        id: 2233,
        nameAr: "وليد",
        nameEn: "Walid",
        departmentId: 2200,
        userId: actor.id,
      },
    ];

    beforeAll(async () => {
      fx = await fixtureDb();
      const { db } = fx;
      await db
        .insert(s.users)
        .values({ ...actor, openId: "QA2200", name: "وليد" });
      await db.insert(s.departments).values([
        { id: 2200, code: "QA2200", nameAr: "إدارة المطاعم" },
        { id: 2201, code: "QA2201", nameAr: "المطبخ" },
      ]);
      await db.insert(s.jobTitles).values([
        { id: 2200, code: "QA2200", titleAr: "عامل مطعم", effectiveFrom },
        { id: 2204, code: "QA2204", titleAr: "إداري مطاعم", effectiveFrom },
        { id: 2205, code: "QA2205", titleAr: "الشيف التنفيذي", effectiveFrom },
      ]);
      await db.insert(s.workers).values(
        team.map((worker) => ({
          ...worker,
          employeeId: "QA" + worker.id,
          jobTitleId:
            worker.id === 2232
              ? 2205
              : worker.departmentId === 2200
                ? 2204
                : 2200,
        })),
      );
      await db.insert(s.supervisorAssignments).values(
        team.map(({ id }) => ({
          supervisorId: actor.id,
          workerId: id,
          effectiveFrom,
        })),
      );
    });
    afterAll(async () => {
      await fx?.pool.end();
    });

    const ids = staff.map((worker) => worker.id);
    it("previews the same department across pages as the shifts grid",async()=>{
      const filters = {departmentId:2200,limit:100};
      const grid = await getOperationalShiftsPage(actor,week,{...filters,language:"en"});
      const preview = await getWeeklyBoardPage(actor,week,{...filters,bulkPreview:true,sortLanguage:"en",displayLanguage:"en"});
      expect(preview.totalWorkers).toBe(3);
      expect(preview.workers.map(w=>w.id)).toEqual(grid.workers.map(w=>w.id));
    });
    it.each([
      { language: "ar" as const, expected: [2233, 2232, 2231, ...ids] },
      {
        language: "en" as const,
        expected: [2233, 2231, 2232, ...ids.slice().reverse()],
      },
    ])(
      "orders the whole authorized team before paging in $language",
      async ({ language, expected }) => {
        const first = await getOperationalShiftsPage(actor, week, { language });
        const second = await getOperationalShiftsPage(actor, week, {
          language,
          offset: 15,
        });
        expect(first).toMatchObject({ limit: 15, offset: 0, totalWorkers: 17 });
        expect(second).toMatchObject({
          limit: 15,
          offset: 15,
          totalWorkers: 17,
        });
        expect(first.workers.map((w) => w.id)).toEqual(expected.slice(0, 15));
        expect(second.workers.map((w) => w.id)).toEqual(expected.slice(15));
        for (const page of [first, second]) {
          const plan = await getWeeklyBoardPage(actor, week, {
            limit: 15, offset: page.offset, sortLanguage: language,
          });
          expect(plan.workers.map(w => w.id)).toEqual(page.workers.map(w => w.id));
          expect(plan.totalWorkers).toBe(page.totalWorkers);
        }
        expect(
          first.workers.filter((w) => w.rosterSupervisor).map((w) => w.id),
        ).toEqual([2233]);
        expect(first.workers[0].jobTitleName).toBe("إداري مطاعم");
        expect(first.workers.find((w) => w.id === 2232)?.jobTitleName).toBe(
          "الشيف التنفيذي",
        );
      },
    );
    it("streams a plan then its balances, reuses the next page and only returns changed rows", async () => {
      let requests = 0;
      const client = createTRPCClient<typeof shiftsRouter>({
        links: [httpBatchStreamLink({
          url: "http://localhost/api/trpc", transformer: superjson,
          fetch: async (input, init) => {
            requests++;
            return fetchRequestHandler({
              endpoint: "/api/trpc",
              req: new Request(input, init),
              router: shiftsRouter,
              createContext: () => ({ user: { ...actor, permissions: ["schedule:read", "attendance:read"] } } as never),
            });
          },
        })],
      });
      const start = performance.now();
      const stream = await client.progressive.query({ weekStart: week, limit: 15 });
      const frames = [];
      for await (const page of stream) frames.push(page);
      expect(frames).toHaveLength(2);
      expect(frames[0].sources.pending).toBe(true);
      expect(frames[1].sources.pending).toBeUndefined();
      expect(frames[0].workers.map(w => w.id)).toEqual(frames[1].workers.map(w => w.id));
      expect(frames[1].workers).toHaveLength(15);
      const loaded = performance.now();
      const cache = new QueryClient();
      const next = { queryKey: ["board", 15], staleTime: 15_000,
        queryFn: () => client.board.query({ weekStart: week, offset: 15, limit: 15 }) };
      await cache.prefetchQuery(next);
      const before = performance.now();
      const second = await cache.fetchQuery(next);
      const after = performance.now();
      expect(second.workers).toHaveLength(2);
      expect(requests).toBe(2);
      const updates = await client.changes.query({ page: { weekStart: week, limit: 15 }, known: frames[1].rowKeys! });
      expect(updates.workers).toHaveLength(0);
      console.info("Shifts isolated timings (ms)", { first: loaded-start, prefetch: before-loaded, cached: after-before });
      cache.clear();
    });
    it("keeps a self-supervising manager first on a legacy card without a linked account", async () => {
      await fx.db
        .update(s.workers)
        .set({ userId: null })
        .where(eq(s.workers.id, 2233));
      const page = await getOperationalShiftsPage(actor, week, {
        search: "QA223",
      });
      expect(page.workers.map((w) => w.id)).toEqual([2233, 2232, 2231]);
      expect(page.workers.map((w) => w.rosterSupervisor)).toEqual([
        true,
        false,
        false,
      ]);
    });
    it("recognizes explicit titles outside the management department and falls back to untranslated names", async () => {
      const { db } = fx;
      await db.insert(s.jobTitles).values([
        { id: 2201, code: "QA2201", titleAr: "مدير فرع", effectiveFrom },
        { id: 2202, code: "QA2202", titleAr: "مساعد مدير", effectiveFrom },
        { id: 2203, code: "QA2203", titleAr: "مساعد طاهٍ", effectiveFrom },
      ]);
      const members = [
        { id: 2240, nameAr: "باسم", nameEn: " ", jobTitleId: 2203 },
        { id: 2241, nameAr: "عادل", nameEn: "Adam", jobTitleId: 2200 },
        { id: 2242, nameAr: "سامي", nameEn: "Sam", jobTitleId: 2202 },
        { id: 2243, nameAr: "زياد", nameEn: "Ziad", jobTitleId: 2201 },
      ];
      await db.insert(s.workers).values(
        members.map((worker) => ({
          ...worker,
          employeeId: "QA" + worker.id,
          departmentId: 2201,
        })),
      );
      await db.insert(s.supervisorAssignments).values(
        members.map(({ id }) => ({
          supervisorId: actor.id,
          workerId: id,
          effectiveFrom,
        })),
      );
      const page = await getOperationalShiftsPage(actor, week, {
        language: "en",
        search: "QA224",
      });
      expect(page.workers.map((w) => w.id)).toEqual([2243, 2242, 2241, 2240]);
    });
  },
);
