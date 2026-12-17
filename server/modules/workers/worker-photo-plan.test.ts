import { describe, expect, it } from "vitest";
import { photoPlan, type Card } from "../../../scripts/worker-photo-plan";

const card: Card = {
  workerId: 1, employeeId: "001", fingerprintId: "001", isActive: 1,
  linkId: "link", devicePin: "001", deviceName: "Example  Worker", status: "active",
};
const manual = { ...card, linkId: null, devicePin: null, deviceName: null };
const photo = { pin: "001", name: "EXAMPLE Worker", sha: "a".repeat(64), jpeg: "fixture" };
const request = { photos: [photo], confirmed: [] as string[], apply: "" };

describe("worker photo import plan", () => {
  it("uses an exact active identity, ignores unknown photos and never overwrites", () => {
    const result = photoPlan(request, [card], []);
    expect(result.inserts).toEqual([{ workerId: 1, employeeId: "001",
      pin: "001", linkId: "link", sha: photo.sha, jpeg: photo.jpeg }]);
    expect(photoPlan(request, [card], result.inserts)).toMatchObject({ unchanged: 1, inserts: [] });
    expect(() => photoPlan(request, [card], [{ ...result.inserts[0], sha: "other" }])).toThrow();
    expect(photoPlan(request, [], []).skipped).toEqual(["001"]);
  });
  it("skips inactive, mismatched or ambiguous identities", () => {
    for (const changes of [{ deviceName: "Different" }, { devicePin: "1" },
      { isActive: 0 }, { status: "terminated" }, { fingerprintId: null }]) {
      expect(photoPlan(request, [{ ...card, ...changes }], []).inserts).toHaveLength(0);
    }
    const collision = { ...card, workerId: 2, employeeId: "002" };
    expect(photoPlan(request, [card, collision], []).inserts).toHaveLength(0);
  });
  it("requires a confirmed mapping if the card has no link", () => {
    expect(photoPlan(request, [manual], []).skipped).toEqual(["001"]);
    const other = { ...request, photos: [{ ...photo, pin: "009" }], confirmed: ["009:001"] };
    expect(photoPlan(other, [manual], []).inserts[0]).toMatchObject({
      workerId: 1, employeeId: "001", pin: "009", linkId: null,
    });
    expect(() => photoPlan(other, [card], [])).toThrow();
    expect(() => photoPlan(other, [manual, { ...card, employeeId: "009" }], [])).toThrow();
  });
  it("blocks duplicate identities and pins and binds the digest to the exact plan", () => {
    for (const changes of [{ pin: "002" }, { sha: "b".repeat(64) }]) {
      expect(() => photoPlan({ ...request, photos: [photo, { ...photo, ...changes }] }, [card], [])).toThrow();
    }
    const original = photoPlan(request, [card], []).digest;
    expect(photoPlan(request, [{ ...card, linkId: "new" }], []).digest).not.toBe(original);
  });
});
