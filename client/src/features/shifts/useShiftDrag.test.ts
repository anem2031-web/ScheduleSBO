import { afterEach, describe, expect, it, vi } from "vitest";
import { listenForShiftDrag } from "./useShiftDrag";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function setup(touch = false, mode: "copy" | "fill" = "copy", rtl = false) {
  vi.useFakeTimers();
  const win = Object.assign(new EventTarget(), {
    setTimeout,
    clearTimeout,
    requestAnimationFrame: (run: () => void) => setTimeout(run, 16),
    cancelAnimationFrame: clearTimeout,
  });
  const scroller = {
    scrollWidth: 1100,
    clientWidth: 500,
    scrollLeft: 0,
    getBoundingClientRect: () => ({ left: 0, right: 500 }),
  };
  const cell = { dataset: { shiftWorker: "8", shiftDate: "2026-12-14" } };
  const row = {
    cells: [
      {
        getBoundingClientRect: () =>
          rtl ? { left: 360, right: 500 } : { left: 0, right: 140 },
      },
    ],
    contains: vi.fn(() => true),
    closest: () => scroller,
  };
  const origin = { dataset: { shiftWorker: "8", shiftDate: "2026-12-13" } };
  const source = {
    isConnected: true,
    closest: (selector: string) => (selector === "tr" ? row : origin),
  };
  const elementFromPoint = vi.fn(() => ({ closest: () => cell }));
  vi.stubGlobal("document", { elementFromPoint });
  vi.stubGlobal("window", win);
  vi.stubGlobal("getComputedStyle", () => ({ direction: rtl ? "rtl" : "ltr" }));
  const preview = vi.fn(),
    drop = vi.fn(),
    invalid = vi.fn();
  const session = listenForShiftDrag("2026-12-13", preview, drop, invalid);
  const shift = { workerId: 8, periodId: 62, sourceDate: "2026-12-13", mode };
  session.begin({
    source: source as unknown as HTMLElement,
    start: { clientX: 210, clientY: 120 },
    id: 1,
    touch,
    shift,
  });
  function fire(type: string, clientX = 310, id = 1) {
    const point = { identifier: id, clientX, clientY: 120 };
    const event = Object.assign(new Event(type, { cancelable: true }), {
      ...point,
      pointerId: id,
      key: "Escape",
      detail: 1,
      touches: [point],
      changedTouches: [point],
    });
    win.dispatchEvent(event);
    return event.defaultPrevented;
  }
  return {
    session,
    source,
    cell,
    row,
    scroller,
    shift,
    preview,
    drop,
    invalid,
    fire,
  };
}

describe("Shift card drag and fill", () => {
  it("leaves a simple click alone, including small pointer movement", () => {
    const { preview, drop, fire } = setup();
    fire("pointermove", 213);
    fire("pointerup", 213);
    expect(fire("click")).toBe(false);
    expect(preview).not.toHaveBeenCalled();
    expect(drop).not.toHaveBeenCalled();
  });

  it.each(["copy", "fill"] as const)(
    "previews and drops %s at the release position only once",
    (mode) => {
      const { preview, drop, invalid, shift, cell, fire } = setup(false, mode);
      fire("pointermove");
      vi.advanceTimersByTime(16);
      expect(preview).toHaveBeenLastCalledWith({
        ...shift,
        targetDate: "2026-12-14",
      });
      cell.dataset.shiftDate = "2026-12-18";
      fire("pointerup", 320, 2);
      expect(drop).not.toHaveBeenCalled();
      fire("pointerup", 320);
      fire("pointerup", 320);
      expect(drop).toHaveBeenCalledTimes(1);
      expect(drop).toHaveBeenCalledWith({ ...shift, targetDate: "2026-12-18" });
      expect(invalid).not.toHaveBeenCalled();
      expect(preview).toHaveBeenLastCalledWith(null);
      expect(fire("click")).toBe(true);
      expect(fire("click")).toBe(false);
    },
  );

  it.each(["worker", "row", "week", "missing"])(
    "will not drop on a different or invalid %s",
    (change) => {
      const { cell, row, fire, drop, invalid } = setup();
      fire("pointermove");
      if (change === "worker") cell.dataset.shiftWorker = "23";
      if (change === "row") row.contains.mockReturnValue(false);
      if (change === "week") cell.dataset.shiftDate = "2026-12-20";
      if (change === "missing") cell.dataset.shiftDate = "";
      fire("pointerup");
      expect(drop).not.toHaveBeenCalled();
      expect(invalid).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    "keydown",
    "pointercancel",
    "blur",
    "unmount",
    "detached",
    "same cell",
  ])("aborts safely on %s", (action) => {
    const { fire, source, cell, drop, invalid, preview, session } = setup();
    fire("pointermove");
    if (action === "unmount") session.dispose();
    else if (action === "detached") source.isConnected = false;
    else if (action === "same cell") cell.dataset.shiftDate = "2026-12-13";
    else fire(action);
    fire("pointerup");
    vi.advanceTimersByTime(40);
    expect(drop).not.toHaveBeenCalled();
    expect(invalid).not.toHaveBeenCalled();
    expect(preview).toHaveBeenLastCalledWith(null);
    fire("pointerdown");
    expect(fire("click")).toBe(false);
  });

  it("preserves a touch swipe before activation", () => {
    const { preview, fire, drop } = setup(true);
    expect(fire("touchmove")).toBe(false);
    vi.advanceTimersByTime(500);
    expect(fire("touchend")).toBe(false);
    expect(preview).not.toHaveBeenCalled();
    expect(drop).not.toHaveBeenCalled();
  });

  it("accepts one long-press drag, suppresses scrolling and ignores duplicate pointer events", () => {
    const { preview, fire, drop } = setup(true);
    vi.advanceTimersByTime(400);
    expect(preview).toHaveBeenCalledTimes(1);
    expect(fire("touchmove")).toBe(true);
    fire("pointerup");
    expect(drop).not.toHaveBeenCalled();
    expect(fire("touchend")).toBe(true);
    expect(drop).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])(
    "scrolls at the edge of the sticky name column, RTL %s",
    (rtl) => {
      const { fire, scroller } = setup(true, "fill", rtl);
      vi.advanceTimersByTime(400);
      fire("touchmove", rtl ? 355 : 145);
      vi.advanceTimersByTime(32);
      const position = scroller.scrollLeft;
      expect(Math.sign(position)).toBe(rtl ? 1 : -1);
      fire("touchcancel");
      vi.advanceTimersByTime(64);
      expect(scroller.scrollLeft).toBe(position);
    },
  );
});
