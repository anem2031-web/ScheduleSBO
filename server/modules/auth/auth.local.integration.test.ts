import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { users } from "../../../drizzle/schema";
import { fixtureDb } from "../../shared/isolated-qa";
import { authRouter } from "./auth.router";
import { hashPassword, loginUser, registerUser } from "./auth.service";

let fx: Awaited<ReturnType<typeof fixtureDb>>;
vi.mock("../../shared/db", () => ({ getDb: async () => fx.db }));

describe.skipIf(process.env.WARDIA_LOCAL_QA !== "1")("Local accounts on isolated MySQL", () => {
  beforeAll(async () => { fx = await fixtureDb(); });
  afterAll(async () => { await fx?.pool.end(); });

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
