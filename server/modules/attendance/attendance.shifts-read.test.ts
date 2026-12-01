import { beforeEach, describe, expect, it, vi } from "vitest";
import { MySqlDialect } from "drizzle-orm/mysql-core";
const mocks = vi.hoisted(() => ({ getDb: vi.fn() }));
vi.mock("../../shared/db", () => ({ getDb: mocks.getDb }));
import {
  listAttendanceForWorkers,
  listBiometricWorkerLinks,
} from "./attendance.repository";
const dialect = new MySqlDialect();
function fixture(rows: any[]) {
  const state: { condition?: any; limit?: number } = {};
  const query: any = {
    from: () => query,
    innerJoin: () => query,
    where: (condition: any) => {
      state.condition = condition;
      return query;
    },
    orderBy: () => query,
    limit: (limit: number) => {
      state.limit = limit;
      return query;
    },
    then: (resolve: any, reject: any) =>
      Promise.resolve(rows).then(resolve, reject),
  };
  mocks.getDb.mockResolvedValue({ select: () => query });
  return state;
}
beforeEach(() => mocks.getDb.mockReset());
describe("public attendance reads for an authorized Shifts worker batch", () => {
  it("does not read any database rows for an empty attendance scope", async () => {
    expect(
      await listAttendanceForWorkers([], "2026-11-29", "2026-12-05"),
    ).toEqual([]);
    expect(mocks.getDb).not.toHaveBeenCalled();
  });
  it("bounds by explicit worker IDs and calendar dates, requesting one extra row for truncation detection", async () => {
    const state = fixture([{ id: 1 }]);
    expect(
      await listAttendanceForWorkers([7, 8], "2026-11-29", "2026-12-05"),
    ).toEqual([{ id: 1 }]);
    expect(state.limit).toBe(5001);
    const sql = dialect.sqlToQuery(state.condition);
    expect(sql.sql).toContain("`attendance`.`workerId` in");
    expect(sql.params).toEqual([7, 8, "2026-11-29", "2026-12-05"]);
  });
  it("rejects a truncated attendance result rather than treating it as complete", async () => {
    fixture(Array.from({ length: 5001 }, (_, id) => ({ id })));
    await expect(
      listAttendanceForWorkers([7], "2026-11-29", "2026-12-05"),
    ).rejects.toThrow("bounded");
  });
  it("narrows enrollment links to the exact allowed worker IDs and preserves active-link/floor checks", async () => {
    const state = fixture([]);
    await listBiometricWorkerLinks("stream", [7]);
    const sql = dialect.sqlToQuery(state.condition);
    expect(sql.sql).toContain("`worker_biometric_links`.`worker_id` in");
    expect(sql.sql).toContain(
      "`worker_biometric_links`.`active_identity_id` is not null",
    );
    expect(sql.params).toEqual(["stream", 7]);
  });
  it("denies all enrollment rows for an explicitly empty scope while keeping legacy calls unchanged", async () => {
    const empty = fixture([]);
    await listBiometricWorkerLinks("stream", []);
    expect(dialect.sqlToQuery(empty.condition).sql).toContain("1 = 0");
    const legacy = fixture([]);
    await listBiometricWorkerLinks("stream");
    expect(dialect.sqlToQuery(legacy.condition).sql).not.toContain(
      "worker_id` in",
    );
  });
});
