import { describe, expect, it } from "vitest";
import { rosterPages, rosterTiles, type RosterData } from "./roster-export";
import { rosterPdf } from "./roster-pdf";
import { shiftAccess } from "./shift-access";

type Worker = RosterData["workers"][number];
type Day = Worker["days"][number];
const shift = (startTime: string, endTime: string, backup = false) => ({
  startTime,
  endTime,
  backup,
  draft: true,
});
const split = {
  kind: "work",
  periods: [shift("07:00", "14:00"), shift("17:30", "00:00")],
  plannedDifferenceMinutes: 240,
} as Day;

describe("supervisor roster download", () => {
  it("shows a download only with schedule read and export permissions", () => {
    const access = (...permissions: string[]) =>
      shiftAccess({ id: 12, role: "supervisor", permissions });
    expect(access("schedule:read").exportRoster).toBe(false);
    expect(access("schedule:export").exportRoster).toBe(false);
    expect(access("schedule:read", "schedule:export").exportRoster).toBe(true);
  });
  it("keeps both periods, showing the inclusive daily total once, without counting backup", () => {
    const tiles = rosterTiles(
      { ...split, periods: [...split.periods, shift("00:00", "01:00", true)] },
      "en",
    );
    expect(tiles[0]).toMatchObject({ tone: "morning", label: "07:00–14:00" });
    expect(tiles[0].detail).toBeUndefined();
    expect(tiles[1]).toMatchObject({
      tone: "evening",
      label: "17:30–00:00",
      detail: "Planned 13:30",
      delta: "+4",
    });
    expect(tiles[2].detail).toBe("Backup");
  });
  it("keeps day off and leave labels in the selected language and masks inactive days", () => {
    const rest = { ...split, kind: "weekly_rest" as const, periods: [] };
    expect(rosterTiles(rest, "ar")[0].label).toBe("راحة أسبوعية");
    expect(rosterTiles(rest, "ur")[0].label).toBe("ہفتہ وار چھٹی");
    expect(
      rosterTiles(
        { ...rest, kind: "leave", calendarCode: "ANNUAL_LEAVE", annualLeaveDay: 12 },
        "en",
      )[0],
    ).toEqual({ tone: "leave", label: "Annual leave", detail: "V12" });
    expect(rosterTiles({ ...split, inactive: true }, "en")).toEqual([
      { tone: "empty", label: "—" },
    ]);
  });
  it("prints each full row once and fits a typical team into one PNG", () => {
    const workers = Array.from(
      { length: 23 },
      (_, id) => ({ id, days: Array(7).fill(split) }) as Worker,
    );
    expect(rosterPages(workers, false)).toHaveLength(1);
    const pages = rosterPages(workers, true);
    expect(pages.length).toBeGreaterThan(1);
    expect(pages.every((p) => p.height <= 1018)).toBe(true);
    expect(pages.flatMap((p) => p.rows.map((r) => r.worker.id))).toEqual(workers.map((w) => w.id));
    expect(rosterPages(Array(120).fill(workers[0]), false).every((p) => p.height <= 8200)).toBe(
      true,
    );
  });
  it("preserves binary stream offsets and the page references in a multi-sheet PDF", async () => {
    const jpeg = new Blob([new Uint8Array([255, 216, 1, 2, 255, 217])]);
    const page = { jpeg, width: 2880, height: 2036 };
    const pdf = rosterPdf([page, page]);
    expect(pdf.type).toBe("application/pdf");
    const raw = Buffer.from(await pdf.arrayBuffer()).toString("latin1");
    expect(raw).toContain("/Count 2 /Kids [3 0 R 6 0 R]");
    const xref = Number(/startxref\n(\d+)/.exec(raw)?.[1]);
    expect(raw.slice(xref, xref + 4)).toBe("xref");
    const entries = [...raw.matchAll(/^(\d{10}) 00000 n /gm)];
    expect(entries).toHaveLength(8);
    entries.forEach((m, i) =>
      expect(raw.slice(Number(m[1])).startsWith(i + 1 + " 0 obj\n")).toBe(true),
    );
  });
});
