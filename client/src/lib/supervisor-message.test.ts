import { describe, expect, it } from "vitest";
import { supervisorMessage } from "./supervisor-message";

describe("supervisor messages", () => {
  it("preserves the original workflow reason and localizes post-punch instructions", () => {
    const raw = "سُجّلت بصمة حضور لهذه الفترة. تغيير بداية الفترة أو إلغاؤها يتطلب اعتماد الشؤون الإدارية مع توضيح السبب.";
    expect(supervisorMessage(raw, "ar")).toBe(raw);
    expect(supervisorMessage(raw, "en")).toContain("HR approval");
    expect(supervisorMessage(raw, "ur")).toContain("انتظامیہ");
  });
  it("keeps dates and leaves unexpected diagnostics intact", () => {
    const raw = "تداخل فترات العامل يوم 2026-12-20، بما فيها فترات المشرفين الآخرين";
    for (const lang of ["en", "ur"] as const) {
      expect(supervisorMessage(raw, lang)).toContain("2026-12-20");
      expect(supervisorMessage(raw, lang)).not.toContain("تداخل");
      expect(supervisorMessage("UNKNOWN #123", lang)).toBe("UNKNOWN #123");
    }
  });
});
