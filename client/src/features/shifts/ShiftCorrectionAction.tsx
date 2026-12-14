import { useState } from "react";
import { PencilLine } from "lucide-react";
import { trpc } from "@/lib/trpc";
import type { Language } from "@/lib/i18n";
import type { ShiftPeriodView } from "@shared/shifts";
import { periodClockRange } from "@/components/schedules/period-destination";
import { shiftText } from "./shifts-format";

export function ShiftCorrectionAction({
  workerId,
  period,
  language,
}: {
  workerId: number;
  period: ShiftPeriodView;
  language: Language;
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
    },
  });
  const last = query.data?.[0];
  const sent = submit.data?.id;
  const pending =
    last?.status === "pending" || (sent != null && (!last || last.id < sent));
  const title = t(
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
    <div className="sp-correction">
      <button
        type="button"
        className="sp-correction-link"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <PencilLine size={14} aria-hidden="true" />
        {decision
          ? decision + " · " + t("التفاصيل", "Details", "تفصیل")
          : title}
      </button>
      {open && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (!valid || submit.isPending || query.isFetching || query.isError)
              return;
            submit.mutate({
              assignmentId: period.id,
              workerId,
              originalStart,
              originalEnd,
              proposed: remove ? null : { startTime: start, endTime: end },
              reason: reason.trim(),
            });
          }}
        >
          {decision && last?.note && <p dir="auto">{last.note}</p>}
          <div>
            {decision && <strong>{title} · </strong>}
            {t("الوقت الحالي", "Current hours", "موجودہ وقت")}{" "}
            <bdi>{periodClockRange(originalStart, originalEnd)}</bdi>
          </div>
          {!remove && (
            <div className="sp-correction-times">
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
              {submit.error.message}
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
          <div className="sp-correction-buttons">
            <button
              className="sp-button sp-button-primary"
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
              onClick={() => setOpen(false)}
            >
              {t("رجوع", "Back", "واپس")}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
