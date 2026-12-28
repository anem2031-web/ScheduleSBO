import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { auditLogs, users } from "../../../drizzle/schema";
import { and, eq } from "drizzle-orm";
import { EventEmitter } from "node:events";
import { readFile } from "node:fs/promises";
import { fixtureDb } from "../../shared/isolated-qa";
import { authRouter } from "./auth.router";
import { authenticateRequest, hashPassword, loginUser, registerUser } from "./auth.service";
import { usersRouter } from "../users/users.router";
import { sessionEvents } from "./session-events";

let fx: Awaited<ReturnType<typeof fixtureDb>>;
vi.mock("../../shared/db", () => ({ getDb: async () => fx.db }));

describe.skipIf(process.env.WARDIA_LOCAL_QA !== "1")("Local accounts on isolated MySQL", () => {
  beforeAll(async () => { fx = await fixtureDb(); });
  afterAll(async () => { await fx?.pool.end(); });
  const req = (token: string) => ({ headers: { authorization: "Bearer " + token } }) as any;
  const admin = { id: 99001, role: "admin" };
  const adminAuth = authRouter.createCaller({ user: admin } as any);
  const adminUsers = usersRouter.createCaller({ user: admin } as any);
  const password = "temporaryTest";
  const next = "newTemporaryTest";
  const profile = (username: string) => ({ username, password, name: "QA", role: "supervisor" as const });
  const watch = async (token: string) => {
    const response = Object.assign(new EventEmitter(), {
      set: vi.fn(), write: vi.fn(), end: vi.fn(() => { response.emit("close"); }),
    });
    await sessionEvents(req(token), response as any);
    expect(response.write).toHaveBeenCalled();
    return response;
  };

  it("migrates an existing users table while preserving logins and allowing multiple null emails", async () => {
    const connection = await fx.pool.getConnection();
    try {
      await connection.query("CREATE TEMPORARY TABLE qa_account_migration (id INT PRIMARY KEY, email VARCHAR(320))");
      await connection.query("INSERT INTO qa_account_migration VALUES (1,NULL),(2,NULL),(3,'account@example.org')");
      const sql = await readFile("drizzle/0022_account_sessions.sql", "utf8");
      for (const statement of sql.split(";").map(s => s.trim()).filter(Boolean)) {
        expect(statement).toContain("`users`");
        await connection.query(statement.replace("`users`", "`qa_account_migration`"));
      }
      const [rows] = await connection.query("SELECT id,email,sessionVersion FROM qa_account_migration ORDER BY id");
      expect(rows).toEqual([
        { id: 1, email: null, sessionVersion: 0 }, { id: 2, email: null, sessionVersion: 0 },
        { id: 3, email: "account@example.org", sessionVersion: 0 },
      ]);
      await expect(connection.query("INSERT INTO qa_account_migration(id,email) VALUES (4,'account@example.org')"))
        .rejects.toMatchObject({ code: "ER_DUP_ENTRY" });
    } finally {
      connection.release();
    }
  });

  it("keeps the account ID, role and password on rename, then revokes sessions on reset", async () => {
    const user = await registerUser(profile("renameQA"));
    const previous = await loginUser("renameQA", password);
    const update = { userId: user.id, username: "00999", name: "New Name", email: "RENAMED@example.org" };
    await adminAuth.editAccount({ ...update, newPassword: "", confirmPassword: "" });
    expect(await authenticateRequest(req(previous.sessionToken))).toMatchObject({
      id: user.id, username: "00999", role: "supervisor", openId: user.openId,
    });
    expect((await loginUser("renamed@example.org", password)).user.id).toBe(user.id);
    await expect(loginUser("renameQA", password)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await expect(adminAuth.editAccount({ ...update, newPassword: next, confirmPassword: "doesNotMatch" }))
      .rejects.toMatchObject({ code: "BAD_REQUEST" });
    await adminAuth.editAccount({ ...update, email: "", newPassword: next, confirmPassword: next });
    expect(await authenticateRequest(req(previous.sessionToken))).toBeNull();
    await expect(loginUser("00999", password)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect((await loginUser("00999", next)).user.email).toBeNull();
    const logs = await fx.db.select().from(auditLogs).where(and(
      eq(auditLogs.entityType, "users"), eq(auditLogs.entityId, user.id),
    ));
    expect(logs).toHaveLength(2);
    for (const sensitive of [password, next, "passwordHash", "$2b$"]) {
      expect(JSON.stringify(logs)).not.toContain(sensitive);
    }
  });

  it("requires the current password, rejects targeting other users and clears all personal sessions", async () => {
    const user = await registerUser(profile("personalQA"));
    const before = await loginUser("personalQA", password);
    const screen = await watch(before.sessionToken);
    const clearCookie = vi.fn();
    const caller = authRouter.createCaller({ user, req: req(before.sessionToken), res: { clearCookie } } as any);
    const input = { currentPassword: password, newPassword: next, confirmPassword: next };
    await expect(caller.changePassword({ ...input, currentPassword: "wrongPass" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(caller.changePassword({ ...input, userId: 3 } as any)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(caller.editAccount({ userId: user.id, username: "self", name: "Self" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(screen.end).not.toHaveBeenCalled();
    await caller.changePassword(input);
    expect(screen.end).toHaveBeenCalledWith("data: revoked\n\n");
    expect(clearCookie).toHaveBeenCalled();
    expect(await authenticateRequest(req(before.sessionToken))).toBeNull();
    await expect(caller.changePassword(input)).rejects.toMatchObject({ code: "CONFLICT" });
    expect((await loginUser("personalQA", next)).user.id).toBe(user.id);
  });

  it("notifies both devices and rejects old sessions after reactivation and archival", async () => {
    const user = await registerUser(profile("disableQA"));
    const { sessionToken } = await loginUser("disableQA", password);
    const devices = await Promise.all([watch(sessionToken), watch(sessionToken)]);
    await adminUsers.updateStatus({ userId: user.id, isActive: false });
    for (const device of devices) expect(device.end).toHaveBeenCalledWith("data: revoked\n\n");
    await expect(loginUser("disableQA", password)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await adminUsers.updateStatus({ userId: user.id, isActive: true });
    expect(await authenticateRequest(req(sessionToken))).toBeNull();
    const fresh = await loginUser("disableQA", password);
    expect(await authenticateRequest(req(fresh.sessionToken))).toMatchObject({ id: user.id });
    await adminUsers.archiveSupervisor({ userId: user.id });
    await adminUsers.updateStatus({ userId: user.id, isActive: true });
    expect(await authenticateRequest(req(fresh.sessionToken))).toBeNull();
  });

  it("protects other users' login names and emails, and prevents bypassing own verification", async () => {
    const user = await registerUser(profile("uniqueQA"));
    await registerUser({ ...profile("reservedQA"), email: "reserved@example.org" });
    const update = { userId: user.id, username: "uniqueQA", name: "Test" };
    await expect(adminAuth.editAccount({ ...update, username: "RESERVEDqa" })).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(adminAuth.editAccount({ ...update, email: "Reserved@example.org" })).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(adminAuth.editAccount({ ...update, userId: admin.id, newPassword: next, confirmPassword: next }))
      .rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(adminUsers.updateStatus({ userId: admin.id, isActive: false })).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it.each([
    ["001234", "٠٠١٢٣٤", "7654321"],
    ["Staff", "STAFF", "testpass"],
    ["staff23", "Staff23", "Test1234"],
    ["موظف", "موظف", "1234567"],
  ])("creates a separate account without email and signs in as %s", async (username, login, password) => {
    const caller = authRouter.createCaller({
      user: { id: 1, role: "admin" }, req: { protocol: "http", headers: {} }, res: { cookie: vi.fn() },
    } as any);
    const { user } = await caller.register({ username, password, name: "حساب اختبار", role: "supervisor" });
    expect(user).toMatchObject({ username: username.toLowerCase(), email: null, role: "supervisor" });
    expect(user).not.toHaveProperty("passwordHash");
    const signedIn = await caller.login({ email: login, password });
    expect(signedIn.user.id).toBe(user.id);
    expect(signedIn.user).not.toHaveProperty("passwordHash");
  });

  it("preserves legacy email-only login and allows either identifier for new accounts", async () => {
    const password = "testXYZ1";
    await fx.db.insert(users).values({
      openId: "local_legacy@example.org", email: "legacy@example.org",
      passwordHash: await hashPassword(password), role: "worker",
    });
    expect((await loginUser("LEGACY@example.org", password)).user.username).toBeNull();
    const input = { username: "test678", email: "new@example.org", name: "Test", password };
    const user = await registerUser(input);
    for (const login of [input.username, input.email]) {
      expect((await loginUser(login, password)).user.id).toBe(user.id);
    }
    await expect(registerUser({ ...input, email: "LEGACY@example.org", username: "another" }))
      .rejects.toMatchObject({ code: "CONFLICT" });
  });

  it.each(["username", "email"])("rejects simultaneous duplicate %s without replacing credentials", async key => {
    const inputs = [
      { username: "race" + key, name: "One", role: "worker", password: "firstXYZ" },
      { username: key === "username" ? "RACEUSERNAME" : "other", name: "Two", role: "supervisor", password: "secondXYZ" },
    ] as const;
    const results = await Promise.allSettled(inputs.map(input => registerUser({
      ...input, email: key === "email" ? "concurrent@example.org" : undefined,
    })));
    expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1);
    const winner = results.findIndex(r => r.status === "fulfilled");
    expect(results[1 - winner]).toMatchObject({ status: "rejected", reason: { code: "CONFLICT" } });
    const account = inputs[winner];
    const { user } = await loginUser(account.username, account.password);
    expect(user.role).toBe(account.role);
    await expect(loginUser(account.username, inputs[1 - winner].password))
      .rejects.toMatchObject({ code: "UNAUTHORIZED" });
  });
});
