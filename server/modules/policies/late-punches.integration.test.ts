import { afterAll, beforeAll, describe, it, expect, vi } from "vitest";
import { eq } from "drizzle-orm";
import * as schema from "../../../drizzle/schema";
import { DEFAULT_POLICY_RULES } from "../../../shared/work-policy";
import { fixtureDb, seed } from "../../shared/isolated-qa";
import * as source from "../attendance/biometric-source-reader";
import * as reader from "../attendance/attendance.read-model";
import { scanLatePunches } from "./late-punches";
import { refreshWorkerBalances } from "./policy-actions";
import { timeReport } from "../operations/attendance-report";
import { listBreakReport } from "./break-report";

let fx: Awaited<ReturnType<typeof fixtureDb>>;
vi.mock("../../shared/db", () => ({ getDb: async () => fx.db }));
describe.skipIf(process.env.WARDIA_LOCAL_QA !== "1")(
  "late check-out in isolated MySQL",
  () => {
    const workerId = 710,
      date = "2025-05-04",
      stream = "77678b48-abf5-435e-be71-6688ef40aa1c";
    const events: source.BiometricSourcePage["items"] = [
      "12:30",
      "16:00",
      "16:30",
      "22:30",
    ].map((time, i) => ({
      id: String(21 + i),
      pin: "701",
      deviceName: "QA",
      employeeId: "QA710",
      nameAr: "QA",
      nameEn: null,
      nameUr: null,
      eventType: (["check_in", "break_out", "break_in", "check_out"] as const)[
        i
      ],
      eventTimeUtc: date + "T" + time + ":00Z",
    }));
    beforeAll(async () => {
      vi.stubEnv("BIOMETRIC_SOURCE_STREAM_ID", stream);
      vi.stubEnv("BIOMETRIC_SOURCE_API_TOKEN", "test");
      fx = await fixtureDb();
      const db = fx.db;
      const slot = await seed(db, workerId, 1, date);
      await db
        .insert(schema.workPolicyVersions)
        .values({
          name: "QA 710",
          effectiveFrom: date,
          rules: { ...DEFAULT_POLICY_RULES },
          createdBy: workerId,
          reason: "QA",
        });
      await db
        .insert(schema.workerScheduleSettings)
        .values({
          workerId,
          branch: "QA710",
          requiredHoursPerDay: "10",
          weeklyRestDay: 5,
          standardMonthlyHours: "240",
          maxDailyHours: "12",
          breakMinutes: 30,
          hoursIncludeBreak: true,
        });
      await db
        .insert(schema.workerBiometricLinks)
        .values({
          id: stream,
          workerId,
          identityId: "42",
          streamId: stream,
          pin: "701",
          deviceName: "QA",
          createdBy: workerId,
          createdAtUtc: "2025-05-01 00:00:00",
        });
      await db
        .insert(schema.shiftAssignments)
        .values({
          ...slot,
          workerId,
          workDate: new Date(date),
          startTime: "15:00",
          endTime: "01:00",
          plannedMinutes: 600,
          breakMinutes: 30,
          crossesMidnight: true,
        });
    });
    afterAll(async () => {
      vi.restoreAllMocks();
      vi.unstubAllEnvs();
      await fx?.pool.end();
    });
    it("loads only assigned breaks for a scoped supervisor before a persisted evaluation", async () => {
      const input = { fromDate: date, toDate: date };
      const supervisor = { role: "supervisor" as const, id: workerId, accessScope: { costCenterIds: [workerId] } };
      expect((await listBreakReport(supervisor, input)).items).toHaveLength(0);
      await fx.db.insert(schema.supervisorAssignments).values({
        supervisorId: workerId, workerId, effectiveFrom: new Date(date),
      });
      const report = await listBreakReport(supervisor, input);
      expect(report.evidenceUnavailable).toBe(false);
      expect(report.items).toMatchObject([
        { workerId, workDate: date, scheduled: 30, status: "waiting" },
      ]);
    });
    it("resumes the source cursor, defers partial evidence, and counts the late punch once", async () => {
      const scan = vi
        .spyOn(source, "readBiometricSourcePage")
        .mockResolvedValueOnce({
          configured: true,
          items: [],
          nextCursor: "23",
          hasMore: false,
        })
        .mockResolvedValue({
          configured: true,
          items: events.slice(-1),
          nextCursor: "24",
          hasMore: false,
        });
      const evidence = vi
        .spyOn(reader, "readShiftsBiometricEvidence")
        .mockResolvedValueOnce({
          state: "partial",
          items: events.slice(0, 3),
          linkedEmployeeIds: ["QA710"],
        })
        .mockResolvedValue({
          state: "ready",
          items: events,
          linkedEmployeeIds: ["QA710"],
        });
      const jobs = () =>
        fx.db
          .select()
          .from(schema.workPolicyOutbox)
          .where(eq(schema.workPolicyOutbox.workerId, workerId));
      const results = () =>
        fx.db
          .select()
          .from(schema.workPolicyEvaluations)
          .where(eq(schema.workPolicyEvaluations.workerId, workerId));
      for (let n = 0; n < 3; n++) await scanLatePunches(fx.db, "2025-05-14");
      expect(scan.mock.calls.map((c) => c[0].afterId)).toEqual([
        "0",
        "23",
        "24",
      ]);
      expect(await jobs()).toMatchObject([
        { workDate: date, action: "refresh_worker_balances" },
      ]);
      const [job] = await jobs();
      await refreshWorkerBalances(job);
      expect((await jobs())[0].status).toBe("pending");
      expect(await results()).toHaveLength(0);
      await refreshWorkerBalances(job);
      expect(evidence).toHaveBeenCalledTimes(2);
      expect(evidence.mock.calls[1][3]).toEqual({ refresh: true });
      expect((await jobs())[0].status).toBe("completed");
      expect(await results()).toMatchObject([
        {
          workDate: date,
          resultSnapshot: { lateMinutes: 30, overtimeMinutes: 0 },
        },
      ]);
      const report = await timeReport(
        { id: 710, role: "admin" },
        date,
        "today",
      );
      expect(report.rows.find((r) => r.workerId === workerId)).toMatchObject({
        observedLate: 30,
        late: 30,
        excluded: 30,
        extra: 0,
        approved: 0,
        pending: false,
      });
      const [snapshot] = await results();
      await fx.db.insert(schema.workPolicyEvaluations).values({
        ...snapshot, id: "00000000-0000-0000-0000-000000000710",
        createdAt: new Date(date), resultSnapshot: {},
      });
      const breaks = await listBreakReport({id:workerId,role:"admin"}, {
        fromDate: date, toDate: date, workerId,
      });
      expect(breaks.evidenceUnavailable).toBe(false);
      expect(breaks.items).toMatchObject([{
        workerId, observed: 30, scheduled: 30, status: "matched",
      }]);
    });
  },
);
