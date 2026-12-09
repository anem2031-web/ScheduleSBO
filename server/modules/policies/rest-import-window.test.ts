import { afterEach, expect, it, vi } from "vitest";
import { isRestImportMove, restImportWindow } from "./rest-import-window";

afterEach(() => vi.unstubAllEnvs());
const now = new Date("2026-12-10T10:00:00Z");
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
