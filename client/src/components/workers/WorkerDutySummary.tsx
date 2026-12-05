import { useLanguage } from "@/lib/i18n";
import { reconstructWorkerDuty } from "@shared/worker-duty";

export function WorkerDutySummary({
  requiredMinutes,
  hoursIncludeBreak,
  breakMinutes,
  showUnknown = false,
}: {
  requiredMinutes: number;
  hoursIncludeBreak?: boolean;
  breakMinutes?: number | null;
  showUnknown?: boolean;
}) {
  const { language } = useLanguage();
  const text = (ar: string, en: string, ur: string) =>
    ({ ar, en, ur })[language];
  const duration = (minutes: number) =>
    `${Math.floor(minutes / 60)} ${text("س", "h", "گھنٹے")} ${minutes % 60} ${text("د", "min", "منٹ")}`;
  const canReconstruct =
    hoursIncludeBreak === false ||
    (hoursIncludeBreak === true && typeof breakMinutes === "number");
  const entered = canReconstruct
    ? reconstructWorkerDuty({
        requiredMinutes,
        hoursIncludeBreak,
        breakMinutes,
      }).enteredMinutes
    : null;
  return (
    <div className="space-y-1 text-sm">
      <p>
        <span className="font-medium">
          {text("صافي العمل اليومي:", "Daily net work:", "روزانہ خالص کام:")}
        </span>{" "}
        {duration(requiredMinutes)}
      </p>
      {hoursIncludeBreak !== undefined ? (
        <>
          {entered !== null && (
            <p>
              {text("الساعات المدخلة:", "Entered hours:", "درج کردہ اوقات:")}{" "}
              {duration(entered)}
            </p>
          )}
          <p>
            {text("تشمل الاستراحة:", "Include the break:", "وقفہ شامل ہے:")}{" "}
            {hoursIncludeBreak
              ? text("نعم", "Yes", "ہاں")
              : text("لا", "No", "نہیں")}
          </p>
          {hoursIncludeBreak && typeof breakMinutes === "number" ? (
            <p>
              {text("مدة الاستراحة:", "Break duration:", "وقفے کا دورانیہ:")}{" "}
              {breakMinutes} {text("دقيقة", "min", "منٹ")}
            </p>
          ) : hoursIncludeBreak ? (
            <p className="text-muted-foreground">
              {text(
                "مدة الاستراحة غير محفوظة في السجل.",
                "Break duration was not recorded.",
                "وقفے کا دورانیہ ریکارڈ میں محفوظ نہیں۔",
              )}
            </p>
          ) : (
            <p className="text-xs text-muted-foreground">
              {text(
                "الاستراحة منفصلة وفق سياسة اليوم.",
                "The break is separate under the day's policy.",
                "وقفہ دن کی پالیسی کے مطابق الگ ہے۔",
              )}
            </p>
          )}
        </>
      ) : (
        showUnknown && (
          <p className="text-xs text-muted-foreground">
            {text(
              "طريقة إدخال الاستراحة غير محفوظة في هذا السجل.",
              "The break-entry mode was not recorded in this entry.",
              "اس اندراج میں وقفے کے اوقات درج کرنے کا طریقہ محفوظ نہیں۔",
            )}
          </p>
        )
      )}
    </div>
  );
}
