import { afterEach, expect, it, vi } from "vitest";
import { isRestImportMove, restImportWindow } from "./rest-import-window";

afterEach(() => vi.unstubAllEnvs());
const now = new Date("2026-12-10T10:00:00Z");
const thisWeek = new Date("2026-12-15T10:00:00Z");
it("isolates the two flags and restricts the new window to administrators", () => {
  vi.stubEnv("REST_IMPORT_20261206_ENABLED", "true");
  vi.stubEnv("REST_IMPORT_20261213_ENABLED", "");
  expect(restImportWindow("admin", thisWeek)).toBeNull();
  vi.stubEnv("REST_IMPORT_20261213_ENABLED", "true");
  for (const role of ["supervisor", "hr_admin", "worker"]) {
    expect(restImportWindow(role, thisWeek)).toBeNull();
  }
  const week = restImportWindow("admin", thisWeek);
  expect(week).toEqual({ from: "2026-12-13", to: "2026-12-19" });
  expect(isRestImportMove(week, "2026-12-18", "2026-12-13")).toBe(true);
  expect(isRestImportMove(week, "2026-12-12", "2026-12-13")).toBe(false);
  expect(isRestImportMove(week, "2026-12-18", "2026-12-20")).toBe(false);
  vi.stubEnv("REST_IMPORT_20261213_ENABLED", "false");
  expect(restImportWindow("admin", thisWeek)).toBeNull();
});
it("opens and closes at Riyadh midnight for the December 13 roster only", () => {
  vi.stubEnv("REST_IMPORT_20261206_ENABLED", "false");
  vi.stubEnv("REST_IMPORT_20261213_ENABLED", "true");
  const at = (utc: string) => restImportWindow("admin", new Date(utc));
  expect(at("2026-12-12T20:59:59.999Z")).toBeNull();
  expect(at("2026-12-12T21:00:00Z")?.from).toBe("2026-12-13");
  expect(at("2026-12-19T20:59:59.999Z")?.to).toBe("2026-12-19");
  expect(at("2026-12-19T21:00:00Z")).toBeNull();
});
it("is off by default", () => {
  vi.stubEnv("REST_IMPORT_20261206_ENABLED", "");
  expect(restImportWindow("admin", now)).toBeNull();
});
it("only permits admin within the import dates", () => {
  vi.stubEnv("REST_IMPORT_20261206_ENABLED", "true");
  expect(restImportWindow("supervisor", now)).toBeNull();
  expect(restImportWindow("hr_admin", now)).toBeNull();
  const window = restImportWindow("admin", now);
  expect(isRestImportMove(window, "2026-12-07", "2026-12-06")).toBe(true);
  expect(isRestImportMove(window, "2026-12-05", "2026-12-06")).toBe(false);
  expect(isRestImportMove(window, "2026-12-07", "2026-12-13")).toBe(false);
  expect(isRestImportMove(window, "2026-12-07", "2026-12-07")).toBe(false);
});
it("expires at Riyadh midnight and can be disabled earlier", () => {
  vi.stubEnv("REST_IMPORT_20261206_ENABLED", "true");
  expect(restImportWindow("admin", new Date("2026-12-12T20:59:59Z"))).not.toBeNull();
  expect(restImportWindow("admin", new Date("2026-12-12T21:00:00Z"))).toBeNull();
  vi.stubEnv("REST_IMPORT_20261206_ENABLED", "false");
  expect(restImportWindow("admin", now)).toBeNull();
});
