import { supervisorMessage } from "@/lib/supervisor-message";
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, RotateCcw, Save, X } from "lucide-react";
import { toast } from "sonner";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { addCalendarDays, sundayOf } from "@shared/weekly-schedule";
import { shiftDaySnapshot } from "@shared/shift-day-snapshot";
import { trpc } from "@/lib/trpc";
import type { Language } from "@/lib/i18n";
import { QuickTimeControls } from "./QuickTimeControls";
import {
  inDropRange,
  isShiftDrop,
  quickPlan,
  type QuickSession,
} from "./quick-shift-model";
import { shiftClockRange, shiftDateLabel, shiftText, shiftWorkerName } from "./shifts-format";
import { balanceTime } from "./roster-model";
import type { ShiftAccess } from "./shift-access";

type Props = {
  session: QuickSession;
  language: Language;
  today: string;
  access: ShiftAccess;
  active: boolean;
  onClose: () => void;
};

export function ShiftQuickEdit({
  session,
  language,
  today,
  access,
  active,
  onClose,
}: Props) {
  const t = (ar: string, en: string, ur: string) =>
    shiftText(language, ar, en, ur);
  const { period, request, worker } = session;
  const editing = request.mode === "edit";
  const dropping = isShiftDrop(request);
  const weekStart = sundayOf(request.sourceDate);
  const dates = useMemo(
    () => Array.from({ length: 7 }, (_, i) => addCalendarDays(weekStart, i)),
    [weekStart],
  );
  const dateLabel = (date: string) =>
    shiftDateLabel(date, language, { weekday: "short", month: undefined });
  const original = {
    startTime: period.startTime.slice(0, 5),
    endTime: period.endTime.slice(0, 5),
  };
  const [times, setTimes] = useState(original);
  const [selected, setSelected] = useState(() =>
    dates.filter(
      (date) =>
        request.mode !== "edit" &&
        inDropRange({ ...request, mode: request.mode }, date),
    ),
  );
  const [saved, setSaved] = useState<string[]>([]);
  const [reason, setReason] = useState("");
  const [restConfirmed, setRestConfirmed] = useState(false);
  const [error, setError] = useState("");
  const sending = useRef(false);
  const utils = trpc.useUtils();
  // Fetch only this worker. Never infer missing periods from a filtered roster.
  const board = trpc.schedules.getWeeklyBoardPage.useQuery(
    { weekStart, displayLanguage: language, workerIds: [worker.id], limit: 1, offset: 0 },
    {
      enabled: active,
      refetchOnMount: "always",
      refetchOnWindowFocus: false,
      retry: false,
    },
  );
  const save = trpc.schedules.saveWeeklyCells.useMutation({ retry: false });
  const swapRest = trpc.schedules.swapWeeklyRest.useMutation({ retry: false });
  const busy = save.isPending || swapRest.isPending;
  const data =
    board.isFetchedAfterMount && !board.isError ? board.data : undefined;
  const person = data?.workers.find((w) => w.id === worker.id);
  const result = useMemo(() => {
    if (!data || !person) return;
    try {
      return {
        plan: quickPlan({
          session,
          person,
          assignments: data.assignments,
          dates,
          selected,
          times,
          today,
          access,
          language,
        }),
      };
    } catch (e) {
      return { problem: (e as Error).message };
    }
  }, [data, person, session, dates, selected, times, today, access, language]);
  const plan = result?.plan;
  const retro = !!plan?.swap && (plan.swap.workDate <= today || plan.swap.restDate <= today);
  const locked = data?.periods.some(
    (p) => (p.status === "locked" && !retro) || p.status === "archived",
  );
  const problem =
    !active || (data && !person)
      ? t(
          "لم يعد العامل محددًا. أعد فتح الشفت.",
          "Worker selection changed. Reopen this shift.",
          "ملازم کا انتخاب تبدیل ہوگیا۔ شفٹ دوبارہ کھولیں۔",
        )
      : locked
        ? t("الأسبوع مقفل للتعديل", "Week locked", "ہفتہ مقفل ہے")
        : board.isError
          ? t(
              "تعذر التحقق من الجدول. أعد المحاولة.",
              "Unable to verify schedule. Please retry.",
              "شیڈول کی جانچ نہ ہو سکی۔ دوبارہ کوشش کریں۔",
            )
          : result?.problem;
  const pending =
    plan?.changes.filter((c) => !saved.includes(c.workDate)) ?? [];
  const batch = plan?.perDay ? pending.slice(0, 1) : pending;
  const next = batch[0]?.workDate;
  const restDates = batch
    .filter((c) => plan?.rows.some((r) => r.date === c.workDate && r.rest))
    .map((c) => c.workDate);
  const needsReason = retro || batch.some((c) => c.targetPeriodId !== null);
  const changeReason = dropping && !retro
    ? `نسخ فترة ${request.sourceDate} بالسحب والإفلات`
    : reason.trim();
  const allowed =
    !problem &&
    active &&
    !board.isFetching &&
    !busy &&
    (!!plan?.swap || batch.length > 0) &&
    (!needsReason || changeReason.length >= 3) &&
    (!restDates.length || restConfirmed || dropping);
  const changed =
    times.startTime !== original.startTime ||
    times.endTime !== original.endTime;
  const dirty = !dropping && (changed || !!pending.length || !!reason.trim());
  const dropProblem =
    problem ||
    error ||
    (plan &&
      !pending.length &&
      plan.rows.find((row) => selected.includes(row.date))?.blocked);
  useEffect(() => {
    if (!dropping || busy) return;
    if (dropProblem) {
      toast.info(dropProblem, { id: "shift-drop-problem" });
      onClose();
      return;
    }
    const cancelDrop = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !sending.current) onClose();
    };
    window.addEventListener("keydown", cancelDrop);
    return () => window.removeEventListener("keydown", cancelDrop);
  }, [dropping, dropProblem, busy, onClose]);
  useEffect(() => {
    if (!dirty && !busy) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty, busy]);
  function close(discard = false) {
    if (busy || sending.current) return;
    if (
      !discard &&
      dirty &&
      !window.confirm(
        t(
          "تجاهل التعديلات غير المحفوظة؟",
          "Discard unsaved changes?",
          "غیر محفوظ تبدیلیاں چھوڑیں؟",
        ),
      )
    )
      return;
    onClose();
  }
  function toggle(date: string) {
    if (busy || saved.includes(date)) return;
    setSelected((prev) =>
      prev.includes(date) ? prev.filter((d) => d !== date) : [...prev, date],
    );
    setError("");
    setRestConfirmed(false);
  }
  async function submit() {
    if (!allowed || sending.current) return;
    sending.current = true;
    setError("");
    try {
      let directEdit = false;
      if (plan?.swap) {
        const result = await swapRest.mutateAsync({ ...plan.swap, reason: retro ? changeReason : undefined });
        void utils.policies.invalidate();
        if (result.pendingReview) {
          toast.info(t("أُرسل التبديل للشؤون الإدارية للمراجعة. لم يتغير الجدول بعد.",
            "Sent to administration for review. The schedule is unchanged.",
            "انتظامیہ کو جائزے کے لیے بھیج دیا گیا۔ شیڈول ابھی تبدیل نہیں ہوا۔"));
          onClose();
          return;
        }
        if (retro) {
          void utils.operations.invalidate();
          toast.success(t("تم تبديل الراحة والدوام. جارٍ تحديث الرصيد.",
            "Rest day and shifts swapped. Updating balances.",
            "آرام کا دن اور شفٹیں تبدیل ہو گئیں۔ بیلنس اپ ڈیٹ ہو رہا ہے۔"));
        }
      } else directEdit = !!(await save.mutateAsync({
        quickEdit: true,
        weekStart,
        supervisorId: period.supervisorId,
        quickSource: editing
          ? undefined
          : {
              workDate: request.sourceDate,
              period: shiftDaySnapshot([period])[0],
            },
        changes: batch,
        confirmedRestDates: restDates,
        reason: needsReason || dropping ? changeReason : undefined,
      })).directEdit;
      if (directEdit) {
        void utils.policies.invalidate();
        void utils.operations.invalidate();
      }
      const done = [...saved, ...batch.map((c) => c.workDate)];
      setSaved(done);
      setRestConfirmed(false);
      setReason("");
      void utils.schedules.getWeeklyBoardPage.invalidate(undefined, {
        refetchType: "none",
      });
      void utils.schedules.getWeeklyBoard.invalidate();
      void utils.schedules.getWeeklyBoardExport.invalidate();
      void utils.schedules.listPeriods.invalidate();
      void utils.schedules.listAssignments.invalidate();
      void utils.schedules.getWorkerTimeline.invalidate();
      void utils.schedules.getPublishedWhatsAppTrialPreview.invalidate();
      void utils.policies.breakReport.invalidate();
      void utils.overtime.list.invalidate();
      void utils.shifts.board.invalidate({ weekStart });
      if (pending.length === batch.length) {
        if (!dropping)
          toast.success(directEdit
            ? t("حُفظ التصحيح وبقي الجدول منشورًا", "Correction saved. Schedule remains published.", "تصحیح محفوظ ہو گئی۔ شیڈول شائع رہے گا۔")
            : t(
              "حُفظت التعديلات كمسودة بانتظار الاعتماد",
              "Saved as a draft for approval",
              "منظوری کے لیے مسودہ محفوظ ہو گیا",
            ),
          );
        onClose();
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      sending.current = false;
    }
  }
  if (dropping) {
    if (dropProblem) return null;
    const rows = plan?.rows.filter((row) =>
      batch.some((change) => change.workDate === row.date),
    );
    const datesText =
      selected.length > 1
        ? batch
            .map((change) => dateLabel(change.workDate))
            .join(language === "en" ? ", " : "، ")
        : "";
    const warning = rows?.find((row) => row.warning)?.warning;
    const draftNotice = weekStart > sundayOf(today) && data?.periods.some(p => p.status === "published")
      ? t(
          "سيعود الأسبوع إلى مسودة تتطلب الاعتماد مجددًا.",
          "This week will return to draft and require approval again.",
          "یہ ہفتہ دوبارہ مسودہ بن جائے گا اور دوبارہ منظوری درکار ہوگی۔",
        )
      : "";
    const question = plan?.swap
      ? t(
          `هل توافق على نقل الراحة إلى ${dateLabel(plan.swap.workDate)} ونقل الدوام كاملًا إلى ${dateLabel(plan.swap.restDate)}؟`,
          `Move rest to ${dateLabel(plan.swap.workDate)} and all shifts to ${dateLabel(plan.swap.restDate)}?`,
          `آرام ${dateLabel(plan.swap.workDate)} اور تمام شفٹیں ${dateLabel(plan.swap.restDate)} کو منتقل کریں؟`,
        )
      : t(
          "هل توافق على الاستبدال؟",
          "Confirm replacement?",
          "کیا آپ تبدیلی منظور کرتے ہیں؟",
        );
    return createPortal(
      <div
        className={retro ? "sv-drop-confirm sv-rest-correction" : "sv-drop-confirm"}
        role="alertdialog"
        aria-labelledby="sv-drop-question"
        dir={language === "en" ? "ltr" : "rtl"}
      >
        <span id="sv-drop-question" aria-live="polite">
          {!plan
            ? t("جارٍ التحقق…", "Checking…", "جانچ جاری ہے…")
            : [datesText, warning, draftNotice, question].filter(Boolean).join(" · ")}
        </span>
        {retro && (
          <label>
            {t("سبب التبديل (3 أحرف على الأقل)", "Reason for swap (at least 3 characters)", "تبدیلی کی وجہ (کم از کم 3 حروف)")}
            <textarea required minLength={3} maxLength={2000} rows={2} disabled={busy}
              value={reason} onChange={e => setReason(e.target.value)} />
            <small>{data?.directRestSwap ? t(
              "اضغط «نعم» لحفظ التبديل مباشرة دون انتظار موافقة.",
              "Select Yes to save the swap immediately. No approval is required.",
              "تبدیلی فوراً محفوظ کرنے کے لیے ہاں دبائیں۔ منظوری کی ضرورت نہیں۔")
              : t("تُحال التعارضات والأسابيع السابقة أو المقفلة للشؤون الإدارية.",
              "Conflicts, past weeks and locked schedules require administrative review.",
              "تضادات، پچھلے ہفتوں اور بند شیڈول کے لیے انتظامی منظوری درکار ہے۔")}</small>
          </label>
        )}
        <button type="button" disabled={!allowed} onClick={() => void submit()}>
          {t("نعم", "Yes", "ہاں")}
        </button>
        <button
          type="button"
          autoFocus
          disabled={busy}
          onClick={() => close(true)}
        >
          {t("لا", "No", "نہیں")}
        </button>
      </div>,
      document.body,
    );
  }
  const cancel = t("إلغاء", "Cancel", "منسوخ");
  const reset = t("تراجع", "Reset", "واپس");
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent
        className="sv-quick-dialog"
        dir={language === "en" ? "ltr" : "rtl"}
        showCloseButton={false}
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          (e.currentTarget as HTMLElement)?.focus();
        }}
      >
        <div className="sv-q-head">
          <div>
            <DialogTitle>
              {editing
                ? t("تعديل الوقت", "Edit time", "وقت میں تبدیلی")
                : t("نسخ الفترة", "Copy shift", "شفٹ نقل کریں")}
            </DialogTitle>
            <DialogDescription>
              {shiftWorkerName(worker, language)} ·{" "}
              <bdi>{worker.employeeId}</bdi> ·{" "}
              {shiftDateLabel(request.sourceDate, language, {
                weekday: "long",
              })}
            </DialogDescription>
          </div>
          <button
            type="button"
            aria-label={cancel}
            disabled={busy}
            onClick={() => close()}
          >
            <X size={18} />
          </button>
        </div>
        <div className="sv-q-scroll">
          <div className="sv-q-source">
            <bdi dir="ltr">
              {shiftClockRange(original.startTime, original.endTime)}
            </bdi>
            <span>
              {[
                period.costCenter,
                period.locationName,
                period.departmentName,
                period.jobTitleName,
                period.supervisorName,
              ]
                .filter(Boolean)
                .join(" · ")}
            </span>
            <small>
              {t("الاستراحة", "Break", "وقفہ")}{" "}
              {period.originalBreakMinutes ?? period.breakMinutes}{" "}
              {t("د", "min", "منٹ")}
            </small>
          </div>
          {editing && (
            <QuickTimeControls
              language={language}
              value={times}
              disabled={busy || !!problem}
              onChange={(value) => {
                setTimes(value);
                setRestConfirmed(false);
                setError("");
              }}
            />
          )}
          {problem ? (
            <div className="sv-q-error" role="alert">
              {supervisorMessage(problem, language)}
              {board.isError && (
                <button type="button" onClick={() => void board.refetch()}>
                  {t("إعادة المحاولة", "Retry", "دوبارہ کوشش")}
                </button>
              )}
            </div>
          ) : !plan ? (
            <p role="status">
              {t(
                "جارٍ التحقق من الفترات…",
                "Checking schedule…",
                "شفٹیں چیک ہو رہی ہیں…",
              )}
            </p>
          ) : (
            <>
              {!editing && (
                <>
                  <p>
                    {t(
                      "اختر أيام النسخ. تبقى الفترة الأصلية كما هي.",
                      "Choose dates. The original shift stays in place.",
                      "دن منتخب کریں۔ اصل شفٹ برقرار رہے گی۔",
                    )}
                  </p>
                  <div className="sv-q-dates">
                    {plan.rows.map((row) => {
                      const done = saved.includes(row.date);
                      const checked =
                        !!row.change && selected.includes(row.date);
                      const prev = row.previous;
                      const changedAssignment =
                        prev &&
                        (prev.costCenterId !== period.costCenterId ||
                          prev.departmentId !== period.departmentId ||
                          prev.locationId !== period.locationId ||
                          prev.jobTitleId !== period.jobTitleId ||
                          prev.breakMinutes !==
                            (period.originalBreakMinutes ??
                              period.breakMinutes));
                      return (
                        <label
                          key={row.date}
                          data-selected={checked}
                          data-disabled={!row.change}
                          data-current={
                            plan.perDay &&
                            row.date === next &&
                            pending.length > 1
                          }
                        >
                          {done ? (
                            <Check size={16} />
                          ) : (
                            <input
                              type="checkbox"
                              checked={checked}
                              disabled={!row.change || busy}
                              onChange={() => toggle(row.date)}
                            />
                          )}
                          <span>{dateLabel(row.date)}</span>
                          <span>
                            {done
                              ? t("تم الحفظ", "Saved", "محفوظ")
                              : row.blocked ||
                                (prev ? (
                                  <>
                                    {t("استبدال", "Replace", "تبدیل کریں")}{" "}
                                    <bdi dir="ltr">
                                      {shiftClockRange(
                                        prev.startTime,
                                        prev.endTime,
                                      )}
                                    </bdi>
                                    {changedAssignment && (
                                      <small>
                                        {t(
                                          "سيُستبدل التكليف أو الاستراحة أيضًا",
                                          "Assignment or break will also change",
                                          "تعیناتی یا وقفہ بھی تبدیل ہوگا",
                                        )}
                                      </small>
                                    )}
                                  </>
                                ) : (
                                  t("إضافة فترة", "Add shift", "شفٹ شامل کریں")
                                ))}
                            {row.rest && row.change && !done && (
                              <small>
                                {t(
                                  "عمل في يوم الراحة",
                                  "Rest-day work",
                                  "آرام کے دن کام",
                                )}
                              </small>
                            )}
                            {row.warning && checked && (
                              <small>{row.warning}</small>
                            )}
                          </span>
                        </label>
                      );
                    })}
                  </div>
                </>
              )}
              {editing && plan.rows[0]?.blocked && !plan.rows[0].unchanged && (
                <p role="alert" className="sv-q-error">
                  {plan.rows[0].blocked}
                </p>
              )}
              {editing && plan.rows[0]?.warning && (
                <p className="sv-q-note">{plan.rows[0].warning}</p>
              )}
              <div className="sv-q-totals" aria-live="polite">
                <span>
                  {t("مخطط الأسبوع", "Week planned", "ہفتے کا شیڈول")}
                  <bdi>{balanceTime(plan.planned)}</bdi>
                </span>
                <span>
                  {t("المتبقي للجدولة", "To schedule", "باقی")}
                  <bdi>
                    {balanceTime(
                      plan.required === null ? null : plan.remaining,
                    )}
                  </bdi>
                </span>
                <span>
                  {t("إضافي متوقع", "Est. extra", "متوقع اوور ٹائم")}
                  <bdi>
                    {balanceTime(plan.required === null ? null : plan.extra)}
                  </bdi>
                </span>
              </div>
              {plan.independentMinutes > 0 && (
                <p>
                  {t(
                    "ساعات مستقلة في الراحة أو الإجازة",
                    "Separate rest or leave hours",
                    "آرام یا چھٹی کے الگ گھنٹے",
                  )}{" "}
                  <bdi>{balanceTime(plan.independentMinutes)}</bdi>
                </p>
              )}
              {plan.perDay && pending.length > 1 && (
                <p className="sv-q-note">
                  {t(
                    "سياسة المشرف تتطلب حفظ كل يوم على حدة. الأرقام تشمل كل الأيام المحددة.",
                    "Save each day separately under supervisor policy. Totals include all selections.",
                    "نگران ہر دن الگ محفوظ کرے۔ مجموعہ تمام منتخب دنوں کا ہے۔",
                  )}
                </p>
              )}
              {restDates.length > 0 && (
                <label className="sv-q-note">
                  <input
                    type="checkbox"
                    checked={restConfirmed}
                    disabled={busy}
                    onChange={(e) => setRestConfirmed(e.target.checked)}
                  />{" "}
                  {t(
                    "أؤكد جدولة عمل في الراحة الأسبوعية",
                    "Confirm rest-day work",
                    "آرام کے دن کام کی تصدیق",
                  )}{" "}
                  · {restDates.map(dateLabel).join("، ")}
                </label>
              )}
              {(needsReason || (editing && plan.rows[0]?.unchanged)) && (
                <label className="sv-q-reason">
                  {t("سبب التعديل", "Reason for change", "تبدیلی کی وجہ")}
                  <input
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    maxLength={2000}
                    disabled={busy}
                    placeholder={t(
                      "ثلاثة أحرف على الأقل",
                      "At least 3 characters",
                      "کم از کم تین حروف",
                    )}
                  />
                </label>
              )}
              {pending.length > 0 && (
                <small>
                  {data?.temporaryPunchEdit && data.periods.some(p=>p.status==="published") && batch.every(c=>c.workDate<=today)
                    ? t("يُحفظ التعديل مباشرة ويبقى الجدول منشورًا.",
                        "Changes apply immediately. The schedule stays published.",
                        "تبدیلی فوراً نافذ ہوگی۔ شیڈول شائع رہے گا۔")
                    : t(
                    "الحفظ كمسودة، ويحتاج الجدول إلى اعتماد.",
                    "Saves as a draft. Approval is required.",
                    "مسودے کو منظوری کی ضرورت ہے۔",
                  )}
                </small>
              )}
            </>
          )}
        </div>
        {error && (
          <p role="alert" className="sv-q-error">
            {supervisorMessage(error, language)}
          </p>
        )}
        <div className="sv-q-foot">
          <button type="button" disabled={busy} onClick={() => close(true)}>
            {saved.length ? t("إغلاق", "Close", "بند کریں") : cancel}
          </button>
          <button
            type="button"
            disabled={busy || !dirty}
            onClick={() => {
              setTimes(original);
              setSelected(saved);
              setReason("");
              setRestConfirmed(false);
              setError("");
            }}
          >
            <RotateCcw size={14} />
            {reset}
          </button>
          <button
            type="button"
            className="sv-q-save"
            onClick={() => void submit()}
            disabled={!allowed}
          >
            <Save size={16} />
            {busy
              ? t("جارٍ الحفظ…", "Saving…", "محفوظ ہو رہا ہے…")
              : t("حفظ", "Save", "محفوظ کریں")}
            {!editing &&
              !busy &&
              next &&
              (plan?.perDay
                ? " " + dateLabel(next)
                : " (" + batch.length + ")")}
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
