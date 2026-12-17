import { useLayoutEffect, useRef, useState, type HTMLAttributes } from "react";
import { isCalendarDate, sundayOf } from "@shared/weekly-schedule";

export type ShiftDrag = {
  workerId: number;
  sourceDate: string;
  periodId: number;
  mode: "copy" | "fill";
  targetDate: string;
};

type Options = {
  workerId: number | null;
  weekStart: string;
  enabled: boolean;
  onDrop: (drag: ShiftDrag) => void;
  onInvalid: () => void;
};
type Point = Pick<PointerEvent, "clientX" | "clientY">;
type Press = {
  source: HTMLElement;
  start: Point;
  touch: boolean;
  id: number;
  shift: Omit<ShiftDrag, "targetDate">;
};

// A click may be dispatched after pointerup even if opening the preview
// unmounts the grid. A new press or keyboard activation must still work.
function suppressDragClick() {
  const controller = new AbortController();
  const options = { capture: true, signal: controller.signal };
  const clear = () => controller.abort();
  window.addEventListener("pointerdown", clear, options);
  window.addEventListener(
    "click",
    (event) => {
      if (!event.detail) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      clear();
    },
    options,
  );
  window.setTimeout(clear, 450);
}

function scrollStep(
  scroller: HTMLElement,
  row: HTMLTableRowElement,
  x: number,
) {
  if (scroller.scrollWidth <= scroller.clientWidth) return 0;
  const viewport = scroller.getBoundingClientRect();
  // The sticky name column hides the start of the scrollable area.
  const name = row.cells[0].getBoundingClientRect();
  const rtl = getComputedStyle(scroller).direction === "rtl";
  const left = rtl ? viewport.left : name.right;
  const right = rtl ? name.left : viewport.right;
  const edge = Math.min(40, (right - left) / 4);
  if (x < left || x > right || edge <= 0) return 0;
  if (x < left + edge) return -Math.ceil((left + edge - x) / 3);
  if (x > right - edge) return Math.ceil((x - right + edge) / 3);
  return 0;
}

/** One controller per selected row. Touch needs a non-passive move listener
 * installed before the press so that a long hold can take over from scrolling. */
export function listenForShiftDrag(
  weekStart: string,
  preview: (value: ShiftDrag | null) => void,
  drop: Options["onDrop"],
  invalid: Options["onInvalid"],
) {
  const listeners = new AbortController();
  const options = { capture: true, signal: listeners.signal };
  let press: Press | undefined;
  let active: ShiftDrag | undefined;
  let hold: number | undefined;
  let frame: number | undefined;
  let point: Point;

  const cancel = () => {
    window.clearTimeout(hold);
    if (frame != null) window.cancelAnimationFrame(frame);
    frame = undefined;
    if (press && !press.touch && press.source.hasPointerCapture?.(press.id)) {
      press.source.releasePointerCapture(press.id);
    }
    press = undefined;
    if (active) {
      active = undefined;
      suppressDragClick();
      preview(null);
    }
  };

  const activate = () => {
    if (!press?.source.isConnected) return cancel();
    if (!press.touch) press.source.setPointerCapture?.(press.id);
    active = { ...press.shift, targetDate: press.shift.sourceDate };
    preview(active);
  };
  const begin = (next: Press) => {
    cancel();
    const cell = next.source.closest<HTMLElement>(
      "[data-shift-worker][data-shift-date]",
    );
    if (
      cell?.dataset.shiftWorker !== String(next.shift.workerId) ||
      cell.dataset.shiftDate !== next.shift.sourceDate
    )
      return;
    press = next;
    if (press.touch) hold = window.setTimeout(activate, 380);
  };
  const target = (p: Point, row: HTMLTableRowElement) => {
    const cell = document
      .elementFromPoint(p.clientX, p.clientY)
      ?.closest<HTMLElement>("[data-shift-worker][data-shift-date]");
    if (
      !cell ||
      !row.contains(cell) ||
      cell.dataset.shiftWorker !== String(active?.workerId)
    )
      return;
    const date = cell.dataset.shiftDate;
    return date && isCalendarDate(date) && sundayOf(date) === weekStart
      ? date
      : undefined;
  };
  const hover = () => {
    frame = undefined;
    const row = press?.source.closest("tr");
    if (!active || !row || !press?.source.isConnected) return cancel();
    const date = target(point, row);
    const targetDate = date ?? active.sourceDate;
    if (targetDate !== active.targetDate) {
      active = { ...active, targetDate };
      preview(active);
    }
    const scroller = row.closest<HTMLElement>(".sv-scroll");
    if (!scroller || !date) return;
    const before = scroller.scrollLeft;
    const dx = scrollStep(scroller, row, point.clientX);
    if (!dx) return;
    scroller.scrollLeft += dx;
    if (scroller.scrollLeft !== before)
      frame = window.requestAnimationFrame(hover);
  };
  const move = (p: Point, event: Event) => {
    if (!press) return;
    if (!active) {
      const delta = Math.hypot(
        p.clientX - press.start.clientX,
        p.clientY - press.start.clientY,
      );
      if (delta < (press.touch ? 9 : 5)) return;
      if (press.touch) return cancel(); // Swipe before the hold scrolls normally.
      activate();
    }
    if (event.cancelable) event.preventDefault();
    point = p;
    if (frame == null) frame = window.requestAnimationFrame(hover);
  };
  const end = (p: Point, event: Event) => {
    const drag = active;
    const row = press?.source.closest("tr");
    if (!drag || !row || !press?.source.isConnected) return cancel();
    if (event.cancelable) event.preventDefault();
    const targetDate = target(p, row);
    cancel();
    if (!targetDate) invalid();
    else if (targetDate !== drag.sourceDate) drop({ ...drag, targetDate });
  };

  window.addEventListener(
    "pointermove",
    (e) => {
      if (press && !press.touch && e.pointerId === press.id) {
        if (e.buttons === 0) return cancel();
        move(e, e);
      }
    },
    options,
  );
  window.addEventListener(
    "pointerup",
    (e) => {
      if (press && !press.touch && e.pointerId === press.id) end(e, e);
    },
    options,
  );
  window.addEventListener(
    "pointercancel",
    (e) => {
      if (press && !press.touch && e.pointerId === press.id) cancel();
    },
    options,
  );
  window.addEventListener(
    "touchstart",
    (e) => {
      if (e.touches.length > 1) cancel();
    },
    options,
  );
  window.addEventListener(
    "touchmove",
    (e) => {
      if (!press?.touch) return;
      if (!e.cancelable || e.touches.length !== 1) return cancel();
      if (e.touches[0].identifier === press.id) move(e.touches[0], e);
    },
    { ...options, passive: false },
  );
  window.addEventListener(
    "touchend",
    (e) => {
      if (press?.touch && e.changedTouches[0]?.identifier === press.id)
        end(e.changedTouches[0], e);
    },
    { ...options, passive: false },
  );
  window.addEventListener("touchcancel", cancel, options);
  window.addEventListener(
    "keydown",
    (e) => {
      if (e.key === "Escape") cancel();
    },
    options,
  );
  // Pointerdown shifts focus away from the worker name or the previous card.
  // A descendant's blur must not cancel the press that just started.
  window.addEventListener("blur", cancel, { signal: listeners.signal });
  return {
    begin,
    dispose() {
      listeners.abort();
      cancel();
    },
  };
}

export function useShiftDrag({
  workerId,
  weekStart,
  enabled,
  onDrop,
  onInvalid,
}: Options) {
  const [drag, setDrag] = useState<ShiftDrag | null>(null);
  const callbacks = useRef({ onDrop, onInvalid });
  const controller = useRef<ReturnType<typeof listenForShiftDrag> | null>(null);
  useLayoutEffect(() => {
    callbacks.current = { onDrop, onInvalid };
  });
  useLayoutEffect(() => {
    if (!enabled || workerId == null) return;
    const session = listenForShiftDrag(
      weekStart,
      setDrag,
      (d) => callbacks.current.onDrop(d),
      () => callbacks.current.onInvalid(),
    );
    controller.current = session;
    return () => {
      controller.current = null;
      session.dispose();
    };
  }, [workerId, weekStart, enabled]);

  const bind = (
    sourceDate: string,
    periodId: number,
    mode: ShiftDrag["mode"],
  ): HTMLAttributes<HTMLElement> => {
    if (!enabled || workerId == null) return {};
    const shift = { workerId, sourceDate, periodId, mode };
    return {
      onPointerDown(e) {
        if (e.pointerType === "touch" || !e.isPrimary || e.button !== 0) return;
        controller.current?.begin({
          source: e.currentTarget,
          shift,
          start: e.nativeEvent,
          touch: false,
          id: e.pointerId,
        });
      },
      onTouchStart(e) {
        if (e.touches.length !== 1) return;
        const start = e.touches[0];
        controller.current?.begin({
          source: e.currentTarget,
          shift,
          start,
          touch: true,
          id: start.identifier,
        });
      },
      onContextMenu: (e) => e.preventDefault(),
      onDragStart: (e) => e.preventDefault(),
    };
  };
  return { drag, bind };
}
