import { describe, expect, it, vi } from "vitest";
import { renderRoster, rosterPages, rosterSections, rosterTiles, type RosterData } from "./roster-export";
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
  const team = Array.from({ length: 42 }, (_, id) => ({
    id, employeeId: String(1000 + id), name: "Worker " + id,
    targetMinutes: 3420,
    rosterGroup: id < 5 ? "management" : "restaurant",
    jobTitleName: id === 4 ? "Executive Chef" : "Staff",
    days: Array.from({ length: 7 }, (_, i) => ({ ...split, date: "2026-12-" + (20 + i) })),
  } as Worker));

  it.each(["ar","en","ur"] as const)("keeps the five managers and 37 workers separate in %s", language => {
    const groups = rosterSections(team, language, "png");
    expect(groups.map(group => group.workers.length)).toEqual([5,37]);
    expect(groups.flatMap(group => group.workers.map(w => w.id))).toEqual(team.map(w => w.id));
    expect(groups[0].label).not.toBe(groups[1].label);
    expect(rosterSections(team, language, "pdf")).toEqual([{ workers: team, label: "" }]);
    expect(rosterSections(team.slice(5), language, "png")).toHaveLength(1);
    expect(rosterSections(team.slice(0,5), language, "png")).toHaveLength(1);
  });

  it("renders two individually named files with separate headings and rows", async () => {
    const canvases: string[][] = [];
    const positions = new Map<string, number>();
    vi.stubGlobal("document", {
      fonts: { load: async () => [] },
      createElement() {
        const lines: string[] = [];
        canvases.push(lines);
        return {
          getContext: () => ({
            scale() {}, beginPath() {}, roundRect() {}, fill() {}, fillRect() {},
            fillText(value: string, _x: number, y: number) {
              lines.push(value);
              positions.set(value, y);
            },
          }),
          toBlob: (done: (blob: Blob) => void, type: string) => done(new Blob([], { type })),
        };
      },
    });
    try {
      const data = { weekStart: "2026-12-20", weekEnd: "2026-12-26", workers: team };
      const photos = new Map<number, string>();
      const lookup = vi.spyOn(photos, "get");
      const files = await renderRoster(data, "ar", photos, "png", new AbortController().signal);
      expect(lookup).not.toHaveBeenCalled();
      expect(files.map(f => f.name)).toEqual([
        "Wardia-2026-12-20-2026-12-26-إدارة المطاعم.png",
        "Wardia-2026-12-20-2026-12-26-عمال المطاعم.png",
      ]);
      expect(canvases).toHaveLength(2);
      for (const [index, file] of files.entries()) {
        expect(file.blob.type).toBe("image/png");
        expect(canvases[index]).toContain(file.label);
        const expected = index === 0 ? team.slice(0,5) : team.slice(5);
        expect(canvases[index].filter(text => text.startsWith("Worker "))).toEqual(expected.map(w => w.name));
        for (const w of expected) {
          expect(canvases[index]).toContain(w.employeeId);
          expect(positions.get(w.employeeId)).toBe(positions.get(w.name));
        }
        expect(canvases[index].join(" ")).not.toMatch(/هدف الأسبوع|المطلوب|Staff|Executive Chef|[+-]4/);
      }
      const pdf = await renderRoster({ ...data, workers: team.slice(0,1) }, "en", photos, "pdf",
        new AbortController().signal);
      expect(pdf[0].blob.type).toBe("application/pdf");
      expect(lookup).toHaveBeenCalledWith(0);
      expect(canvases[2]).toEqual(expect.arrayContaining(["1000 · Staff", "Weekly target  57:00", "Planned 13:30", "+4"]));
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it("keeps both shifts and work on a day off inside one compact row", () => {
    const reversed = { ...split, periods: [...split.periods].reverse() };
    expect(rosterTiles(reversed, "en", true)).toEqual([
      { tone: "morning", label: "07:00–14:00" },
      { tone: "evening", label: "17:30–00:00" },
    ]);
    expect(reversed.periods[0].startTime).toBe("17:30");
    const rest = { ...split, kind: "weekly_rest" as const, periods: [split.periods[0]] };
    expect(rosterTiles(rest, "en", true)).toEqual([
      { tone: "morning", label: "07:00–14:00" },
      { tone: "rest", label: "Weekly day off" },
    ]);
    const single = { ...team[0], days: [{ ...split, periods: [shift("13:30", "23:30")], plannedDifferenceMinutes: -30 }] };
    expect(rosterTiles(single.days[0], "en", true)).toEqual([{ tone: "evening", label: "13:30–23:30" }]);
    expect(rosterPages([single, team[1]], false)[0].rows.map(r => r.height)).toEqual([47, 66]);
  });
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
