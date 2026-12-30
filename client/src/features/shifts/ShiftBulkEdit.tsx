import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { trpc } from "@/lib/trpc";
import { supervisorMessage } from "@/lib/supervisor-message";
import type { Language } from "@/lib/i18n";
import { shiftDateLabel, shiftText } from "./shifts-format";
import {
  bulkBatches,
  planBulk,
  selected,
  type BulkScope,
  type BulkSelection,
  type BulkSource,
} from "./bulk-shift-model";

type Props = {
  initialDay?: string;
  selection: BulkSelection;
  count: number;
  dates: string[];
  today: string;
  language: Language;
  scope: BulkScope;
  search: string;
  supervisorId?: number;
  close: (saved: boolean) => void;
};

export function ShiftBulkEdit({
  selection,
  count,
  dates,
  today,
  language,
  scope,
  search,
  supervisorId,
  close,
  initialDay,
}: Props) {
  const t = (ar: string, en: string, ur: string) =>
    shiftText(language, ar, en, ur);
  const utils = trpc.useUtils();
  const save = trpc.schedules.saveWeeklyCells.useMutation({ retry: false });
  const [source, setSource] = useState<BulkSource>();
  const [loadError, setLoadError] = useState("");
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  const [saved, setSaved] = useState(0);
  const [days, setDays] = useState(
    initialDay ? [initialDay] : dates.filter((d) => d >= today),
  );
  const [mode, setMode] = useState<"start" | "end" | "both">("start");
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [reason, setReason] = useState("");
  const weekStart = dates[0];
  const labels = useMemo(
    () =>
      new Map(
        dates.map((d) => [
          d,
          shiftDateLabel(d, language, { weekday: "short", month: undefined }),
        ]),
      ),
    [dates, language],
  );
  const unavailable = t(
    "تغيّرت قائمة العمال. أعد التحديد.",
    "Worker list changed. Select again.",
    "ملازمین کی فہرست بدل گئی ہے۔ دوبارہ منتخب کریں۔",
  );
  const locked = t(
    "الأسبوع مقفل أو مؤرشف.",
    "This week is locked or archived.",
    "ہفتہ مقفل ہے۔",
  );
  useEffect(() => {
    let cancelled = false;
    async function load() {
      const ids = [...selection.ids];
      const result: BulkSource = {
        workers: [],
        assignments: [],
        published: false,
        override: false,
      };
      const seen = new Set<number>();
      const total = selection.all ? count + ids.length : ids.length;
      for (let offset = 0; offset < total; offset += 100) {
        const page = await utils.client.schedules.getWeeklyBoardPage.query({
          weekStart,
          bulkPreview: true,
          sortLanguage: language,
          displayLanguage: language,
          limit: 100,
          offset: selection.all ? offset : 0,
          ...(selection.all
            ? {
                search: search || undefined,
                center: scope.center || undefined,
                locationId: Number(scope.locationId) || undefined,
                departmentId: Number(scope.departmentId) || undefined,
              }
            : { workerIds: ids.slice(offset, offset + 100) }),
        });
        if (cancelled) return;
        if (
          page.periods.some(
            (p) => p.status === "locked" || p.status === "archived",
          )
        )
          throw new Error(locked);
        if (selection.all && page.totalWorkers !== total)
          throw new Error(unavailable);
        const published = page.periods.some((p) => p.status === "published");
        if (offset && result.published !== published)
          throw new Error(unavailable);
        result.published = published;
        result.override = page.temporaryPunchEdit;
        for (const person of page.workers) {
          if (!selected(selection, person.id)) continue;
          if (seen.has(person.id)) throw new Error(unavailable);
          seen.add(person.id);
          result.workers.push(person);
        }
        result.assignments.push(
          ...page.assignments.filter((p) => seen.has(p.workerId)),
        );
      }
      if (seen.size !== count) throw new Error(unavailable);
      if (!cancelled) setSource(result);
    }
    setSource(undefined);
    setLoadError("");
    load().catch((e) => {
      if (!cancelled)
        setLoadError(
          e.message === locked || e.message === unavailable
            ? e.message
            : supervisorMessage(e.message, language),
        );
    });
    return () => {
      cancelled = true;
    };
  }, [
    utils,
    weekStart,
    selection,
    count,
    scope,
    search,
    language,
    locked,
    unavailable,
    reload,
  ]);

  const time = useMemo(
    () => ({
      startTime: mode === "end" ? undefined : start,
      endTime: mode === "start" ? undefined : end,
    }),
    [mode, start, end],
  );
  const ready = (mode === "end" || !!start) && (mode === "start" || !!end);
  const rows = useMemo(
    () =>
      source && ready
        ? planBulk(source, days, time, scope, today, supervisorId)
        : [],
    [source, ready, days, time, scope, today, supervisorId],
  );
  const changes = rows.filter((r) => r.skip === null);
  const affected = new Set(changes.map((r) => r.workerId)).size;
  const skips = rows.length - changes.length;
  const direct =
    source?.published &&
    source.override &&
    changes.every((r) => r.workDate <= today);
  const reasons = {
    off: t(
      "راحة أو إجازة أو إيقاف",
      "Rest, leave or inactive",
      "آرام، رخصت یا غیر فعال",
    ),
    empty: t("غير مجدول", "Unscheduled", "شیڈول نہیں"),
    same: t("الوقت مطابق", "Unchanged", "وقت یکساں ہے"),
    scope: t(
      "خارج التحديد أو الإشراف",
      "Outside selection or supervision",
      "انتخاب یا نگرانی سے باہر",
    ),
    protected: t("فترة محمية", "Protected shift", "محفوظ شفٹ"),
    split: t(
      "فترات متعددة أو احتياطية، اختر الفترة من التصفية أو عدّلها منفردة",
      "Multiple or standby shifts. Filter by shift or edit separately.",
      "متعدد یا متبادل شفٹیں الگ ترمیم کریں",
    ),
    card: t("راجع ساعات البطاقة", "Check card hours", "کارڈ کے اوقات دیکھیں"),
    boundary: t(
      "يتجاوز نهاية اليوم 04:30",
      "Beyond 04:30 cutoff",
      "04:30 کی حد سے باہر",
    ),
    duration: t("مدة غير صالحة", "Invalid duration", "غلط دورانیہ"),
    overlap: t(
      "تداخل مع فترة أو استئذان",
      "Shift or permission overlap",
      "شفٹ یا اجازت سے ٹکراؤ",
    ),
  };
  const allowed =
    !!source &&
    !!changes.length &&
    reason.trim().length >= 3 &&
    !busy &&
    !error;
  async function submit() {
    if (!allowed || !source || sending.current) return;
    sending.current = true;
    setBusy(true);
    let done = 0;
    try {
      let expectedPublished = source.published;
      for (const batch of bulkBatches(changes)) {
        await save.mutateAsync({
          weekStart,
          supervisorId: batch[0].owner,
          bulkEdit: { ...time, expectedPublished },
          reason: reason.trim(),
          changes: batch.map((r) => r.change),
        });
        expectedPublished =
          expectedPublished &&
          source.override &&
          batch.every((row) => row.workDate <= today);
        done += batch.length;
        setSaved(done);
      }
      toast.success(
        t(
          `حُفظ تعديل ${done} فترة لـ ${affected} عامل`,
          `Updated ${done} shifts for ${affected} workers`,
          `${affected} ملازمین کی ${done} شفٹیں محفوظ ہوئیں`,
        ),
      );
      close(true);
    } catch (e) {
      setError(supervisorMessage((e as Error).message, language));
    } finally {
      sending.current = false;
      setBusy(false);
      void utils.schedules.invalidate();
      // Refresh the edited week via the board's incremental row query.
      void utils.shifts.board.invalidate({ weekStart });
      void utils.policies.invalidate();
      void utils.operations.invalidate();
      void utils.overtime.list.invalidate();
    }
  }
  const cancel = () => {
    if (!sending.current) close(saved > 0);
  };
  const remaining = dates.filter((d) => d >= today);
  const label = (d: string) => labels.get(d);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) cancel();
      }}
    >
      <DialogContent
        dir={language === "en" ? "ltr" : "rtl"}
        className="sv-bulk-dialog"
        showCloseButton={false}
      >
        <div>
          <DialogTitle>
            {t("تعديل جماعي", "Bulk edit", "اجتماعی ترمیم")} ({count})
          </DialogTitle>
          <DialogDescription>
            {shiftDateLabel(weekStart, language)} –{" "}
            {shiftDateLabel(dates[6], language)} ·{" "}
            {t(
              "الفترات المجدولة فقط، مع استثناء الراحة والإجازات",
              "Scheduled shifts only, excluding rest and leave",
              "صرف طے شدہ شفٹیں، آرام اور رخصت کے بغیر",
            )}
          </DialogDescription>
        </div>
        <fieldset disabled={busy || !!saved} className="sv-bulk-fields">
          <div className="sv-bulk-choices">
            {dates.includes(today) && (
              <button
                aria-pressed={days.length === 1 && days[0] === today}
                onClick={() => setDays([today])}
              >
                {t("اليوم", "Today", "آج")}
              </button>
            )}
            {!!remaining.length && (
              <button
                aria-pressed={days.join() === remaining.join()}
                onClick={() => setDays(remaining)}
              >
                {remaining.length === 7
                  ? t("الأسبوع كاملًا", "Whole week", "پورا ہفتہ")
                  : t(
                      "من اليوم لنهاية الأسبوع",
                      "Today to week end",
                      "آج سے ہفتے کے آخر تک",
                    )}
              </button>
            )}
          </div>
          <div className="sv-bulk-days">
            {dates.map((d) => (
              <button
                key={d}
                aria-pressed={days.includes(d)}
                disabled={!!supervisorId && d < today && !source?.override}
                onClick={() =>
                  setDays(
                    days.includes(d)
                      ? days.filter((v) => v !== d)
                      : [...days, d].sort(),
                  )
                }
              >
                {label(d)}
              </button>
            ))}
          </div>
          <div className="sv-bulk-choices">
            {(["start", "end", "both"] as const).map((value, i) => (
              <button
                key={value}
                aria-pressed={mode === value}
                onClick={() => setMode(value)}
              >
                {
                  [
                    t("الحضور", "Start", "آغاز"),
                    t("الانصراف", "End", "اختتام"),
                    t("الحضور والانصراف", "Both", "دونوں"),
                  ][i]
                }
              </button>
            ))}
          </div>
          <div className="sv-bulk-times">
            {mode !== "end" && (
              <label>
                {t("وقت الحضور", "Start time", "شروع کا وقت")}
                <input
                  type="time"
                  value={start}
                  onChange={(e) => setStart(e.target.value)}
                />
              </label>
            )}
            {mode !== "start" && (
              <label>
                {t("وقت الانصراف", "End time", "اختتامی وقت")}
                <input
                  type="time"
                  value={end}
                  onChange={(e) => setEnd(e.target.value)}
                />
              </label>
            )}
          </div>
          {mode === "start" && (
            <small>
              {t(
                "يُحسب الانصراف حسب بطاقة كل عامل بعد احتساب فتراته الأخرى.",
                "End time follows each worker’s card, accounting for other shifts.",
                "اختتام کارڈ کے اوقات اور دوسری شفٹوں کے مطابق ہوگا۔",
              )}
            </small>
          )}
          <label>
            {t(
              "سبب واحد للتعديل",
              "Reason for all changes",
              "تمام تبدیلیوں کی وجہ",
            )}
            <input
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              maxLength={2000}
              placeholder={t(
                "3 أحرف على الأقل",
                "At least 3 characters",
                "کم از کم 3 حروف",
              )}
            />
          </label>
        </fieldset>
        {!source && !loadError && (
          <p role="status">
            {t(
              "جارٍ التحقق من الجداول…",
              "Checking schedules…",
              "شیڈول کی جانچ…",
            )}
          </p>
        )}
        {!!rows.length && (
          <div className="sv-bulk-summary">
            <details>
              <summary>
                {t(
                  `تعديل ${changes.length} فترة لـ ${affected} عامل · مستثنى ${skips} يوم عمل`,
                  `${changes.length} shifts · ${affected} workers · ${skips} worker-days skipped`,
                  `${changes.length} شفٹیں · ${affected} ملازمین · ${skips} دن خارج`,
                )}
              </summary>
              <div>
                {rows.map((r) => (
                  <div key={r.key}>
                    <span>
                      {r.name} · {r.employeeId} · {label(r.workDate)}
                    </span>
                    {r.skip ? (
                      <small>{reasons[r.skip]}</small>
                    ) : (
                      <bdi dir="ltr">
                        {r.before} → {r.after}
                      </bdi>
                    )}
                  </div>
                ))}
              </div>
            </details>
            {!!changes.length && (
              <small>
                {direct
                  ? t(
                      "يبقى الجدول منشورًا.",
                      "The schedule stays published.",
                      "شیڈول شائع رہے گا۔",
                    )
                  : source?.published
                    ? t(
                        "سيعود الجدول المنشور إلى مسودة تحتاج لاعتماد.",
                        "The published schedule will return to draft for approval.",
                        "شائع شدہ شیڈول دوبارہ منظوری کے لیے مسودہ بنے گا۔",
                      )
                    : t(
                        "يُحفظ كمسودة.",
                        "Saved as a draft.",
                        "مسودہ محفوظ ہوگا۔",
                      )}
              </small>
            )}
          </div>
        )}
        {(loadError || error) && (
          <div role="alert">
            {!!saved && (
              <p>
                {t(
                  `حُفظت ${saved} من ${changes.length} فترة. أعد فتح المعاينة للباقي.`,
                  `Saved ${saved} of ${changes.length}. Reopen to review the rest.`,
                  `${changes.length} میں سے ${saved} محفوظ ہوئیں۔ باقی دوبارہ دیکھیں۔`,
                )}
              </p>
            )}
            {loadError || error}
            {!saved && (
              <button
                onClick={() => {
                  setError("");
                  setReload((n) => n + 1);
                }}
              >
                {t("تحديث المعاينة", "Refresh preview", "پیش نظارہ تازہ کریں")}
              </button>
            )}
          </div>
        )}
        <footer>
          <button disabled={!allowed} onClick={submit}>
            {busy
              ? t("جارٍ الحفظ…", "Saving…", "محفوظ ہو رہا ہے…")
              : t("حفظ", "Save", "محفوظ کریں")}
          </button>
          <button disabled={busy} onClick={cancel}>
            {t("إلغاء", "Cancel", "منسوخ")}
          </button>
        </footer>
      </DialogContent>
    </Dialog>
  );
}
