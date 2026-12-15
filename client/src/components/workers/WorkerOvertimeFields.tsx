import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useLanguage } from "@/lib/i18n";
import {
  DEFAULT_WEEKLY_MINUTES,
  type WorkerOvertimePolicy,
} from "@shared/worker-duty";

export function overtimeDraft(policy?: WorkerOvertimePolicy) {
  const minutes = policy?.weeklyMinutes ?? DEFAULT_WEEKLY_MINUTES;
  return {
    mode: policy?.mode ?? "weekly",
    hours: String(Math.floor(minutes / 60)),
    minutes: String(minutes % 60),
  };
}
type Draft = ReturnType<typeof overtimeDraft>;
export function overtimeInput(draft: Draft): WorkerOvertimePolicy | null {
  const hours = Number(draft.hours),
    minutes = Number(draft.minutes);
  const total = hours * 60 + minutes;
  if (
    !draft.hours.trim() ||
    !draft.minutes.trim() ||
    !Number.isInteger(hours) ||
    !Number.isInteger(minutes) ||
    hours < 0 ||
    minutes < 0 ||
    minutes > 59 ||
    total < 30 ||
    total > 168 * 60
  )
    return null;
  return { mode: draft.mode, weeklyMinutes: total };
}

export function WorkerOvertimeFields({
  id,
  value,
  onChange,
  disabled = false,
}: {
  id: string;
  value: Draft;
  onChange: (value: Draft) => void;
  disabled?: boolean;
}) {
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
              onChange={() =>
                onChange({
                  ...(!overtimeInput(value) ? overtimeDraft() : value),
                  mode,
                })
              }
            />
            {mode === "weekly"
              ? t("أسبوعي", "Weekly", "ہفتہ وار")
              : t("يومي", "Daily", "روزانہ")}
          </label>
        ))}
      </div>
      {value.mode === "weekly" && (
        <div className="flex flex-wrap items-end gap-3">
          <div className="space-y-1">
            <Label htmlFor={id + "-hours"}>
              {t(
                "الساعات الأسبوعية المطلوبة",
                "Required weekly hours",
                "مطلوبہ ہفتہ وار گھنٹے",
              )}
            </Label>
            <Input
              id={id + "-hours"}
              type="number"
              min={0}
              max={168}
              step={1}
              value={value.hours}
              onChange={(e) => onChange({ ...value, hours: e.target.value })}
            />
          </div>
          <div className="w-24 space-y-1">
            <Label htmlFor={id + "-minutes"}>
              {t("الدقائق", "Minutes", "منٹ")}
            </Label>
            <Input
              id={id + "-minutes"}
              type="number"
              min={0}
              max={59}
              step={1}
              value={value.minutes}
              onChange={(e) => onChange({ ...value, minutes: e.target.value })}
            />
          </div>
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
