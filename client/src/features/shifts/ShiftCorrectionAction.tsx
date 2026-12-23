import { supervisorMessage } from "@/lib/supervisor-message";
import { useEffect, useState } from "react";
import { PencilLine } from "lucide-react";
import { trpc } from "@/lib/trpc";
import type { Language } from "@/lib/i18n";
import type { ShiftPeriodView } from "@shared/shifts";
import { shiftClockRange, shiftText } from "./shifts-format";

type MakeupRef = { id: string; issueHash: string };
type Period = Pick<ShiftPeriodView, "id" | "startTime" | "endTime">;
type DraftChange = (id: number, state: "dirty" | "saving" | null) => void;

export function ShiftReviewAction(props: {
  onDraftChange?: DraftChange;
  workerId: number;
  period: ShiftPeriodView;
  language: Language;
  date: string;
}) {
  const a = props.period.attendance;
  if (
    !a.excludedMakeupMinutes ||
    !a.lateMinutes ||
    a.actualMinutes === null ||
    !["completed", "needs_review"].includes(a.status) ||
    !a.checkOutUtc
  )
    return <ShiftCorrectionAction {...props} />;
  return <MakeupReview {...props} />;
}

function MakeupReview({
  onDraftChange,
  workerId,
  period,
  language,
  date,
}: {
  onDraftChange?: DraftChange;
  workerId: number;
  period: ShiftPeriodView;
  language: Language;
  date: string;
}) {
  const t = (ar: string, en: string, ur: string) =>
    shiftText(language, ar, en, ur);
  const cases = trpc.policies.reviews.useQuery(
    { workerId, fromDate: date, toDate: date, kind: "late" },
    { staleTime: 0, refetchOnWindowFocus: true, retry: 1 },
  );
  const review = cases.data?.items.find(
    (r) => r.periodId === period.id && r.status !== "withdrawn",
  );
  const evidence = review?.makeup;
  const matches =
    evidence &&
    evidence.startTime === period.startTime.slice(0, 5) &&
    evidence.endTime === period.endTime.slice(0, 5) &&
    evidence.checkInUtc === period.attendance.checkInUtc &&
    evidence.checkOutUtc === period.attendance.checkOutUtc &&
    evidence.excludedMinutes === period.attendance.excludedMakeupMinutes;
  return (
    <div className="mt-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-stone-900">
      <strong>
        {t(
          "محاولة تعويض تأخير",
          "Late arrival makeup attempt",
          "تاخیر پوری کرنے کی کوشش",
        )}
      </strong>
      {cases.isPending ? (
        <p role="status">{t("جارٍ التحقق…", "Checking…", "جانچ جاری ہے…")}</p>
      ) : !matches ? (
        <button
          type="button"
          className="block py-2 underline"
          disabled={cases.isFetching}
          onClick={() => void cases.refetch()}
        >
          {t(
            "لم تتم مطابقة سجل التأخير. إعادة التحقق",
            "Late record not matched. Check again",
            "تاخیر کا ریکارڈ نہیں ملا۔ دوبارہ جانچیں",
          )}
        </button>
      ) : review.status !== "awaiting_explanation" ? (
        <p role="status">
          {review.status === "awaiting_hr"
            ? t(
                "سُجّلت إفادتك بانتظار الشؤون الإدارية",
                "Explanation sent for review",
                "وضاحت جائزے کے لیے بھیجی گئی",
              )
            : t(
                "تمت مراجعة التأخير",
                "Late arrival reviewed",
                "تاخیر کا جائزہ مکمل",
              )}
        </p>
      ) : null}
      {!cases.isPending &&
        (!matches || review.status === "awaiting_explanation") && (
          <ShiftCorrectionAction
            onDraftChange={onDraftChange}
            key={matches ? review.issueHash : "unmatched"}
            workerId={workerId}
            period={period}
            language={language}
            makeup={
              matches
                ? { id: review.id, issueHash: review.issueHash }
                : undefined
            }
          />
        )}
    </div>
  );
}

export function ShiftCorrectionAction({
  onDraftChange,
  workerId,
  period,
  language,
  makeup,
}: {
  onDraftChange?: DraftChange;
  workerId: number;
  period: Period;
  language: Language;
  makeup?: MakeupRef;
}) {
  const t = (ar: string, en: string, ur: string) =>
    shiftText(language, ar, en, ur);
  const originalStart = period.startTime.slice(0, 5);
  const originalEnd = period.endTime.slice(0, 5);
  const [start, setStart] = useState(originalStart);
  const [end, setEnd] = useState(originalEnd);
  const [remove, setRemove] = useState(false);
  const [reason, setReason] = useState("");
  const [open, setOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const utils = trpc.useUtils();
  const query = trpc.schedules.shiftCorrections.useQuery(
    { assignmentId: period.id },
    { gcTime: 0, staleTime: 0, refetchOnWindowFocus: true, retry: 1 },
  );
  const submit = trpc.schedules.submitShiftCorrection.useMutation({
    onSuccess: () => {
      setOpen(false);
      setReason("");
      setRemove(false);
      setStart(originalStart);
      setEnd(originalEnd);
      void utils.schedules.shiftCorrections.invalidate();
    },
    onError: () => {
      void query.refetch();
      if (makeup) void utils.policies.reviews.invalidate();
    },
  });
  const confirm = trpc.schedules.confirmLateArrival.useMutation({
    onSuccess: async () => {
      await Promise.all([
        utils.policies.reviews.invalidate(),
        utils.policies.history.invalidate(),
      ]);
      setConfirming(false);
    },
    onError: () => {
      void query.refetch();
      void utils.policies.reviews.invalidate();
    },
  });
  const last = query.data?.[0];
  const sent = submit.data?.id;
  const pending =
    last?.status === "pending" || (sent != null && (!last || last.id < sent));
  const dirty = open && !pending && (start !== originalStart || end !== originalEnd || remove || reason.length > 0);
  const saving = Boolean(submit.isPending || confirm.isPending);
  useEffect(() => {
    onDraftChange?.(period.id, saving ? "saving" : dirty ? "dirty" : null);
    return () => onDraftChange?.(period.id, null);
  }, [period.id, dirty, saving, onDraftChange]);
  const cancelDraft = () => {
    if (saving || (dirty && !window.confirm(t(
      "هل تريد تجاهل تعديلات الطلب؟",
      "Discard the changes to this request?",
      "درخواست میں تبدیلیاں ضائع کریں؟",
    )))) return;
    setStart(originalStart);
    setEnd(originalEnd);
    setRemove(false);
    setReason("");
    setOpen(false);
  };
  const title = makeup
    ? t(
        "طلب تصحيح الدوام",
        "Request schedule correction",
        "شیڈول درست کرنے کی درخواست",
      )
    : t(
        "طلب تعديل بعد البصمة",
        "Request a change after check-in",
        "حاضری کے بعد تبدیلی کی درخواست",
      );
  const valid =
    reason.trim().length >= 3 &&
    (remove ||
      (start &&
        end &&
        start !== end &&
        (start !== originalStart || end !== originalEnd)));

  if (query.isPending) return null;
  if (pending)
    return (
      <p className="sp-correction" role="status">
        {t(
          "طلب التعديل بانتظار الاعتماد",
          "Change awaiting approval",
          "تبدیلی منظوری کی منتظر ہے",
        )}
        {" · #"}
        {sent ?? last?.id}
      </p>
    );
  if (query.isError && !open)
    return (
      <button
        type="button"
        className="sp-correction-link"
        onClick={() => void query.refetch()}
      >
        {t(
          "تعذّر عرض حالة الطلب، أعد المحاولة",
          "Status unavailable. Retry",
          "حالت دستیاب نہیں، دوبارہ کوشش کریں",
        )}
      </button>
    );
  const decision =
    last?.status === "approved"
      ? t("اعتُمد التعديل", "Change approved", "تبدیلی منظور ہوئی")
      : last?.status === "rejected"
        ? t("رُفض التعديل", "Change rejected", "تبدیلی مسترد ہوئی")
        : null;
  return (
    <div className="sp-correction space-y-2">
      {makeup && !open && (
        <div className="mb-2 space-y-2">
          {decision && (
            <p>
              {decision} · {last?.note}
            </p>
          )}
          {confirming && (
            <p>
              {t(
                "أؤكد أنني لم أطلب تغيير الموعد. يبقى التأخير مسجلًا وتُرسل إفادتي للشؤون الإدارية.",
                "I did not change the shift. The lateness stays on record and my statement goes to HR.",
                "میں نے وقت نہیں بدلا۔ تاخیر برقرار رہے گی اور وضاحت انتظامیہ کو بھیجی جائے گی۔",
              )}
            </p>
          )}
          {confirm.error && <p role="alert">{supervisorMessage(confirm.error.message, language)}</p>}
          <button
            type="button"
            className="sp-button rounded-lg border px-3 py-2"
            disabled={confirm.isPending || query.isFetching || query.isError}
            onClick={() =>
              confirming
                ? confirm.mutate({
                    workerId,
                    assignmentId: period.id,
                    originalStart,
                    originalEnd,
                    makeup,
                  })
                : setConfirming(true)
            }
          >
            {confirming
              ? t(
                  "تأكيد وإرسال الإفادة",
                  "Confirm and send",
                  "تصدیق کرکے بھیجیں",
                )
              : t("تثبيت التأخير", "Confirm lateness", "تاخیر کی تصدیق")}
          </button>
          {confirming && (
            <button
              type="button"
              disabled={confirm.isPending}
              className="mx-3"
              onClick={() => setConfirming(false)}
            >
              {t("رجوع", "Back", "واپس")}
            </button>
          )}
        </div>
      )}
      {(!makeup || !confirming) && (
        <button
          type="button"
          className="sp-correction-link inline-flex items-center gap-1 font-medium underline"
          aria-expanded={open}
          disabled={saving}
          onClick={() => open ? cancelDraft() : setOpen(true)}
        >
          <PencilLine size={14} aria-hidden="true" />
          {decision && !makeup
            ? decision + " · " + t("التفاصيل", "Details", "تفصیل")
            : title}
        </button>
      )}
      {open && (
        <form
          className="grid gap-3 [&_input]:rounded-md [&_input]:border [&_input]:p-2 [&_textarea]:block [&_textarea]:w-full [&_textarea]:rounded-md [&_textarea]:border [&_textarea]:p-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (!valid || submit.isPending || query.isFetching || query.isError)
              return;
            submit.mutate({
              assignmentId: period.id,
              workerId,
              originalStart,
              originalEnd,
              makeup,
              proposed: remove ? null : { startTime: start, endTime: end },
              reason: reason.trim(),
            });
          }}
        >
          {decision && last?.note && <p dir="auto">{last.note}</p>}
          <div>
            {decision && <strong>{title} · </strong>}
            {t("الوقت الحالي", "Current hours", "موجودہ وقت")}{" "}
            <bdi>{shiftClockRange(originalStart, originalEnd)}</bdi>
          </div>
          {!remove && (
            <div className="sp-correction-times flex flex-wrap gap-3 [&_label]:grid">
              <label>
                {t("البداية المقترحة", "Proposed start", "مجوزہ آغاز")}
                <input
                  type="time"
                  required
                  value={start}
                  onChange={(e) => setStart(e.target.value)}
                />
              </label>
              <label>
                {t("النهاية المقترحة", "Proposed end", "مجوزہ اختتام")}
                <input
                  type="time"
                  required
                  value={end}
                  onChange={(e) => setEnd(e.target.value)}
                />
              </label>
            </div>
          )}
          {!makeup && (
            <label>
              <input
                type="checkbox"
                checked={remove}
                onChange={(e) => setRemove(e.target.checked)}
              />{" "}
              {t(
                "طلب إلغاء الفترة",
                "Request shift cancellation",
                "شفٹ کی منسوخی کی درخواست",
              )}
            </label>
          )}
          <label>
            {t("سبب الطلب", "Reason", "وجہ")}
            <textarea
              required
              minLength={3}
              maxLength={1000}
              rows={2}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </label>
          <p>
            {t(
              "يبقى الجدول كما هو حتى اعتماد الطلب.",
              "The schedule stays unchanged until approval.",
              "منظوری تک شیڈول برقرار رہے گا۔",
            )}
          </p>
          {submit.error && (
            <p role="alert" className="sp-detail-issue">
              {supervisorMessage(submit.error.message, language)}
            </p>
          )}
          {query.isError && (
            <button type="button" onClick={() => void query.refetch()}>
              {t(
                "إعادة التحقق من حالة الطلب",
                "Retry status check",
                "حالت دوبارہ چیک کریں",
              )}
            </button>
          )}
          <div className="sp-correction-buttons flex flex-wrap items-center gap-3">
            <button
              className="sp-button sp-button-primary rounded-md bg-primary px-3 py-2 text-primary-foreground disabled:opacity-50"
              type="submit"
              disabled={
                !valid || submit.isPending || query.isFetching || query.isError
              }
            >
              {submit.isPending
                ? t("جارٍ الإرسال…", "Sending…", "بھیجا جا رہا ہے…")
                : t(
                    "إرسال للاعتماد",
                    "Submit for approval",
                    "منظوری کے لیے بھیجیں",
                  )}
            </button>
            <button
              type="button"
              className="sp-button"
              onClick={cancelDraft}
            >
              {t("رجوع", "Back", "واپس")}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
