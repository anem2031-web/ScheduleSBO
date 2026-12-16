import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ getDb: vi.fn() }));
vi.mock("../../shared/db", () => ({ getDb: mocks.getDb }));
import { correctImportStart } from "./supervisor-assignments.service";

const actor = { id: 1, role: "admin" };
const now = new Date("2026-12-10T09:00:00Z");
const reason = "مطابقة بداية الإشراف مع جدول 6–12 ديسمبر بطلب المالك";
const link = { id: 7, workerId: 9, supervisorId: 2, assignmentType: "secondary", effectiveFrom: new Date("2026-12-09T10:00:00Z"), effectiveTo: null };
function fixture(record = link, overlaps: object[] = [], active = true) {
  const results = [[record], [{ role: "supervisor", isActive: active }], overlaps];
  const values = vi.fn().mockResolvedValue(undefined);
  const write = vi.fn().mockResolvedValue(undefined);
  const tx = {
    select: vi.fn(() => {
      const value = results.shift();
      const chain: any = { from: () => chain, where: () => chain, for: () => Promise.resolve(value), then: (ok: any, fail: any) => Promise.resolve(value).then(ok, fail) };
      return chain;
    }),
    update: vi.fn(() => ({ set: (v: unknown) => ({ where: () => write(v) }) })),
    insert: vi.fn(() => ({ values })),
  };
  mocks.getDb.mockResolvedValue({ transaction: (fn: any) => fn(tx) });
  return { tx, write, values };
}
beforeEach(() => { vi.resetAllMocks(); vi.stubEnv("REST_IMPORT_20261206_ENABLED", "true"); });
afterEach(() => vi.unstubAllEnvs());

describe("audited supervisor start correction for December import", () => {
  it("only backdates the new week link to December 13 under the separate flag", async () => {
    const date = new Date("2026-12-15T12:00:00Z");
    const f = fixture({ ...link, effectiveFrom: date });
    const note = "مطابقة الربط مع جدول الملقا للأسبوع 13–19 ديسمبر";
    vi.stubEnv("REST_IMPORT_20261213_ENABLED", "false");
    await expect(correctImportStart(actor, 7, note, date)).rejects.toThrow("غير متاح");
    vi.stubEnv("REST_IMPORT_20261213_ENABLED", "true");
    await correctImportStart(actor, 7, note, date);
    expect(f.write).toHaveBeenCalledWith({ effectiveFrom: new Date("2026-12-13T00:00:00Z") });
    expect(f.values).toHaveBeenCalledWith(expect.objectContaining({ reason: note, performedBy: 1 }));
    expect(f.write).toHaveBeenCalledOnce();
  });
  it("corrects only the start date and records previous/new values atomically", async () => {
    const f = fixture();
    await expect(correctImportStart(actor, 7, reason, now)).resolves.toMatchObject({ id: 7, effectiveFrom: new Date("2026-12-06T00:00:00Z") });
    expect(f.write).toHaveBeenCalledWith({ effectiveFrom: new Date("2026-12-06T00:00:00Z") });
    expect(f.values).toHaveBeenCalledWith(expect.objectContaining({ entityId: 7, performedBy: 1, reason, oldValues: JSON.stringify({ effectiveFrom: link.effectiveFrom }) }));
  });
  it.each(["supervisor", "hr_admin"])("rejects %s even with the flag", async (role) => {
    await expect(correctImportStart({ ...actor, role }, 7, reason, now)).rejects.toThrow("غير متاح");
    expect(mocks.getDb).not.toHaveBeenCalled();
  });
  it("rejects disabled or expired exceptions", async () => {
    vi.stubEnv("REST_IMPORT_20261206_ENABLED", "false");
    await expect(correctImportStart(actor, 7, reason, now)).rejects.toThrow("غير متاح");
    vi.stubEnv("REST_IMPORT_20261206_ENABLED", "true");
    await expect(correctImportStart(actor, 7, reason, new Date("2026-12-12T21:00:00Z"))).rejects.toThrow("غير متاح");
    expect(mocks.getDb).not.toHaveBeenCalled();
  });
  it("does not rewrite or duplicate audit for an already covered week", async () => {
    const f = fixture({ ...link, effectiveFrom: new Date("2026-12-06T00:00:00Z") });
    await correctImportStart(actor, 7, reason, now);
    expect(f.write).not.toHaveBeenCalled(); expect(f.values).not.toHaveBeenCalled();
  });
  it("rejects ended links, future links and inactive supervisors", async () => {
    for (const record of [{ ...link, effectiveTo: now }, { ...link, effectiveFrom: new Date("2026-12-14T00:00:00Z") }]) {
      const f = fixture(record as typeof link);
      await expect(correctImportStart(actor, 7, reason, now)).rejects.toThrow("خارج أسبوع");
      expect(f.write).not.toHaveBeenCalled();
    }
    const f = fixture(link, [], false);
    await expect(correctImportStart(actor, 7, reason, now)).rejects.toThrow("غير نشط");
    expect(f.write).not.toHaveBeenCalled();
  });
  it("preserves primary history and rejects an overlapping primary link", async () => {
    const f = fixture({ ...link, assignmentType: "primary" }, [{ id: 6 }]);
    await expect(correctImportStart(actor, 7, reason, now)).rejects.toThrow("ربط أساسي آخر");
    expect(f.write).not.toHaveBeenCalled();
  });
  it("allows the first primary link of a newly entered worker", async () => {
    const f = fixture({ ...link, assignmentType: "primary" });
    await correctImportStart(actor, 7, reason, now);
    expect(f.write).toHaveBeenCalledOnce();
  });
});
