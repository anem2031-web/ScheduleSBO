import { useLanguage } from "@/lib/i18n";
import {
  WORK_DAYS_PER_WEEK, weeklyTargetMinutes, type WorkerOvertimePolicy,
} from "@shared/worker-duty";
import { workerDutyDraftInput, type WorkerDutyDraft } from "./worker-duty-form";

export function overtimeDraft(policy?: WorkerOvertimePolicy) {
  return { mode: policy?.mode ?? "weekly" };
}
type Draft = ReturnType<typeof overtimeDraft>;

export function overtimeInput(draft: Draft, duty: WorkerDutyDraft): WorkerOvertimePolicy | null {
  try {
    const { value } = workerDutyDraftInput(duty);
    return { mode: draft.mode, weeklyMinutes: weeklyTargetMinutes(value) };
  } catch {
    return null;
  }
}

export function WorkerOvertimeFields({
  id,
  value,
  duty,
  onChange,
  disabled = false,
}: {
  id: string;
  value: Draft;
  duty: WorkerDutyDraft;
  onChange: (value: Draft) => void;
  disabled?: boolean;
}) {
  const minutes = overtimeInput(value, duty)?.weeklyMinutes;
  const { language } = useLanguage();
  const t = (ar: string, en: string, ur: string) => ({ ar, en, ur })[language];
  return (
    <fieldset disabled={disabled} className="space-y-3 rounded-xl border p-3">
      <legend className="px-1 text-sm font-medium">
        {t("طريقة احتساب الإضافي", "Overtime calculation", "اوور ٹائم کا حساب")}
      </legend>
      <div className="flex gap-5">
        {(["daily", "weekly"] as const).map((mode) => (
          <label className="flex items-center gap-2 text-sm" key={mode}>
            <input
              type="radio"
              name={id}
              checked={mode === value.mode}
              onChange={() => onChange({ mode })}
            />
            {mode === "weekly"
              ? t("أسبوعي", "Weekly", "ہفتہ وار")
              : t("يومي", "Daily", "روزانہ")}
          </label>
        ))}
      </div>
      {value.mode === "weekly" && (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span>{t("المستهدف الأسبوعي", "Weekly target", "ہفتہ وار ہدف")}</span>
          <output className="font-semibold tabular-nums" dir="ltr" aria-live="polite">
            {minutes == null ? "—" : Math.floor(minutes / 60) + ":" + String(minutes % 60).padStart(2, "0")}
          </output>
          <span className="text-muted-foreground">
            {t("ساعات البطاقة اليومية", "Daily card hours", "کارڈ کے روزانہ گھنٹے")} × {WORK_DAYS_PER_WEEK} {t("أيام", "days", "دن")}
          </span>
        </div>
      )}
      <p className="text-xs leading-relaxed text-muted-foreground">
        {value.mode === "weekly"
          ? t(
              "تُجمع فترات الأحد إلى السبت مع الاستراحات المدفوعة. يبرّر مشرف الفترة الزيادة بعد نهاية الأسبوع. العمل يوم الراحة مستقل.",
              "Sunday–Saturday across all shifts, including paid breaks. Supervisors justify excess after week end. Rest-day work is separate.",
              "اتوار سے ہفتہ تک تمام شفٹیں اور ادا شدہ وقفے شامل ہیں۔ ہفتے کے آخر میں نگران اضافی وقت کی وجہ دے گا۔ آرام کے دن کام الگ ہے۔",
            )
          : t(
              "يُراجع كل يوم حسب ساعات البطاقة اليومية، دون ترحيل الزيادة أو العجز إلى يوم آخر.",
              "Each day is assessed separately against daily hours. No carry-over.",
              "ہر دن کا حساب روزانہ کے گھنٹوں کے مطابق الگ ہوگا۔",
            )}
      </p>
    </fieldset>
  );
}
