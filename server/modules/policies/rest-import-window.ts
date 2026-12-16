// Each roster needs its own explicit opt-in. A stale flag cannot open another week.
const importWeeks = [
  { from: "2026-12-06", to: "2026-12-12", flag: "REST_IMPORT_20261206_ENABLED" },
  { from: "2026-12-13", to: "2026-12-19", flag: "REST_IMPORT_20261213_ENABLED" },
] as const;

export function restImportWindow(role: string, now = new Date()) {
  if (role !== "admin") return null;
  const time = now.getTime();
  const week = importWeeks.find(({ from, to, flag }) =>
    process.env[flag] === "true" &&
    time >= Date.parse(`${from}T00:00:00+03:00`) &&
    time <= Date.parse(`${to}T23:59:59.999+03:00`),
  );
  return week ? { from: week.from, to: week.to } : null;
}

export function isRestImportMove(window: ReturnType<typeof restImportWindow>, original: string, replacement: string) {
  return Boolean(window && original >= window.from && original <= window.to &&
    replacement >= window.from && replacement <= window.to && original !== replacement);
}
