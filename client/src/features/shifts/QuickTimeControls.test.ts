import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { nudgeShiftTime, QuickTimeControls } from "./QuickTimeControls";

const shift = { startTime: "15:00", endTime: "00:30" };

afterEach(() => vi.unstubAllGlobals());

function render(value = shift, disabled = false) {
  vi.stubGlobal("React", React);
  return renderToStaticMarkup(
    React.createElement(QuickTimeControls, {
      language: "ar",
      value,
      disabled,
      onChange: vi.fn(),
    }),
  );
}

describe("quick shift time controls", () => {
  it("changes only the selected endpoint and keeps the original intact", () => {
    const value = Object.freeze(shift);
    expect(nudgeShiftTime(value, "startTime", -15)).toEqual({
      startTime: "14:45",
      endTime: "00:30",
    });
    expect(nudgeShiftTime(value, "endTime", 30)).toEqual({
      startTime: "15:00",
      endTime: "01:00",
    });
  });

  it("moves both times across midnight without changing duration", () => {
    const before = { startTime: "14:15", endTime: "23:45" };
    const after = nudgeShiftTime(before, "both", 30)!;
    expect(after).toEqual({ startTime: "14:45", endTime: "00:15" });
    expect(nudgeShiftTime(after, "both", -30)).toEqual(before);
    expect(render(before)).not.toContain("اليوم التالي");
    expect(render(after)).toContain("اليوم التالي");
    expect(render(after)).toContain("09:30");
  });

  it("permits 04:30 as an end but prevents stepping into another work date", () => {
    const closing = { startTime: "00:15", endTime: "04:30" };
    expect(nudgeShiftTime(closing, "both", 30)).toBeNull();
    expect(nudgeShiftTime(closing, "endTime", -15)?.endTime).toBe("04:15");
    expect(
      nudgeShiftTime({ startTime: "04:30", endTime: "09:00" }, "both", -30),
    ).toBeNull();
    expect(render(closing)).toContain("04:15");
    expect(render(closing).match(/title="اليوم التالي"/g)).toHaveLength(2);
  });

  it("does not invent a duration for incomplete input or equal times", () => {
    const incomplete = { ...shift, startTime: "" };
    expect(nudgeShiftTime(incomplete, "both", 30)).toBeNull();
    expect(render(incomplete)).toContain("—");
    expect(render({ startTime: "04:30", endTime: "04:30" })).toContain("—");
  });

  it("provides labelled native time inputs and disables all controls while saving", () => {
    const html = render(shift, true);
    expect(html).toContain("بداية الدوام");
    expect(html).toContain("نهاية الدوام");
    expect(html.match(/type="time"/g)).toHaveLength(2);
    expect(html.match(/type="button"/g)).toHaveLength(10);
    expect(html.match(/disabled=""/g)).toHaveLength(12);
  });
});
