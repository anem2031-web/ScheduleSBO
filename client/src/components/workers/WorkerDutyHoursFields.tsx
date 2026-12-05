import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useLanguage } from "@/lib/i18n";
import { workerDutyDraftInput, type WorkerDutyDraft } from "./worker-duty-form";

export function WorkerDutyHoursFields({
  id,
  value,
  onChange,
  disabled = false,
  inputClassName,
}: {
  id: string;
  value: WorkerDutyDraft;
  onChange: (value: WorkerDutyDraft) => void;
  disabled?: boolean;
  inputClassName?: string;
}) {
  const { language } = useLanguage();
  const text = (ar: string, en: string, ur: string) =>
    ({ ar, en, ur })[language];
  let netMinutes: number | null = null;
  try {
    netMinutes = workerDutyDraftInput(value).value.requiredMinutes;
  } catch {
    /* The form reports validation errors before saving. */
  }
  return (
    <fieldset className="space-y-3" disabled={disabled}>
      <legend className="sr-only">
        {text(
          "ساعات العمل والاستراحة",
          "Working hours and break",
          "کام کے اوقات اور وقفہ",
        )}
      </legend>
      <div className="space-y-2">
        <Label htmlFor={`${id}-hours`}>
          {text(
            "ساعات العمل اليومية المطلوبة",
            "Daily required working hours",
            "روزانہ مطلوبہ کام کے اوقات",
          )}
        </Label>
        <Input
          id={`${id}-hours`}
          type="number"
          required
          min="0.5"
          max="24"
          step="any"
          value={value.hours}
          onChange={(event) =>
            onChange({ ...value, hours: event.target.value })
          }
          disabled={disabled}
          className={inputClassName}
          aria-describedby={`${id}-hours-mode ${id}-net`}
        />
      </div>
      <div className="flex items-center gap-2">
        <Checkbox
          id={`${id}-includes-break`}
          checked={value.hoursIncludeBreak}
          disabled={disabled}
          onCheckedChange={(checked) =>
            onChange({ ...value, hoursIncludeBreak: checked === true })
          }
          aria-describedby={`${id}-hours-mode`}
        />
        <Label
          htmlFor={`${id}-includes-break`}
          className="cursor-pointer leading-6"
        >
          {text(
            "الساعات تشمل الاستراحة",
            "Hours include the break",
            "اوقات میں وقفہ شامل ہے",
          )}
        </Label>
      </div>
      <p
        id={`${id}-hours-mode`}
        className="text-xs leading-6 text-muted-foreground"
      >
        {value.hoursIncludeBreak
          ? text(
              "الرقم المدخل يشمل مدة الاستراحة أدناه؛ صافي العمل يساوي المدخل ناقص الاستراحة.",
              "The entered hours include the break below; net work equals the entered time minus the break.",
              "درج کردہ اوقات میں درج ذیل وقفہ شامل ہے؛ خالص کام اوقات میں سے وقفہ نکال کر بنتا ہے۔",
            )
          : text(
              "الرقم المدخل ساعات عمل صافية، والاستراحة منفصلة وفق سياسة اليوم.",
              "The entered hours are net work; the break is separate under the day's policy.",
              "درج کردہ اوقات خالص کام ہیں؛ وقفہ دن کی پالیسی کے مطابق الگ ہے۔",
            )}
      </p>
      {value.hoursIncludeBreak && (
        <div className="space-y-2">
          <Label htmlFor={`${id}-break-minutes`}>
            {text(
              "مدة الاستراحة بالدقائق",
              "Break duration in minutes",
              "وقفے کا دورانیہ منٹ میں",
            )}
          </Label>
          <Input
            id={`${id}-break-minutes`}
            type="number"
            required
            min="0"
            max="120"
            step="1"
            value={value.breakMinutes}
            onChange={(event) =>
              onChange({ ...value, breakMinutes: event.target.value })
            }
            disabled={disabled}
            className={inputClassName}
          />
        </div>
      )}
      <p
        id={`${id}-net`}
        role="status"
        aria-live="polite"
        className="rounded-lg border bg-muted/20 px-3 py-2 text-sm leading-6"
      >
        {netMinutes === null ? (
          text(
            "أدخل ساعات صالحة، مع بقاء 30 دقيقة عمل صافية على الأقل.",
            "Enter valid hours, leaving at least 30 minutes of net work.",
            "درست اوقات درج کریں، کم از کم 30 منٹ خالص کام باقی ہونا چاہیے۔",
          )
        ) : (
          <>
            <span className="font-medium">
              {text(
                "صافي العمل اليومي:",
                "Daily net work:",
                "روزانہ خالص کام:",
              )}
            </span>{" "}
            {Math.floor(netMinutes / 60)} {text("ساعة", "h", "گھنٹے")}{" "}
            {netMinutes % 60} {text("دقيقة", "min", "منٹ")}
          </>
        )}
      </p>
    </fieldset>
  );
}
