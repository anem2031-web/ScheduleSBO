import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, Coffee, AlertCircle, X } from "lucide-react";
import { useLanguage, type Language } from "@/lib/i18n";
import {
  getShiftBreakHistory,
  type ShiftBreakHistory,
} from "@shared/shift-break-history";
import { riyadhParts } from "@shared/operational-day";
import type {
  ShiftDayView,
  ShiftsBoardView,
  ShiftsWorkerView,
} from "@shared/shifts";
import {
  shiftDateLabel,
  shiftText,
  shiftTimeLabel,
  shiftWorkerName,
} from "./shifts-format";
import "./shift-breaks.css";

type Props = {
  worker: ShiftsWorkerView;
  day: ShiftDayView;
  sources: ShiftsBoardView["sources"];
  now: number;
  language?: Language;
  compact?: boolean;
};

function Cup({ status }: { status: ShiftBreakHistory["status"] }) {
  return (
    <span className="sb-cup" aria-hidden="true">
      <Coffee size={15} />
      {status === "back" && <Check size={11} />}
      {(status === "incomplete" || status === "excess") && (
        <AlertCircle size={12} />
      )}
    </span>
  );
}

function labelFor(
  history: ShiftBreakHistory,
  language: Language,
  compact: boolean,
) {
  const text = (...args: [string, string, string]) =>
    shiftText(language, ...args);
  const last = history.entries.at(-1);
  const count = history.entries.length;
  const unit = text("د", "m", "منٹ");
  switch (history.status) {
    case "incomplete":
      return text("سجل ناقص", "Incomplete", "نامکمل");
    case "unused":
      return text("لم تُسجّل", "No break", "وقفہ نہیں");
    case "excess":
      return (
        (history.active
          ? text("تجاوز", "Over", "زائد")
          : text("عاد بتجاوز", "Back, over", "واپس، زائد")) +
        " " +
        Math.ceil(history.excessMinutes) +
        " " +
        unit
      );
    case "out":
      return (
        text("في استراحة", "On break", "وقفے پر") +
        " · " +
        Math.floor(last?.minutes ?? 0) +
        " " +
        unit
      );
    case "back":
      if (count > 1)
        return text("الاستراحات", "Breaks", "وقفے") + " · " + count;
      return compact
        ? Math.floor(last?.minutes ?? 0) + " " + unit
        : text("عاد", "Back", "واپس") +
            " " +
            shiftTimeLabel(last?.inUtc, language);
  }
}

export function ShiftBreaks(props: Props) {
  const { worker, day, sources, now, compact = false } = props;
  const current = useLanguage();
  const language = props.language ?? current.language;
  const [open, setOpen] = useState(false);
  const history = getShiftBreakHistory(day, sources, now);
  if (!history) return null;
  const name = shiftWorkerName(worker, language);
  const date = shiftDateLabel(day.date, language, {
    weekday: "long",
    year: "numeric",
  });
  const label = labelFor(history, language, compact);
  const heading = shiftText(
    language,
    "سجل الاستراحات",
    "Break history",
    "وقفوں کا ریکارڈ",
  );
  const accessible = [heading, name, date, label].join(" · ");
  return (
    <>
      <button
        type="button"
        className="shift-break-chip"
        aria-haspopup="dialog"
        data-status={history.status}
        title={accessible}
        aria-label={accessible}
        onClick={(event) => {
          event.stopPropagation();
          setOpen(true);
        }}
      >
        <Cup status={history.status} />
        <span>{label}</span>
      </button>
      {open &&
        createPortal(
          <BreakDialog
            heading={heading}
            name={name}
            date={date}
            language={language}
            history={history}
            day={day}
            onClose={() => setOpen(false)}
          />,
          document.body,
        )}
    </>
  );
}

type DetailProps = {
  name: string;
  date: string;
  heading: string;
  language: Language;
  history: ShiftBreakHistory;
  day: ShiftDayView;
  onClose: () => void;
};

function BreakDialog({
  name,
  date,
  heading,
  language,
  history,
  day,
  onClose,
}: DetailProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);
  const text = (...args: [string, string, string]) =>
    shiftText(language, ...args);
  const { entries, status, active, excessMinutes } = history;
  const last = entries.at(-1);
  const incomplete = status === "incomplete";
  const title = incomplete
    ? text(
        "حركات الاستراحة غير مكتملة",
        "Incomplete break record",
        "وقفے کا ریکارڈ نامکمل ہے",
      )
    : !last
      ? text("لم تُسجّل استراحة", "No recorded break", "وقفہ ریکارڈ نہیں ہوا")
      : active
        ? text("في استراحة الآن", "On break", "ابھی وقفے پر")
        : text("عاد إلى العمل", "Returned to work", "کام پر واپس آ گیا");
  const mins = (m: number) =>
    new Intl.NumberFormat("en", { maximumFractionDigits: 2 }).format(m) +
    " " +
    text("دقيقة", "min", "منٹ");
  const stamp = (value: string | null) =>
    value ? (
      <time dateTime={value} dir="ltr">
        {shiftTimeLabel(value, language)}
        {riyadhParts(value).date !== day.date && (
          <small>{riyadhParts(value).date}</small>
        )}
      </time>
    ) : (
      <small>{text("غير مسجّل", "Not recorded", "درج نہیں")}</small>
    );
  const summary = (label: string, value: string) => (
    <div className="sb-line">
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  );
  const allowance = text(
    "مدة الاستراحة المجدولة",
    "Scheduled allowance",
    "مقررہ وقفہ",
  );
  return (
    <dialog
      className="shift-break-dialog"
      ref={dialog}
      dir={language === "en" ? "ltr" : "rtl"}
      aria-labelledby={id}
      onCancel={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }}
      onClose={(event) => event.stopPropagation()}
      onClick={(event) => {
        event.stopPropagation();
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="sb-shell">
        <div className="sb-head">
          <h2 id={id}>{heading}</h2>
          <button
            type="button"
            aria-label={text("إغلاق", "Close", "بند کریں")}
            onClick={onClose}
          >
            <X size={18} />
          </button>
        </div>
        <div className="sb-body">
          <h3>{name}</h3>
          <p>{date}</p>
          <div className="sb-banner" data-status={status}>
            <Cup status={status} />
            {title}
          </div>
          {incomplete && (
            <p>
              {text(
                "تحتاج البصمات إلى مراجعة. لا يُفترض وقت للعودة أو التجاوز.",
                "Check the punches. Return and excess time are not inferred.",
                "بائیومیٹرک اندراجات کی جانچ کریں۔ واپسی یا اضافی وقت کا اندازہ نہیں لگایا گیا۔",
              )}
            </p>
          )}
          {!entries.length &&
            summary(
              allowance,
              mins(day.periods.reduce((total, p) => total + p.breakMinutes, 0)),
            )}
          {entries.map((entry, index) => {
            const period = day.periods.find((p) => p.id === entry.periodId)!;
            return (
              <section key={index} className="sb-entry">
                <div className="sb-line">
                  <h4>
                    {text("الاستراحة", "Break", "وقفہ")} {index + 1}
                  </h4>
                  <bdi dir="ltr">
                    {period.startTime.slice(0, 5)} –{" "}
                    {period.endTime.slice(0, 5)}
                  </bdi>
                </div>
                <div className="sb-timestamps">
                  <div>
                    {text("خروج للاستراحة", "Break started", "وقفے کا آغاز")}
                    {stamp(entry.outUtc)}
                  </div>
                  <div>
                    {text("العودة للعمل", "Returned", "واپسی")}
                    {entry.active ? (
                      <small>
                        {text("لم يعد بعد", "Still away", "ابھی واپس نہیں آیا")}
                      </small>
                    ) : (
                      stamp(entry.inUtc)
                    )}
                  </div>
                </div>
                {entry.minutes !== null &&
                  summary(
                    entry.active
                      ? text("الوقت المنقضي", "Elapsed", "گزرا ہوا وقت")
                      : text("المدة الفعلية", "Actual duration", "اصل دورانیہ"),
                    mins(entry.minutes),
                  )}
                {summary(allowance, mins(entry.allowedMinutes))}
                {!entry.allowedMinutes && (
                  <p>
                    {text(
                      "استراحة غير مجدولة تحتاج إلى مراجعة.",
                      "Unscheduled break for review.",
                      "غیر مقررہ وقفے کی جانچ کریں۔",
                    )}
                  </p>
                )}
                {!incomplete &&
                  (entry.active && !entry.excessMinutes
                    ? summary(
                        text("المتبقي للاستراحة", "Remaining", "باقی وقت"),
                        mins(entry.allowedMinutes - entry.minutes!),
                      )
                    : summary(
                        text(
                          "تجاوز المدة",
                          "Over allowance",
                          "مقررہ وقت سے زائد",
                        ),
                        mins(entry.excessMinutes),
                      ))}
              </section>
            );
          })}
          {!incomplete && entries.length > 1 && (
            <>
              {summary(
                text("مجموع الاستراحات", "Total break time", "وقفوں کا کل وقت"),
                mins(
                  entries.reduce((sum, entry) => sum + (entry.minutes ?? 0), 0),
                ),
              )}
              {summary(
                text("إجمالي التجاوز", "Total over allowance", "کل اضافی وقت"),
                mins(excessMinutes),
              )}
            </>
          )}
          <p>
            {text(
              "الوقت بتوقيت الرياض. التجاوز المعروض للمراجعة فقط.",
              "Riyadh time. Excess duration is for review only.",
              "ریاض کا وقت۔ اضافی وقت صرف جائزے کے لیے ہے۔",
            )}
          </p>
        </div>
      </div>
    </dialog>
  );
}
