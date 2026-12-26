import type { inferRouterOutputs } from "@trpc/server";
import type { AppRouter } from "../../../../server/routers";
import type { Language } from "@/lib/i18n";
import { plannedSpan } from "@shared/shifts";
import { balanceTime } from "./roster-model";
import {
  plannedDifference,
  shiftClockRange,
  shiftDateLabel,
  shiftDayLabel,
  shiftText,
  shiftTone,
  shiftWorkerName,
  shiftWorkerTitle,
} from "./shifts-format";
import { rosterPdf } from "./roster-pdf";

export type RosterData = inferRouterOutputs<AppRouter>["shifts"]["rosterExport"];
type Worker = RosterData["workers"][number];
type Day = Worker["days"][number];
const sheet = 1018;
const printLayout = { width: 1440, margin: 30, workerWidth: 260, header: 138, footer: 36 };
const compactLayout = { width: 1512, margin: 22, workerWidth: 348, header: 116, footer: 20 };
const colors = {
  morning: ["#e0f4ea", "#115641"],
  evening: ["#e6efff", "#1950a8"],
  rest: ["#ffe6e9", "#b32b40"],
  leave: ["#efd3e4", "#7f245c"],
  empty: ["#f7f7f5", "#666b66"],
} as const;
const off = (d: Day) => d.kind !== "work" && d.kind !== "unplanned";

export function rosterPages(workers: Worker[], pdf: boolean) {
  const { header, footer } = pdf ? printLayout : compactLayout;
  // Stay within mobile canvas limits. Keep each worker on a single page.
  const max = pdf ? sheet : 8200;
  const page = () => ({
    rows: [] as { worker: Worker; height: number }[],
    height: header + footer,
  });
  let current = page();
  const pages = [current];
  for (const worker of workers) {
    const slots = Math.max(1, ...worker.days.map((d) => d.periods.length + Number(off(d))));
    const height = pdf ? Math.max(84, slots * 46 + 12) : Math.max(47, slots * 31 + 4);
    if (current.height + height > max && current.rows.length) {
      current = page();
      pages.push(current);
    }
    current.rows.push({ worker, height });
    current.height += height;
  }
  return pages;
}

export function rosterTiles(day: Day, language: Language, compact = false) {
  const t = (ar: string, en: string, ur: string) => shiftText(language, ar, en, ur);
  type Tile = { tone: keyof typeof colors; label: string; detail?: string; delta?: string };
  const tiles: Tile[] = [];
  if (day.inactive) {
    tiles.push({ tone: "empty", label: "—" });
    return tiles;
  }
  // Show the morning first in PNG without changing the original PDF order.
  const periods = compact
    ? [...day.periods].sort((a, b) => a.startTime.localeCompare(b.startTime))
    : day.periods;
  const assigned = compact ? [] : periods.filter((p) => !p.backup);
  const total = assigned.reduce((sum, p) => sum + plannedSpan(p), 0);
  for (const p of periods) {
    const tile: Tile = {
      tone: shiftTone(p.startTime),
      label: shiftClockRange(p.startTime, p.endTime),
    };
    if (!compact && p.backup) tile.detail = t("احتياط", "Backup", "متبادل");
    if (assigned.at(-1) === p) {
      tile.detail = t("المطلوب", "Planned", "مطلوب") + " " + balanceTime(total);
      tile.delta = plannedDifference(day.plannedDifferenceMinutes, language)?.text;
    }
    tiles.push(tile);
  }
  if (off(day)) {
    const status: Tile = {
      tone: day.kind === "weekly_rest" ? "rest" : "leave",
      label: shiftDayLabel(day, language),
    };
    if (!compact && day.annualLeaveDay != null) status.detail = "V" + day.annualLeaveDay;
    if (compact) tiles.push(status);
    else tiles.unshift(status);
  }
  if (!tiles.length)
    tiles.push({
      tone: "empty",
      label: day.label || t("غير مجدول", "Unscheduled", "غیر مقرر"),
    });
  return tiles;
}

async function workerPhoto(jpeg?: string) {
  if (!jpeg) return;
  const img = new Image();
  img.src = "data:image/jpeg;base64," + jpeg;
  try {
    await img.decode();
    return img;
  } catch {
    return;
  }
}

export function rosterSections(workers: Worker[], language: Language, format: "png" | "pdf") {
  const full = [{ workers, label: "" }];
  if (format === "pdf") return full;
  const management: Worker[] = [], team: Worker[] = [];
  for (const worker of workers) {
    (worker.rosterGroup === "management" ? management : team).push(worker);
  }
  if (!management.length || !team.length) return full;
  const restaurant = team.every(w => w.rosterGroup === "restaurant");
  return [
    { workers: management, label: shiftText(language, "إدارة المطاعم", "Restaurant management", "ریستوران انتظامیہ") },
    { workers: team, label: restaurant
      ? shiftText(language, "عمال المطاعم", "Restaurant workers", "ریستوران کے کارکن")
      : shiftText(language, "بقية الفريق", "Other team members", "باقی ٹیم") },
  ];
}

export async function renderRoster(
  data: RosterData,
  language: Language,
  photos: Map<number, string>,
  format: "png" | "pdf",
  signal: AbortSignal,
) {
  const files: { blob: Blob; name: string; label: string }[] = [];
  const draft = data.workers.some((w) => w.days.some((d) => d.periods.some((p) => p.draft)));
  for (const { workers, label } of rosterSections(data.workers, language, format)) {
    signal.throwIfAborted();
    const blobs = await renderSection({ ...data, workers }, language, photos, format, signal, label, draft);
    blobs.forEach((blob, index) => {
      const part = blobs.length > 1 ? "-" + (index + 1) : "";
      const group = label ? "-" + label : "";
      files.push({
        blob,
        name: `Wardia-${data.weekStart}-${data.weekEnd}${group}${part}.${format}`,
        label: label + part || format.toUpperCase(),
      });
    });
  }
  return files;
}

async function renderSection(
  data: RosterData,
  language: Language,
  photos: Map<number, string>,
  format: "png" | "pdf",
  signal: AbortSignal,
  label: string,
  draft: boolean,
) {
  const t = (ar: string, en: string, ur: string) => shiftText(language, ar, en, ur);
  const rtl = language !== "en";
  const pdf = format === "pdf";
  const { width, margin, workerWidth, header } = pdf ? printLayout : compactLayout;
  const column = (width - margin * 2 - workerWidth) / 7;
  const pages = rosterPages(data.workers, pdf);
  const days = data.workers[0].days.map((d) =>
    shiftDateLabel(d.date, language, { weekday: "long", month: undefined }),
  );
  const date = (day: string) => shiftDateLabel(day, language, { year: "numeric" });
  const range = date(data.weekStart) + " – " + date(data.weekEnd);
  const family = rtl ? "Cairo, Arial, sans-serif" : pdf ? "Inter, Cairo, Arial, sans-serif" : '"Segoe UI", Inter, Arial, sans-serif';
  await Promise.all(
    [500, 700].map((weight) => document.fonts.load(weight + " 16px " + family, "SAM وردية شیڈول")),
  );
  const images: Blob[] = [];
  const sheets: Parameters<typeof rosterPdf>[0] = [];
  for (const [index, page] of pages.entries()) {
    signal.throwIfAborted();
    const height = pdf ? sheet : page.height;
    const scale = pdf ? 2 : Math.min(2, Math.sqrt(14_000_000 / (width * height)));
    const canvas = document.createElement("canvas");
    canvas.width = Math.floor(width * scale);
    canvas.height = Math.floor(height * scale);
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Canvas unavailable");
    const ctx = context;
    ctx.scale(canvas.width / width, canvas.height / height);
    ctx.textBaseline = "middle";
    const ink = "#262927",
      dim = "#59625f";
    const left = (x: number, w: number) => (rtl ? width - x - w : x);
    function box(x: number, y: number, w: number, h: number, color: string, r = 10) {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.roundRect(left(x, w), y, w, h, r);
      ctx.fill();
    }
    function line(
      value: string,
      x: number,
      y: number,
      w: number,
      size: number,
      color = ink,
      bold = false,
      start = false,
      numeric = false,
    ) {
      ctx.font = (bold ? "700 " : "500 ") + size + "px " + family;
      ctx.direction = numeric || !rtl ? "ltr" : "rtl";
      ctx.textAlign = start ? (rtl ? "right" : "left") : "center";
      ctx.fillStyle = color;
      ctx.fillText(value, left(x, w) + (start ? (rtl ? w : 0) : w / 2), y, w);
    }
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, width, height);
    const titleY = pdf ? 42 : 36;
    box(margin, titleY - 21, 92, 43, "#292a28", 13);
    line(t("وَرْدِيَة", "SAM", "وردية"), margin, titleY, 92, 21, "#fade73", true);
    const titleWidth = pdf || rtl ? 295 : 180;
    line(
      t("جدول الشفتات الأسبوعي", "Weekly shifts", "ہفتہ وار شفٹیں"),
      margin + 110,
      titleY,
      titleWidth,
      24,
      ink,
      true,
      true,
    );
    const draftX = margin + 115 + titleWidth;
    if (draft) {
      box(draftX, titleY - 18, 105, 36, "#fff2bd", 18);
      line(t("مسودة", "Draft", "مسودہ"), draftX + 5, titleY, 95, 15, "#715312", true);
    }
    if (label) line(label, draftX + (draft ? 130 : 0), titleY, 340, 19, dim, true, true);
    line(range, width - margin - 360, titleY, 360, 20, ink, true);
    const dayY = pdf ? 106 : 92;
    box(margin, pdf ? 80 : 71, width - 2 * margin, pdf ? 51 : 41, "#f5f5f2");
    line(t("العامل", "Worker", "کارکن"), margin + 12, dayY, workerWidth - 24, 17, ink, true, true);
    days.forEach((day, i) =>
      line(day, margin + workerWidth + column * i + 6, dayY, column - 12, 16, ink, true),
    );
    let y = header;
    for (const { worker, height: h } of page.rows) {
      signal.throwIfAborted();
      const cy = y + h / 2;
      const name = shiftWorkerName(worker, language);
      if (!pdf) {
        const idWidth = Math.min(110, Math.max(46, worker.employeeId.length * 10 + 6));
        line(worker.employeeId, margin + 12, cy, idWidth, 16, dim, false, true, true);
        box(margin + 12 + idWidth, cy - 8, 1, 16, "#cad1cc", 0);
        line(name, margin + 26 + idWidth, cy, workerWidth - 36 - idWidth, 16, ink, true, true);
      } else {
        const image = await workerPhoto(photos.get(worker.id));
        if (image) {
          const side = Math.min(image.width, image.height);
          const x = left(margin + 6, 44);
          ctx.save();
          ctx.beginPath();
          ctx.arc(x + 22, cy, 22, 0, Math.PI * 2);
          ctx.clip();
          ctx.drawImage(
            image,
            (image.width - side) / 2,
            (image.height - side) / 2,
            side,
            side,
            x,
            cy - 22,
            44,
            44,
          );
          ctx.restore();
        } else {
          box(margin + 6, cy - 22, 44, 44, "#fff2bd", 22);
          line(
            name
              .trim()
              .split(/\s+/)
              .slice(0, 2)
              .map((s) => s[0])
              .join(" "),
            margin + 10,
            cy,
            36,
            15,
            ink,
            true,
          );
        }
        const x = margin + 60,
          w = workerWidth - 70;
        line(name, x, cy - 21, w, 16, ink, true, true);
        line(
          worker.employeeId + " · " + shiftWorkerTitle(worker, language),
          x,
          cy,
          w,
          13,
          dim,
          false,
          true,
        );
        if (worker.targetMinutes != null)
          line(
            t("هدف الأسبوع", "Weekly target", "ہفتہ وار ہدف") +
              "  " +
              balanceTime(worker.targetMinutes),
            x,
            cy + 21,
            w,
            13,
            dim,
            false,
            true,
          );
      }
      box(margin, y + h - 1, workerWidth - 6, 1, "#ecece7", 0);
      worker.days.forEach((d, i) => {
        const tiles = rosterTiles(d, language, !pdf);
        const gap = pdf ? 4 : 3;
        const slot = (h - (pdf ? 4 : 3)) / tiles.length;
        const cx = margin + workerWidth + column * i;
        tiles.forEach(({ tone, label, detail, delta }, j) => {
          const [fill, color] = colors[tone];
          const top = y + gap + j * slot,
            middle = top + (slot - gap) / 2;
          box(cx + 3, top, column - 6, slot - gap, fill, pdf ? 10 : 8);
          const time = tone === "morning" || tone === "evening";
          const baseline = middle - (detail ? 10 : 0);
          const badge = delta ? 39 : 0;
          line(label, cx + 9, baseline, column - 18 - badge, pdf ? 15 : 16, color, true, false, time);
          if (delta) {
            const positive = delta.startsWith("+");
            box(cx + column - 49, baseline - 9, 40, 18, positive ? "#d4f5e1" : "#ffe2e5", 7);
            line(
              delta,
              cx + column - 47,
              baseline,
              36,
              12,
              positive ? "#11623d" : "#b32b40",
              true,
              false,
              true,
            );
          }
          if (detail) line(detail, cx + 8, middle + 11, column - 16, 13, color);
        });
      });
      y += h;
    }
    if (pdf || pages.length > 1) {
      line(`${index + 1} / ${pages.length}`, width / 2 - 50, height - (pdf ? 17 : 10),
        100, 13, dim, false, false, true);
    }
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, pdf ? "image/jpeg" : "image/png", 0.96),
    );
    if (!blob) throw new Error("Image encoding failed");
    if (pdf) sheets.push({ jpeg: blob, width: canvas.width, height: canvas.height });
    else images.push(blob);
    canvas.width = canvas.height = 0;
  }
  return pdf ? [rosterPdf(sheets)] : images;
}
