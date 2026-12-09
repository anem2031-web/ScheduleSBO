/** One-off roster recovery window. Disabled by default and expires automatically. */
export function restImportWindow(role: string, now = new Date()) {
  if (role !== "admin" || process.env.REST_IMPORT_20261206_ENABLED !== "true" ||
      now.getTime() >= Date.parse("2026-12-13T00:00:00+03:00")) return null;
  return { from: "2026-12-06", to: "2026-12-12" };
}

export function isRestImportMove(window: ReturnType<typeof restImportWindow>, original: string, replacement: string) {
  return Boolean(window && original >= window.from && original <= window.to &&
    replacement >= window.from && replacement <= window.to && original !== replacement);
}
