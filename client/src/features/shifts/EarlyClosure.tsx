import { supervisorMessage } from "@/lib/supervisor-message";
import { useState } from "react";
import { Clock3 } from "lucide-react";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import type { Language } from "@/lib/i18n";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import {
  Tooltip,
  TooltipTrigger,
  TooltipContent,
} from "@/components/ui/tooltip";
import { shiftText, shiftDateLabel } from "./shifts-format";
import { operationalClockMinutes } from "@shared/operational-day";
import { plannedClosureMinutes } from "@shared/early-closure";
import type { ShiftPeriodView } from "@shared/shifts";

type Day = {
  date: string;
  centerId: number;
  centerName: string;
  revision: number;
  time: string | null;
  locked: boolean;
};
const pad = (n: number) => String(n).padStart(2, "0");
export function useClosures(
  weekStart: string,
  enabled: boolean,
  center: string,
  language: Language,
  refresh: () => void,
) {
  const q = trpc.shifts.closureWeek.useQuery(
    { weekStart },
    { enabled, retry: false, staleTime: 15000, refetchInterval: 60000 },
  );
  const [editing, setEditing] = useState<Day[]>();
  const days = enabled ? (q.data?.days ?? []) : [];
  const t = (a: string, e: string, u: string) => shiftText(language, a, e, u);
  const title = t("إغلاق مبكر", "Early closure", "وقت سے پہلے بندش");
  const dayButton = (date: string) => {
    const choices = days.filter(
      (d) => d.date === date && (!center || String(d.centerId) === center),
    );
    if (!choices.length) return null;
    const active = choices.filter((d) => d.time);
    const label = [
      title,
      ...active.map(
        (d) =>
          (choices.length > 1 ? d.centerName + " " : "") +
          new Date("2026-01-01T" + d.time + ":00Z").toLocaleTimeString(
            language === "ar" ? "ar-SA" : language === "ur" ? "ur-PK" : "en-US",
            {
              hour: "numeric",
              minute: "2-digit",
              hour12: true,
              numberingSystem: "latn",
              timeZone: "UTC",
            },
          ),
      ),
    ].join(" · ");
    return (
      <Tooltip delayDuration={150}>
        <TooltipTrigger asChild>
          <button
            type="button"
            className="sv-closure"
            aria-label={label + " · " + shiftDateLabel(date, language)}
            data-on={!!active.length}
            aria-haspopup="dialog"
            onClick={() => setEditing(choices)}
          >
            <Clock3 size={18} aria-hidden />
          </button>
        </TooltipTrigger>
        <TooltipContent side="bottom" sideOffset={6}>
          {label}
        </TooltipContent>
      </Tooltip>
    );
  };
  return {
    dayButton,
    planned: (date: string, p: ShiftPeriodView) =>
      plannedClosureMinutes(
        p,
        days.find((d) => d.date === date && d.centerId === p.costCenterId)
          ?.time,
      ),
    notice:
      enabled && (q.isError || q.data?.ready === false) ? (
        <p role="status" className="text-sm text-amber-800">
          {t(
            "تعذّر تحميل الإغلاق المبكر",
            "Early closure unavailable",
            "بندش دستیاب نہیں",
          )}
        </p>
      ) : null,
    editor:
      editing &&
      enabled &&
      editing[0].date >= weekStart &&
      days.some((d) => d.date === editing[0].date) ? (
        <Editor
          choices={editing}
          language={language}
          close={() => setEditing(undefined)}
          refresh={() => {
            void q.refetch();
            refresh();
          }}
        />
      ) : null,
  };
}
function Editor({
  choices,
  language,
  close,
  refresh,
}: {
  choices: Day[];
  language: Language;
  close: () => void;
  refresh: () => void;
}) {
  const t = (a: string, e: string, u: string) => shiftText(language, a, e, u);
  const [index, setIndex] = useState(0);
  const current = choices[index];
  const [clock, setClock] = useState(current.time ?? "23:00");
  const [removing, setRemoving] = useState(false);
  const hour = Number(clock.slice(0, 2));
  const args = {
    centerId: current.centerId,
    date: current.date,
    time: removing ? null : clock,
    revision: current.revision,
  };
  const utils = trpc.useUtils();
  const preview = trpc.shifts.previewClosure.useQuery(args, {
    enabled: !current.locked,
    retry: false,
    staleTime: 0,
  });
  const save = trpc.shifts.saveClosure.useMutation({
    retry: false,
    onSuccess: () => {
      toast.success(
        t(
          "تم تحديث الإغلاق المبكر",
          "Early closure updated",
          "بندش محفوظ ہو گئی",
        ),
      );
      close();
      refresh();
      void utils.operations.invalidate();
      void utils.policies.invalidate();
      void utils.shifts.board.invalidate(undefined, { refetchType: "none" });
    },
    onError: () => {
      void utils.shifts.closureWeek.invalidate();
    },
  });
  const busy = save.isPending;
  const available = !preview.isFetching && !preview.isError && preview.data;
  const cancel = t("إلغاء الإغلاق", "Remove closure", "بندش ختم کریں");
  const label = t("إغلاق مبكر", "Early closure", "وقت سے پہلے بندش");
  const options = (n: number, first = 0) =>
    Array.from({ length: n }, (_, j) => (
      <option key={j} value={j + first}>
        {pad(j + first)}
      </option>
    ));
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
    >
      <DialogContent
        dir={language === "en" ? "ltr" : "rtl"}
        className="max-w-sm rounded-3xl p-6"
        showCloseButton={!busy}
      >
        <DialogTitle>{removing ? cancel : label}</DialogTitle>
        <DialogDescription>
          {shiftDateLabel(current.date, language, {
            weekday: "long",
            day: "numeric",
            month: "long",
            year: "numeric",
          })}{" "}
          · {current.centerName}
        </DialogDescription>
        {choices.length > 1 && (
          <select
            aria-label={t("المركز", "Center", "مرکز")}
            className="rounded-xl border p-2"
            disabled={busy}
            value={index}
            onChange={(e) => {
              const i = Number(e.target.value);
              setIndex(i);
              setClock(choices[i].time ?? "23:00");
              setRemoving(false);
              save.reset();
            }}
          >
            {choices.map((d, i) => (
              <option key={d.centerId} value={i}>
                {d.centerName}
              </option>
            ))}
          </select>
        )}
        {!removing && (
          <fieldset disabled={busy || current.locked} className="min-w-0">
            <legend className="text-sm">
              {t(
                "وقت الإغلاق بتوقيت الرياض",
                "Closing time in Riyadh",
                "ریاض کے وقت کے مطابق بندش",
              )}
            </legend>
            <div className="sv-closure-time" dir="ltr">
              <select
                aria-label={t("الساعة", "Hour", "گھنٹہ")}
                value={hour % 12 || 12}
                onChange={(e) =>
                  setClock(
                    pad((Number(e.target.value) % 12) + (hour >= 12 ? 12 : 0)) +
                      clock.slice(2),
                  )
                }
              >
                {options(12, 1)}
              </select>
              <span>:</span>
              <select
                aria-label={t("الدقيقة", "Minute", "منٹ")}
                value={Number(clock.slice(3))}
                onChange={(e) =>
                  setClock(clock.slice(0, 3) + pad(Number(e.target.value)))
                }
              >
                {options(60)}
              </select>
              <select
                aria-label={t("الفترة", "AM / PM", "صبح یا شام")}
                value={hour >= 12 ? 12 : 0}
                onChange={(e) =>
                  setClock(
                    pad((hour % 12) + Number(e.target.value)) + clock.slice(2),
                  )
                }
              >
                <option value={0}>{t("صباحًا", "AM", "صبح")}</option>
                <option value={12}>{t("مساءً", "PM", "شام")}</option>
              </select>
            </div>
            {operationalClockMinutes(clock) >= 1440 && (
              <small>
                {t(
                  "بعد منتصف الليل في اليوم التالي",
                  "After midnight the next day",
                  "اگلے دن آدھی رات کے بعد",
                )}
              </small>
            )}
          </fieldset>
        )}
        <div className="rounded-xl bg-muted p-3 text-sm" aria-live="polite">
          {current.locked
            ? t("هذا اليوم مقفل للتعديل", "Editing locked", "ترمیم بند ہے")
            : (preview.error ? supervisorMessage(preview.error.message, language) :
              (!available
                ? t("جارٍ التحقق…", "Checking…", "جانچ جاری ہے…")
                : removing
                  ? t(
                      "سيُلغى الإغلاق لهذا المركز وتُراجع البصمات من جديد.",
                      "The center closure will be removed and attendance recalculated.",
                      "بندش ختم کرکے حاضری دوبارہ شمار ہوگی۔",
                    )
                  : t(
                      "العمال المتأثرون حسب جدول المركز",
                      "Scheduled workers affected",
                      "متاثرہ کارکن",
                    ) +
                    " · " +
                    available.count))}
        </div>
        {save.error && (
          <p role="alert" className="text-sm text-red-700">
            {supervisorMessage(save.error.message, language)}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-2 text-sm">
          {!current.locked && (
            <button
              type="button"
              disabled={
                !available ||
                busy ||
                (!removing && (!available.count || current.time === clock))
              }
              className="rounded-full bg-[#fadd72] font-bold px-5 py-2 disabled:opacity-50"
              onClick={() => {
                if (available)
                  save.mutate({ ...args, fingerprint: available.fingerprint });
              }}
            >
              {busy
                ? "…"
                : removing
                  ? t("تأكيد الإلغاء", "Confirm removal", "تصدیق کریں")
                  : t("حفظ", "Save", "محفوظ کریں")}
            </button>
          )}
          <button
            type="button"
            className="rounded-full bg-muted px-4 py-2"
            disabled={busy}
            onClick={() => (removing ? setRemoving(false) : close())}
          >
            {t("إلغاء", "Cancel", "منسوخ")}
          </button>
          {current.time && !removing && !current.locked && (
            <button
              type="button"
              className="ms-auto text-red-700"
              disabled={busy}
              onClick={() => setRemoving(true)}
            >
              {cancel}
            </button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
