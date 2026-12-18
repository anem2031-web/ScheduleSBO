import { afterEach, describe, expect, it, vi } from "vitest";
import { SignJWT } from "jose";
import { nextSessionDeadline } from "../../../shared/session-deadline";
import { createSessionToken, verifyToken } from "./auth.service";

vi.mock("../../_core/env", () => ({ ENV: { cookieSecret: "session-deadline-test" } }));

describe("Daily sign-out at 06:00 in Riyadh", () => {
  afterEach(() => { vi.useRealTimers(); });
  it.each([
    ["2026-12-31T02:59:59.999Z", "2026-12-31T03:00:00.000Z"],
    ["2026-12-31T03:00:00.000Z", "2027-01-01T03:00:00.000Z"],
    ["2026-12-31T21:01:00.000Z", "2027-01-01T03:00:00.000Z"],
  ])("ends a session issued at %s at the next cutoff", async (start, expected) => {
    vi.useFakeTimers({ toFake: ["Date"] }).setSystemTime(new Date(start));
    const end = Date.parse(expected);
    expect(nextSessionDeadline()).toBe(end);
    const token = await createSessionToken(8, 3);
    expect(await verifyToken(token)).toMatchObject({ expiresAt: end, sessionVersion: 3 });
    vi.setSystemTime(end);
    expect(await verifyToken(token)).toBeNull();
  });
  it("limits legacy seven-day tokens to their first 06:00 boundary", async () => {
    const issued = Date.parse("2026-12-13T02:55:00Z");
    vi.useFakeTimers({ toFake: ["Date"] }).setSystemTime(issued);
    const token = await new SignJWT({ userId: 9, type: "session" })
      .setProtectedHeader({ alg: "HS256" }).setExpirationTime(issued / 1000 + 7 * 86400)
      .sign(new TextEncoder().encode("session-deadline-test"));
    expect(await verifyToken(token)).toMatchObject({ sessionVersion: 0 });
    vi.setSystemTime(issued + 300_000);
    expect(await verifyToken(token)).toBeNull();
  });
});
