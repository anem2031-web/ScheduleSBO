import type { Language } from "@/lib/i18n";
import {
  OPERATIONAL_DAY_START_MINUTES,
  operationalClockMinutes,
} from "@shared/operational-day";
import { balanceTime } from "./roster-model";
import { shiftText } from "./shifts-format";
import "./quick-time-controls.css";

type Times = { startTime: string; endTime: string };
type Target = keyof Times | "both";
type Props = {
  language: Language;
  value: Times;
  onChange: (next: Times) => void;
  disabled?: boolean;
};

const dayStart = OPERATIONAL_DAY_START_MINUTES;
const dayEnd = dayStart + 1440;

function clock(value: string, end = false) {
  if (!value) return null;
  const minutes = operationalClockMinutes(value);
  // 04:30 closes this work day but opens it when used as the start.
  return end && minutes === dayStart ? dayEnd : minutes;
}

/** Keep each step on the selected work date, including across midnight. */
export function nudgeShiftTime(value: Times, target: Target, delta: number) {
  const next = { ...value };
  if (target !== "endTime") {
    const start = clock(value.startTime);
    if (start == null || start + delta < dayStart || start + delta >= dayEnd)
      return null;
    next.startTime = balanceTime((start + delta) % 1440);
  }
  if (target !== "startTime") {
    const end = clock(value.endTime, true);
    if (end == null || end + delta <= dayStart || end + delta > dayEnd)
      return null;
    next.endTime = balanceTime((end + delta) % 1440);
  }
  return next;
}

export function QuickTimeControls({
  language,
  value,
  onChange,
  disabled,
}: Props) {
  const t = (ar: string, en: string, ur: string) =>
    shiftText(language, ar, en, ur);
  const labels = {
    startTime: t("بداية الدوام", "Start", "شروع"),
    endTime: t("نهاية الدوام", "End", "اختتام"),
    both: t("الفترة كاملة", "Entire shift", "پوری شفٹ"),
  };
  const start = clock(value.startTime);
  const end = clock(value.endTime, true);
  const duration =
    start != null && end != null && end > start && end - start < 1440
      ? end - start
      : null;
  const nextDay = t("اليوم التالي", "Next day", "اگلا دن");

  function steps(target: Target) {
    const offsets = target === "both" ? [-30, 30] : [-30, -15, 15, 30];
    return (
      <div className="sv-time-steps" dir="ltr">
        {offsets.map((delta) => {
          const next = nudgeShiftTime(value, target, delta);
          const amount = Math.abs(delta);
          const label =
            delta > 0
              ? t(
                  `تأخير ${labels[target]} ${amount} دقيقة`,
                  `${labels[target]} ${amount} minutes later`,
                  `${labels[target]} ${amount} منٹ بعد`,
                )
              : t(
                  `تقديم ${labels[target]} ${amount} دقيقة`,
                  `${labels[target]} ${amount} minutes earlier`,
                  `${labels[target]} ${amount} منٹ پہلے`,
                );
          return (
            <button
              key={delta}
              type="button"
              disabled={
                disabled || !next || (target === "both" && duration == null)
              }
              aria-label={label}
              title={label}
              onClick={() => next && onChange(next)}
            >
              {delta > 0 ? "+" : "−"}
              {amount}
            </button>
          );
        })}
      </div>
    );
  }

  return (
    <div className="sv-quick-time" dir={language === "en" ? "ltr" : "rtl"}>
      <div className="sv-time-inputs">
        {(["startTime", "endTime"] as const).map((key) => {
          const minutes = key === "startTime" ? start : end;
          return (
            <div key={key}>
              <label>
                <span>
                  {labels[key]}
                  {minutes != null && minutes >= 1440 && (
                    <bdi dir="ltr" title={nextDay}>
                      +1<span className="sr-only"> {nextDay}</span>
                    </bdi>
                  )}
                </span>
                <input
                  type="time"
                  dir="ltr"
                  required
                  disabled={disabled}
                  value={value[key]}
                  onChange={(event) =>
                    onChange({ ...value, [key]: event.currentTarget.value })
                  }
                />
              </label>
              {steps(key)}
            </div>
          );
        })}
      </div>
      <div className="sv-time-move">
        <span>
          {t("تحريك الفترة كاملة", "Move entire shift", "پوری شفٹ منتقل کریں")}
        </span>
        {steps("both")}
      </div>
      <output className="sv-time-duration" aria-live="polite">
        {t("مدة الفترة", "Shift duration", "شفٹ کا دورانیہ")}
        <bdi dir="ltr">{balanceTime(duration)}</bdi>
      </output>
    </div>
  );
}
