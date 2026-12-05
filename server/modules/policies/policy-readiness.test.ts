import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_POLICY_RULES } from "../../../shared/work-policy";
import { hasPolicyLeaveSchema } from "./policy-storage";
import { loadPolicyState, publishPolicy } from "./policies.service";

const mock = vi.hoisted(() => ({ db: null as any }));
vi.mock("../../shared/db", () => ({ getDb: async () => mock.db }));

const complete = [
  { columnName: "leave_scope", columnType: "enum('day','period','interval')" },
  { columnName: "assignment_id", columnType: "int" },
  { columnName: "leaveKind", columnType: "enum('sick','annual','emergency','permission')" },
  { columnName: "permissionMode", columnType: "enum('excused','make_up','departure')" },
  { columnName: "weekly_rest_day", columnType: "int" },
  {tableName:"worker_schedule_settings",columnName:"hours_include_break",columnType:"tinyint(1)"},
  {tableName:"worker_schedule_settings",columnName:"break_minutes",columnType:"int"},
  {tableName:"worker_policy_hours",columnName:"hours_include_break",columnType:"tinyint(1)"},
  {tableName:"worker_policy_hours",columnName:"break_minutes",columnType:"int"},
];
function database(columns = complete) {
  return {
    execute: vi.fn().mockResolvedValue([columns, []]),
    select: () => {
      const query: any = { then: (resolve: any) => Promise.resolve([]).then(resolve) };
      for (const method of ["from", "orderBy", "limit", "where", "innerJoin"]) query[method] = () => query;
      return query;
    },
    transaction: vi.fn(),
  };
}
beforeEach(() => { mock.db = database(); });

describe("Policy activation requires the complete leave migration", () => {
  it("recognizes the actual leave and rest-history information_schema definitions without writing", async () => {
    expect(await hasPolicyLeaveSchema(mock.db)).toBe(true);
    const state = await loadPolicyState({ id: 1, role: "admin" });
    expect(state.ready).toBe(true);
    expect(state.active).toBeNull();
    expect(mock.db.transaction).not.toHaveBeenCalled();
  });

  it.each(["leave_scope", "assignment_id", "leaveKind", "permissionMode", "weekly_rest_day"])("does not report ready if %s is absent even with all seven new tables present", async (missing) => {
    mock.db = database(complete.filter((column) => column.columnName !== missing));
    expect((await loadPolicyState({ id: 1, role: "admin" })).ready).toBe(false);
  });

  it.each([
    ["leaveKind", "enum('sick','annual','permission')"],
    ["permissionMode", "enum('excused','make_up')"],
    ["leave_scope", "enum('day','interval')"],
  ])("rejects a partially migrated %s enum", async (columnName, columnType) => {
    mock.db = database(complete.map((column) => column.columnName === columnName ? { columnName, columnType } : column));
    expect(await hasPolicyLeaveSchema(mock.db)).toBe(false);
  });

  it("blocks publication rather than publishing a partially functional policy", async () => {
    mock.db = database(complete.filter((column) => column.columnName !== "assignment_id"));
    await expect(publishPolicy({ id: 1, role: "admin" }, { name: "سياسة الشفتات", effectiveFrom: "2099-01-01", rules: { ...DEFAULT_POLICY_RULES }, reason: "تجربة تفعيل السياسة" })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    expect(mock.db.transaction).not.toHaveBeenCalled();
  });
  it.each(["worker_schedule_settings","worker_policy_hours"])("does not report ready when %s lacks dated break metadata",async tableName=>{
    mock.db=database(complete.filter(row=>row.tableName!==tableName));
    expect((await loadPolicyState({id:1,role:"admin"})).ready).toBe(false);
  });

  it("does not mislabel a failed metadata connection as an absent migration", async () => {
    mock.db.execute.mockRejectedValue(Object.assign(new Error("connection failed"), { code: "ECONNRESET" }));
    await expect(loadPolicyState({ id: 1, role: "admin" })).rejects.toMatchObject({ code: "ECONNRESET" });
  });
});
