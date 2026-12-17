import { useEffect, useRef } from "react";
import { Link } from "wouter";
import { Download, X } from "lucide-react";
import { WorkerPhoto } from "@/components/workers/WorkerPhoto";
import type { ShiftsWorkerView } from "@shared/shifts";
import type { Language } from "@/lib/i18n";
import {
  copyFor,
  type RosterActions,
  type WorkerActions,
} from "./SupervisorRoster";
import { balanceTime, plannedSpan, safeCSV } from "./supervisor-model";
import {
  shiftWorkerName,
  shiftDateLabel,
  shiftDayLabel,
} from "./shifts-format";

function reportColumns(language: Language, overtime: boolean) {
  const t = copyFor(language);
  return [
    [t("مستهدف الأسبوع", "Week target", "ہفتے کا ہدف"), "targetMinutes"],
    [t("المخطط", "Planned", "منصوبہ"), "plannedMinutes"],
    [t("الحضور المحتسب", "Counted work", "حاضری"), "actualMinutes"],
    [t("إجازة", "Leave", "چھٹی"), "leaveMinutes"],
    [t("تعويض", "Compensation", "معاوضہ"), "compensationMinutes"],
    [t("الرصيد", "Credited", "کل"), "creditedMinutes"],
    [t("المتبقي", "Left", "باقی"), "remainingMinutes"],
    [t("التأخير", "Late", "تاخیر"), "lateMinutes"],
    ...(overtime
      ? ([
          [
            t("زيادة مخططة", "Planned excess", "منصوبہ بند اضافہ"),
            "plannedExtraMinutes",
          ],
          [
            t("زيادة أسبوعية", "Weekly excess", "ہفتہ وار اضافہ"),
            "extraMinutes",
          ],
        ] as const)
      : []),
  ] as const;
}
function reportFor(
  worker: ShiftsWorkerView,
  language: Language,
  overtime: boolean,
) {
  const t = copyFor(language),
    w = worker.weekly;
  const state =
    !w || w.status === "unavailable"
      ? t("غير متاح", "Unavailable", "دستیاب نہیں")
      : w.status === "partial"
        ? t("غير مكتمل", "Partial", "نامکمل")
        : w.status === "closed"
          ? t("انتهى الأسبوع", "Week ended", "ہفتہ ختم")
          : t("أولي", "Provisional", "عارضی");
  const mode =
    w?.mode === "daily"
      ? t("يومي", "Daily", "روزانہ")
      : w
        ? t("أسبوعي", "Weekly", "ہفتہ وار")
        : "—";
  const values = reportColumns(language, overtime).map(([, key]) =>
    balanceTime(
      key === "targetMinutes" && w?.mode === "daily" ? null : w?.[key],
    ),
  );
  return { worker, mode, state, values };
}

function WeekNote({ language }: { language: Language }) {
  return (
    <p className="sv-note">
      {copyFor(language)(
        "الأوقات بالساعات والدقائق. يشمل الرصيد الاستراحة المدفوعة والإجازة المعتمدة والتعويض. عمل يوم الراحة مستقل، والزيادة المعروضة تحتاج مراجعة وليست اعتمادًا. الأرقام غير المكتملة أولية.",
        "Hours and minutes include paid breaks, credited leave and compensation. Rest-day work is separate. Excess is subject to review. Partial values are provisional.",
        "وقت گھنٹوں اور منٹوں میں ہے۔ ادا شدہ وقفہ، منظور شدہ چھٹی اور معاوضہ شامل ہیں۔ آرام کے دن کا کام الگ ہے۔ اضافی وقت جائزے کے بعد منظور ہو گا۔ نامکمل اعداد عارضی ہیں۔",
      )}
    </p>
  );
}

export function SupervisorReport({
  workers,
  actions,
  weekStart,
  overtime,
  canDownload,
}: {
  workers: ShiftsWorkerView[];
  actions: WorkerActions;
  weekStart: string;
  overtime: boolean;
  canDownload: boolean;
}) {
  const { language } = actions,
    t = copyFor(language);
  const columns = reportColumns(language, overtime);
  const rows = workers.map((w) => reportFor(w, language, overtime));
  const labels = [
    t("الرقم", "ID", "نمبر"),
    t("العامل", "Worker", "ملازم"),
    t("الاحتساب", "Mode", "طریقہ"),
    t("الحالة", "Status", "حالت"),
    ...columns.map((c) => c[0]),
  ];
  function download() {
    const blob = new Blob(
      [
        safeCSV([
          [t("بداية الأسبوع", "Week start", "ہفتے کا آغاز"), ...labels],
          ...rows.map((r) => [
            weekStart,
            r.worker.employeeId,
            shiftWorkerName(r.worker, language),
            r.mode,
            r.state,
            ...r.values,
          ]),
        ]),
      ],
      { type: "text/csv;charset=utf-8;" },
    );
    const a = document.createElement("a");
    a.download = "Wardia-" + weekStart + ".csv";
    a.href = URL.createObjectURL(blob);
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 3000);
  }
  return (
    <>
      <div className="sv-tools">
        <strong>
          {t(
            "ساعات الأسبوع والتأخير",
            "Weekly hours and lateness",
            "ہفتہ وار اوقات اور تاخیر",
          )}
        </strong>
        <Link href="/attendance" className="sv-btn">
          {t("تفاصيل الحضور", "Attendance", "حاضری")}
        </Link>
        {overtime && (
          <Link href="/overtime" className="sv-btn">
            {t("طلبات الإضافي", "Overtime requests", "اوور ٹائم")}
          </Link>
        )}
        {canDownload && (
          <button className="sv-btn" disabled={!rows.length} onClick={download}>
            <Download size={16} />
            {t("تصدير المعروض", "Export visible rows", "ظاہر شدہ قطاریں")} CSV
          </button>
        )}
      </div>
      <div className="sv-scroll">
        <table className="sv-report">
          <thead>
            <tr>
              {labels.map((label) => (
                <th key={label}>{label}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map(({ worker, mode, state, values }) => (
              <tr key={worker.id}>
                <td>{worker.employeeId}</td>
                <td>
                  <button className="flex items-center gap-2" onClick={() => actions.openWorker(worker)}>
                    <WorkerPhoto
                      className="sv-avatar"
                      jpeg={actions.photos[worker.id]}
                      name={shiftWorkerName(worker, language)}
                    />
                    {shiftWorkerName(worker, language)}
                  </button>
                </td>
                <td>{mode}</td>
                <td>{state}</td>
                {values.map((v, i) => (
                  <td key={i}>
                    <bdi dir="ltr">{v}</bdi>
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!rows.length && (
        <p className="sv-empty">
          {t("لا توجد نتائج", "No results", "کوئی نتیجہ نہیں")}
        </p>
      )}
      <WeekNote language={language} />
    </>
  );
}

export function WorkerSummary({
  worker,
  actions,
  onClose,
  attendance,
  overtime,
  profile,
  children,
  onOvertime,
}: {
  worker: ShiftsWorkerView;
  actions: RosterActions;
  onClose: () => void;
  attendance: boolean;
  overtime: boolean;
  profile: boolean;
  children: React.ReactNode;
  onOvertime: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const node = ref.current!;
    node.showModal();
    return () => node.close();
  }, []);
  const { language } = actions,
    t = copyFor(language);
  const { state, mode, values } = reportFor(worker, language, overtime);
  return (
    <dialog
      className="sv-person"
      ref={ref}
      aria-labelledby="sv-person-title"
      onCancel={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section>
        <div className="sv-person-head">
          <WorkerPhoto
            className="sv-avatar"
            jpeg={actions.photos[worker.id]}
            name={shiftWorkerName(worker, language)}
          />
          <div className="min-w-0 flex-1">
            <h2 id="sv-person-title">{shiftWorkerName(worker, language)}</h2>
            <small>
              {worker.employeeId} · {worker.jobTitleName} ·{" "}
              {worker.departmentName}
            </small>
          </div>
          <button
            className="sv-btn"
            onClick={onClose}
            aria-label={t("إغلاق", "Close", "بند کریں")}
          >
            <X size={18} />
          </button>
        </div>
        <div className="sv-person-body">
          {attendance && (
            <>
              <h3>
                {t("رصيد الأسبوع", "Week balance", "ہفتہ وار ریکارڈ")} · {mode}{" "}
                · {state}
              </h3>
              <dl>
                {reportColumns(language, overtime).map(
                  ([label, key], index) => (
                    <div key={key}>
                      <dt>{label}</dt>
                      <dd dir="ltr">{values[index]}</dd>
                    </div>
                  ),
                )}
              </dl>
              <WeekNote language={language} />
            </>
          )}
          {children}
          {worker.days.map((day) => {
            const duration = day.periods
              .filter((p) => !p.attendance.isTakeoverBackup)
              .reduce((n, p) => n + plannedSpan(p), 0);
            return (
              <button
                key={day.date}
                className="sv-person-day"
                onClick={() => actions.select(worker, day)}
              >
                <b>{shiftDateLabel(day.date, language, { weekday: "long" })}</b>
                <span>
                  {day.kind !== "work" && shiftDayLabel(day, language)}{" "}
                  {day.periods.map((p) => (
                    <bdi dir="ltr" key={p.id}>
                      {p.startTime.slice(0, 5)} – {p.endTime.slice(0, 5)}
                    </bdi>
                  ))}
                </span>
                <bdi>{duration ? balanceTime(duration) : "—"}</bdi>
              </button>
            );
          })}
        </div>
        <div className="sv-tools">
          {profile && (
            <Link className="sv-btn" href={"/workers/" + worker.id}>
              {t("بطاقة العامل", "Worker profile", "کارکن کی تفصیل")}
            </Link>
          )}
          {overtime && (
            <button className="sv-btn" onClick={onOvertime}>
              {t("مراجعة الإضافي", "Review overtime", "اوور ٹائم دیکھیں")}
            </button>
          )}
        </div>
      </section>
    </dialog>
  );
}
