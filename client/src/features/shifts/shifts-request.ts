export class ShiftsTimeoutError extends Error {
  constructor() {
    super("Shifts request timed out");
  }
}

/** A batched HTTP request may still be needed by another screen. Bound this
 * query independently, even if the transport cannot abort the whole batch. */
export async function requestShifts<T>(
  signal: AbortSignal,
  read: (signal: AbortSignal) => Promise<T>,
) {
  const controller = new AbortController();
  const cancel = () => controller.abort();
  if (signal.aborted) cancel();
  signal.addEventListener("abort", cancel, { once: true });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      read(controller.signal),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new ShiftsTimeoutError());
          cancel();
        }, 20_000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", cancel);
  }
}
