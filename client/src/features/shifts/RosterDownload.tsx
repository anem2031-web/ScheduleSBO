import { useEffect, useRef, useState } from "react";
import { Download, FileText, Image, LoaderCircle } from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "@/_core/hooks/useAuth";
import { photoBatches } from "@/components/workers/WorkerPhoto";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useLanguage } from "@/lib/i18n";
import { trpc } from "@/lib/trpc";
import { shiftText } from "./shifts-format";

export function RosterDownload({ weekStart }: { weekStart: string }) {
  const { user } = useAuth();
  const { language } = useLanguage();
  const { client } = trpc.useUtils();
  const [busy, setBusy] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const t = (ar: string, en: string, ur: string) => shiftText(language, ar, en, ur);
  useEffect(() => () => pending.current?.abort(), [user?.id, weekStart, language]);

  async function download(format: "png" | "pdf") {
    if (!user || pending.current) return;
    const controller = new AbortController();
    const { signal } = controller;
    pending.current = controller;
    setBusy(true);
    try {
      const [renderer, data] = await Promise.all([
        import("./roster-export"),
        client.shifts.rosterExport.query({ weekStart, language }, { signal }),
      ]);
      if (signal.aborted) return;
      if (!data.workers.length) {
        toast.info(
          t("لا يوجد عمال لهذا الأسبوع", "No workers this week", "اس ہفتے کوئی کارکن نہیں"),
        );
        return;
      }
      const photos = new Map<number, string>();
      for (const workerIds of photoBatches(user, data.workers)) {
        const { items } = await client.workers.photos.list.query({ workerIds }, { signal });
        for (const item of items)
          if (workerIds.includes(item.workerId)) photos.set(item.workerId, item.jpeg);
      }
      const files = await renderer.renderRoster(data, language, photos, format, signal);
      if (signal.aborted) return;
      files.forEach((blob, index) => {
        const link = document.createElement("a");
        const url = URL.createObjectURL(blob);
        link.href = url;
        const part = files.length > 1 ? "-" + (index + 1) : "";
        link.download = `Wardia-${weekStart}-${data.weekEnd}${part}.${format}`;
        document.body.append(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 60000);
      });
      if (files.length > 1)
        toast.info(
          t(
            `قُسّم الجدول إلى ${files.length} صور. يمكنك تنزيله كملف PDF واحد.`,
            `Split into ${files.length} images. Choose PDF for a single file.`,
            `شیڈول کی ${files.length} تصاویر ہیں۔ ایک فائل کے لیے PDF منتخب کریں۔`,
          ),
        );
    } catch {
      if (!signal.aborted)
        toast.error(
          t(
            "تعذر تنزيل الجدول. أعد المحاولة.",
            "Could not download the schedule. Please try again.",
            "شیڈول ڈاؤن لوڈ نہیں ہوا۔ دوبارہ کوشش کریں۔",
          ),
        );
    } finally {
      pending.current = null;
      setBusy(false);
    }
  }

  return (
    <DropdownMenu dir={language === "en" ? "ltr" : "rtl"}>
      <DropdownMenuTrigger asChild>
        <button type="button" className="sv-btn" disabled={busy} aria-busy={busy}>
          {busy ? <LoaderCircle size={16} className="animate-spin" /> : <Download size={16} />}
          {busy
            ? t("جارٍ التجهيز", "Preparing", "تیار ہو رہا ہے")
            : t("تنزيل", "Download", "ڈاؤن لوڈ")}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        <DropdownMenuLabel>
          {t(
            "كشف الأسبوع · كل الفريق",
            "Weekly schedule · Entire team",
            "ہفتہ وار شیڈول · پوری ٹیم",
          )}
        </DropdownMenuLabel>
        <DropdownMenuItem onSelect={() => void download("pdf")}>
          <FileText /> PDF
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => void download("png")}>
          <Image />
          {t("صورة", "Image", "تصویر")} PNG
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
