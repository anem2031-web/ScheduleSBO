import { afterEach, expect, it, vi } from "vitest";
import { requestShifts, ShiftsTimeoutError } from "./shifts-request";

afterEach(() => vi.useRealTimers());

it("ends a stalled board request even if another operation keeps the HTTP batch open", async () => {
  vi.useFakeTimers();
  const read = vi.fn((_signal: AbortSignal) => new Promise<never>(() => {}));
  const query = requestShifts(new AbortController().signal, read);
  const result = expect(query).rejects.toBeInstanceOf(ShiftsTimeoutError);
  await vi.advanceTimersByTimeAsync(20_000);
  await result;
  expect(read.mock.calls[0][0].aborted).toBe(true);
  expect(vi.getTimerCount()).toBe(0);
});

it("clears the deadline on success and can retry immediately after a failure", async () => {
  vi.useFakeTimers();
  const controller = new AbortController();
  await expect(requestShifts(controller.signal, async () => { throw new Error("offline"); }))
    .rejects.toThrow("offline");
  await expect(requestShifts(controller.signal, async () => 32)).resolves.toBe(32);
  expect(vi.getTimerCount()).toBe(0);
});

it("cancels obsolete requests on filter changes without cancelling the new week", async () => {
  const first = new AbortController();
  const pending = requestShifts(first.signal, (signal) => new Promise<void>((_, reject) => {
    signal.addEventListener("abort", () => reject(new Error("cancelled")));
  }));
  first.abort();
  await expect(pending).rejects.toThrow("cancelled");
  await expect(requestShifts(new AbortController().signal, async () => "week 2"))
    .resolves.toBe("week 2");
});
