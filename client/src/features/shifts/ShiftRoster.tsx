import {
  CalendarOff,
  Moon,
  Sun,
  Timer,
  TreePalm,
  Plus,
  CircleAlert,
} from "lucide-react";
import type { Language } from "@/lib/i18n";
import { WorkerPhoto } from "@/components/workers/WorkerPhoto";
import type { ShiftAccess } from "./shift-access";
import {
  canCopyFrom,
  inDropRange,
  quickTimeAllowed,
  type QuickRequest,
} from "./quick-shift-model";
import type { useShiftDrag } from "./useShiftDrag";
import type { ShiftDayView, ShiftsWorkerView } from "@shared/shifts";
import { ShiftBreaks } from "./ShiftBreaks";
import {
  balanceTime,
  facts,
  latestPunchPair,
  plannedSpan,
  remainingShift,
  rosterTotals,
  weekProgress,
  type Sources,
} from "./roster-model";
import {
  shiftText,
  shiftClockRange,
  plannedDifference,
  shiftTimeLabel,
  shiftAttendanceLabel,
  shiftWorkerName,
  shiftWorkerTitle,
  shiftDayLabel,
  shiftTone,
  shiftDateLabel,
  periodPlace,
} from "./shifts-format";

export type WorkerActions = {
  language: Language;
  photos: Readonly<Record<number, string | undefined>>;
  openWorker: (worker: ShiftsWorkerView) => void;
};
export type RosterActions = WorkerActions & {
  closures?: ReturnType<typeof import("./EarlyClosure").useClosures>;
  editWorkerId: number | null;
  bulk?: {checked:(id:number)=>boolean; toggle:(id:number)=>void};
  quick?: ReturnType<typeof useShiftDrag> & {
    access: ShiftAccess;
    open: (request: QuickRequest) => void;
  };
  toggleWorker?: (id: number) => void;
  now: number;
  today: string;
  sources: Sources;
  supervisorId?: number;
  detailed: boolean;
  attendance: boolean;
  hasDay: (workerId: number, date: string) => boolean;
  select: (
    worker: ShiftsWorkerView,
    day: ShiftDayView,
    periodId?: number,
  ) => void;
};
export const copyFor =
  (language: Language) => (ar: string, en: string, ur: string) =>
    shiftText(language, ar, en, ur);

export function Progress({
  worker,
  language,
}: Pick<WorkerActions, "language"> & { worker: ShiftsWorkerView }) {
  const t = copyFor(language),
    wk = worker.weekly,
    op = wk?.operational,
    x = weekProgress(wk);
  if (wk?.mode === "weekly" && op) {
    if (!op.scheduledDays && !op.creditedMinutes)
      return (
        <small>
          {worker.days.some(day => day.periods.some(period => period.status === "planned"))
            ? <>{t("بانتظار اعتماد الجدول", "Awaiting schedule approval", "شیڈول کی منظوری کا انتظار")} · {t("الهدف", "Target", "ہدف")} <bdi dir="ltr">{balanceTime(wk.targetMinutes)}</bdi></>
            : t("لا يوجد دوام معتمد", "No approved shifts", "منظور شدہ شفٹ نہیں")}
        </small>
      );
    if (!x)
      return (
        <small>
          {t("هدف الأسبوع", "Week target", "ہفتے کا ہدف")}{" "}
          <bdi dir="ltr">{balanceTime(wk.targetMinutes)}</bdi> ·{" "}
          {t("بانتظار بيانات الحضور", "Awaiting attendance", "حاضری کا انتظار")}
        </small>
      );
    return (
      <span className={"sv-balance sv-operational " + x.tone}>
        <span>
          <span>{op.provisional
            ? t("رصيد مبدئي", "Provisional", "عارضی بیلنس")
            : t("حسب الجدول", "Schedule", "شیڈول")}</span>
          <bdi dir="ltr">
            <b>{balanceTime(op.creditedMinutes)}</b> /{" "}
            {balanceTime(wk.targetMinutes)}
          </bdi>
        </span>
        <span className="sv-track">
          <span style={{ width: x.percent + "%" }} />
        </span>
        <span className="sv-op-values">
          {op.scheduledDays > 0 && (
            <span>
              {t("حضر", "Days", "حاضری")}{" "}
              <bdi dir="ltr">
                {op.attendedDays} / {op.scheduledDays}
              </bdi>
            </span>
          )}
          <strong>
            {t("باقي الهدف", "To target", "ہدف تک باقی")}{" "}
            <bdi dir="ltr">{balanceTime(op.remainingMinutes)}</bdi>
          </strong>
        </span>
        {op.remainingScheduledMinutes !== op.remainingMinutes && (
          <span className="sv-op-more">
            {t("باقي الجدول", "Shifts left", "شیڈول میں باقی")}{" "}
            <bdi dir="ltr">{balanceTime(op.remainingScheduledMinutes)}</bdi>
          </span>
        )}
        {op.provisional && (
          <span className="sv-op-review">
            {t("بانتظار اعتماد الجدول", "Awaiting schedule approval", "شیڈول کی منظوری کا انتظار")}
          </span>
        )}
        {op.partial && (
          <span className="sv-op-review">
            {t(
              "تقديري · جارٍ التحقق",
              "Estimate · checking",
              "تخمینہ · جانچ جاری",
            )}
          </span>
        )}
        {op.reviewDays > 0 && (
          <span className="sv-op-review">
            {t("أيام للمراجعة", "Days to review", "جائزے کے دن")} ·{" "}
            {op.reviewDays}
          </span>
        )}
      </span>
    );
  }
  if (wk?.mode === "weekly" && !x)
    return (
      <small>
        <bdi dir="ltr">— / {balanceTime(wk.targetMinutes)}</bdi> ·{" "}
        {t("الرصيد غير متاح", "Balance unavailable", "بیلنس دستیاب نہیں")}
      </small>
    );
  if (!wk || !x) {
    return (
      <small>
        {wk?.mode === "daily"
          ? t("احتساب يومي", "Daily calculation", "یومیہ حساب")
          : t("المخطط", "Planned", "منصوبہ")}{" "}
        ·{" "}
        <bdi>
          {balanceTime(wk?.plannedMinutes ?? rosterTotals([worker]).planned)}
        </bdi>
      </small>
    );
  }
  return (
    <span className={"sv-balance " + x.tone}>
      <span>
        <bdi dir="ltr">
          <b>{balanceTime(wk.creditedMinutes)}</b> /{" "}
          {balanceTime(wk.targetMinutes)}
        </bdi>
        <strong>
          {wk.status === "partial"
            ? t("غير مكتمل", "Partial", "نامکمل")
            : wk.extraMinutes
              ? t("زائد", "Over", "اضافی")
              : wk.remainingMinutes
                ? t("باقي الأسبوع", "Left", "باقی")
                : t("مكتمل", "Met", "مکمل")}{" "}
          {wk.status !== "partial" &&
            !!(wk.extraMinutes || wk.remainingMinutes) && (
              <bdi>{balanceTime(wk.extraMinutes || wk.remainingMinutes)}</bdi>
            )}
        </strong>
      </span>
      <span className="sv-track">
        <span style={{ width: x.percent + "%" }} />
      </span>
    </span>
  );
}

export function WorkerButton({
  worker,
  actions,
}: {
  worker: ShiftsWorkerView;
  actions: RosterActions;
}) {
  const { toggleWorker, editWorkerId, language } = actions;
  const t = copyFor(language);
  const name = shiftWorkerName(worker, actions.language);
  const identity = (
    <span className="sv-id">
      <WorkerPhoto
        className="sv-avatar"
        name={name}
        jpeg={actions.photos[worker.id]}
      />
      <span>
        <strong>{name}</strong>
        <small>
          {worker.employeeId} · {shiftWorkerTitle(worker, language)}
        </small>
      </span>
    </span>
  );
  const totals = actions.detailed ? rosterTotals([worker]) : undefined;
  const progress = (
    <>
      <Progress worker={worker} language={language} />
      {worker.requiredDailyMinutes == null && (
        <small className="sv-missing">
          {t(
            "بطاقة الدوام غير مكتملة",
            "Incomplete duty settings",
            "ڈیوٹی کی ترتیبات نامکمل",
          )}
        </small>
      )}
      {totals && (
        <small className="sv-week-hours">
          {t("المخطط للأسبوع", "Week plan", "ہفتے کا منصوبہ")}{" "}
          <bdi>{balanceTime(totals.planned)}</bdi>
          {actions.attendance && (
            <>
              {" "}
              · {t("المسجل", "Recorded", "درج شدہ")}{" "}
              <bdi>{balanceTime(totals.recorded)}</bdi>
            </>
          )}
        </small>
      )}
    </>
  );
  const openSummary = () => actions.openWorker(worker);
  if (actions.bulk) return (
    <div className="sv-worker-panel">
      <label className="sv-worker sv-bulk-worker">
        <input type="checkbox" checked={actions.bulk.checked(worker.id)}
          aria-label={name+" · "+worker.employeeId} onChange={()=>actions.bulk?.toggle(worker.id)}/>
        {identity}
      </label>
      <button type="button" className="sv-worker-summary" onClick={openSummary}>{progress}</button>
    </div>
  );
  if (!toggleWorker) {
    return (
      <button type="button" className="sv-worker" onClick={openSummary}>
        {identity}
        {progress}
      </button>
    );
  }
  const select = t(
    "تحديد العامل للتعديل",
    "Select worker for editing",
    "ترمیم کے لیے ملازم منتخب کریں",
  );
  const summary = t("ملخص العامل", "Worker summary", "ملازم کا خلاصہ");
  return (
    <div className="sv-worker-panel">
      <button
        type="button"
        className="sv-worker"
        aria-pressed={editWorkerId === worker.id}
        aria-label={`${select} · ${name} · ${worker.employeeId}`}
        title={select}
        onClick={() => toggleWorker(worker.id)}
      >
        {identity}
      </button>
      <button
        type="button"
        className="sv-worker-summary"
        title={summary}
        onClick={openSummary}
      >
        <span className="sr-only">
          {summary} · {name} · {worker.employeeId}
        </span>
        {progress}
      </button>
    </div>
  );
}

export function ShiftCell({
  worker,
  day,
  actions,
}: {
  worker: ShiftsWorkerView;
  day: ShiftDayView;
  actions: RosterActions;
}) {
  const { language, sources, now, today, supervisorId, detailed, attendance } =
      actions,
    t = copyFor(language);
  const dayFacts = facts(day, sources, now),
    active = dayFacts.break;
  const assigned = day.periods.filter((p) => !p.attendance.isTakeoverBackup);
  const remaining =
    day.date === today && sources.attendance !== "restricted"
      ? day.periods.map((p) => remainingShift(p, day.date, now)).find(Boolean)
      : null;
  const displayState = day.kind !== "work" && day.kind !== "unplanned";
  const split = day.periods.length > 1,
    color = split
      ? "split"
      : !day.periods.length
        ? ""
        : shiftTone(day.periods[0].startTime);
  const total = assigned.reduce((sum, p) => sum + plannedSpan(p), 0);
  const difference = assigned.length ? plannedDifference(day.plannedDifferenceMinutes, language) : null;
  const badge = difference && (
    <bdi dir="ltr" className={"sv-difference " + difference.tone} title={difference.title}>
      {difference.text}
    </bdi>
  );
  const hasTask = actions.hasDay(worker.id, day.date);
  const open = (id?: number) => actions.select(worker, day, id);
  const quick = worker.id === actions.editWorkerId ? actions.quick : undefined;
  const drag = quick?.drag;
  const dragRest = quick && quick.access.update && quick.access.copyCreate &&
    day.kind === "weekly_rest" && !day.periods.length && (day.date <= today || !day.movementCount);
  const swapping = drag?.mode === "copy" && inDropRange(drag, day.date) &&
    (drag.periodId === 0 || day.kind === "weekly_rest");
  const preview =
    drag &&
    inDropRange(drag, day.date) &&
    worker.days
      .find((d) => d.date === drag.sourceDate)
      ?.periods.find((p) => p.id === drag.periodId);
  if(day.inactive)return <div className="sv-cell text-muted-foreground">{language==="ar"?"غير نشط":language==="en"?"Inactive":"غیر فعال"}</div>;
  const protectedDay =
    (drag?.mode === "fill" && day.kind === "weekly_rest") ||
    (swapping && (drag.periodId === 0 ? day.kind !== "work" || !day.periods.length : !!day.periods.length)) ||
    day.kind === "leave" ||
    day.kind === "holiday" ||
    (!swapping && day.date < today && !quick?.access.temporaryPunchEdit) ||
    (!!preview &&
      !!quick &&
      day.periods.some(
        (p) =>
          shiftTone(p.startTime) === shiftTone(preview.startTime) &&
          (p.supervisorId !== preview.supervisorId ||
            !quickTimeAllowed(quick.access, day, p, today)),
      ));
  return (
    <div
      data-drop={preview || swapping ? (protectedDay ? "blocked" : "preview") : undefined}
      className={[
        "sv-cell",
        color,
        active ? (dayFacts.pause?.excessMinutes ? "away-over" : "away") : "",
      ].join(" ")}
    >
      {(preview || swapping) && (
        <div className="sv-drop-preview">
          {protectedDay ? (
            t("محمي", "Protected", "محفوظ")
          ) : swapping || !preview ? (
            t("تبديل الراحة", "Swap rest day", "آرام کا دن بدلیں")
          ) : (
            <>
              {t("نسخ", "Copy", "نقل")}
              <bdi dir="ltr">
                {shiftClockRange(preview.startTime, preview.endTime)}
              </bdi>
            </>
          )}
        </div>
      )}
      {hasTask && (
        <span
          className="sv-dot"
          role="img"
          aria-label={t("بحاجة لإجراء", "Action needed", "کارروائی درکار")}
        />
      )}
      {displayState && (
        <button
          type="button"
          {...(dragRest && quick ? quick.bind(day.date, 0, "copy") : {})}
          data-rest-drag={dragRest || undefined}
          className={
            "sv-off " + (day.kind === "weekly_rest" ? "rest" : "leave")
          }
          onClick={() => open()}
        >
          {day.kind === "weekly_rest" ? (
            <CalendarOff size={16} />
          ) : (
            <TreePalm size={16} />
          )}{" "}
          {shiftDayLabel(day, language)}
          {day.annualLeaveDay != null && <bdi>V{day.annualLeaveDay}</bdi>}
        </button>
      )}
      {!displayState && !day.periods.length && (
        <button type="button" className="sv-off empty" onClick={() => open()}>
          {attendance && day.movementCount ? (
            <>
              <CircleAlert size={15} />
              {t("بصمات بانتظار الجدول", "Punches awaiting schedule", "حاضری درج، شیڈول کا انتظار")}
            </>
          ) : day.kind === "work" ? (
            t("تكليف آخر", "Elsewhere", "دوسری جگہ")
          ) : (
            <>
              <Plus size={16} />
              {t("غير مجدول", "Unscheduled", "غیر مقرر")}
            </>
          )}
        </button>
      )}
      {day.periods.map((period) => {
        const tone = shiftTone(period.startTime),
          Icon = tone === "morning" ? Sun : Moon;
        const place = periodPlace(period);
        const range = shiftClockRange(period.startTime, period.endTime);
        const observed = period.attendance;
        const estimate = !displayState && !observed.isTakeoverBackup && !observed.excluded &&
          !observed.checkOutUtc && !day.recordedDayStates?.length &&
          (day.date > today || (day.date === today && ["scheduled","active"].includes(observed.status)))
          ? actions.closures?.planned(day.date,period) : 0;
        const closed = observed.closureMinutes ?? estimate ?? 0;
        const destination = [period.costCenter, place]
          .filter(Boolean)
          .join(" · ");
        const label = [
          shiftWorkerName(worker, language),
          day.date,
          range,
          !split && difference?.title,
          destination,
          period.supervisorName,
        ]
          .filter(Boolean)
          .join(" · ");
        const clock = (
          <>
            <Icon size={14} />
            <bdi dir="ltr">{range}</bdi>
            {!split && badge}
          </>
        );
        const details = (
          <>
            {attendance && period.status === "planned" && !!day.movementCount && (
              <small>{t("احتساب مبدئي", "Provisional", "عارضی حساب")}</small>
            )}
            {period.attendance.isTakeoverBackup ? (
              <small>{t("احتياط", "Backup", "متبادل")}</small>
            ) : (
              !split && (
                <small>
                  {t("المطلوب", "Planned", "مطلوب")}{" "}
                  <bdi>{balanceTime(plannedSpan(period))}</bdi>
                </small>
              )
            )}
            {closed > 0 && <small className="sv-closure-minutes">
              {t("إغلاق مبكر","Early closure","جلد بندش")} · {Number(closed.toFixed(2))} {t("د","min","منٹ")}
              {!observed.closureMinutes && t(" متوقع"," est."," متوقع")}
            </small>}
            {detailed && destination && (
              <small className="sv-destination">{destination}</small>
            )}
            {(detailed || period.supervisorId !== supervisorId) && (
              <small>
                {period.supervisorName ||
                  t("مشرف آخر", "Other supervisor", "دوسرا سپروائزر")}
              </small>
            )}
            {detailed && attendance && (
              <small className="sv-observed">
                {shiftAttendanceLabel(observed.status, language)}
                {(observed.checkInUtc || observed.checkOutUtc) && (
                  <bdi dir="ltr">
                    {shiftTimeLabel(observed.checkInUtc, language)} –{" "}
                    {shiftTimeLabel(observed.checkOutUtc, language)}
                  </bdi>
                )}
                {!!observed.earlyMinutes && observed.earlyMinutes > 0 && (
                  <em>
                    {t("خروج مبكر", "Left early", "جلد روانگی")} ·{" "}
                    <bdi>{balanceTime(observed.earlyMinutes)}</bdi>
                  </em>
                )}
              </small>
            )}
          </>
        );
        if (!quick || !canCopyFrom(quick.access, period))
          return (
            <button
              type="button"
              className={"sv-slot " + tone}
              key={period.id}
              title={label}
              aria-label={label}
              onClick={() => open(period.id)}
            >
              <span>{clock}</span>
              {details}
            </button>
          );
        const canTime = quickTimeAllowed(quick.access, day, period, today);
        const request = {
          workerId: worker.id,
          sourceDate: day.date,
          targetDate: day.date,
          periodId: period.id,
        };
        const bind = quick.bind(day.date, period.id, "copy");
        const editTitle = t("تعديل الوقت", "Edit time", "وقت میں تبدیلی");
        const fillTitle = t(
          "اسحب لتعبئة عدة أيام أو اضغط لاختيارها",
          "Drag to fill or tap to choose days",
          "دن بھرنے کے لیے گھسیٹیں یا دن منتخب کریں",
        );
        return (
          <div
            className={"sv-slot sv-slot-edit " + tone}
            key={period.id}
            data-dragging={drag?.periodId === period.id}
          >
            <button
              type="button"
              className="sv-quick-clock"
              {...bind}
              aria-label={canTime ? editTitle + " · " + label : label}
              title={canTime ? editTitle : label}
              onClick={() =>
                canTime
                  ? quick.open({ ...request, mode: "edit" })
                  : open(period.id)
              }
            >
              {clock}
            </button>
            <button
              type="button"
              className="sv-quick-detail"
              {...bind}
              title={label}
              aria-label={label}
              onClick={() => open(period.id)}
            >
              {details}
              {split && !detailed && period.supervisorId === supervisorId && (
                <small>{t("التفاصيل", "Details", "تفصیل")}</small>
              )}
            </button>
            <button
              type="button"
              className="sv-fill-handle"
              {...quick.bind(day.date, period.id, "fill")}
              title={fillTitle}
              aria-label={fillTitle + " · " + label}
              onClick={() => quick.open({ ...request, mode: "copy" })}
            />
          </div>
        );
      })}
      {split && (
        <button className="sv-sum" onClick={() => open()}>
          {t("المجموع", "Total", "کل")} <bdi>{balanceTime(total)}</bdi>{" "}
          {badge}
          {difference && <span className="sr-only">{difference.title}</span>}
        </button>
      )}
      {remaining && (
        <button type="button" className="sv-countdown" onClick={() => open()}>
          <span className="sv-track">
            <span style={{ width: remaining.percent + "%" }} />
          </span>
          <span>
            <Timer size={12} />
            {t("للانصراف", "Time left", "باقی")}{" "}
            <bdi>{balanceTime(remaining.minutes)}</bdi>
          </span>
        </button>
      )}
      {detailed &&
        (day.permissions.length > 0 ||
          (attendance &&
            (day.unmatchedPunches > 0 || !!day.recordedDayStates?.length))) && (
          <button className="sv-day-flags" type="button" onClick={() => open()}>
            {attendance &&
              day.recordedDayStates?.map((r) => (
                <span key={r.id}>
                  {r.status === "absent"
                    ? t("غياب مسجل", "Recorded absence", "درج شدہ غیر حاضری")
                    : t("إعفاء مسجل", "Recorded exemption", "درج شدہ معافی")}
                </span>
              ))}
            {attendance && day.unmatchedPunches > 0 && (
              <span>
                {t(
                  "حركات تحتاج مطابقة",
                  "Unmatched punches",
                  "غیر مطابق اندراجات",
                )}{" "}
                · {day.unmatchedPunches}
              </span>
            )}
            {day.permissions.map((p) => (
              <span key={p.id}>
                {t("استئذان معتمد", "Approved time off", "منظور شدہ اجازت")}{" "}
                <bdi dir="ltr">{shiftClockRange(p.startTime, p.endTime)}</bdi>
              </span>
            ))}
          </button>
        )}
      {((dayFacts.absent && !detailed) ||
        dayFacts.review ||
        dayFacts.late ||
        (dayFacts.closed && day.date === today) ||
        (!detailed && day.permissions.length > 0)) && (
        <button type="button" className="sv-tags" onClick={() => open()}>
          {!detailed && dayFacts.absent && (
            <span className="bad">{t("غياب مسجل", "Absent", "غیر حاضر")}</span>
          )}
          {dayFacts.review && (
            <span className="warn">{reviewLabel(dayFacts.present, t)}</span>
          )}
          {dayFacts.late && (
            <span className="warn">{day.provisionalLate
              ? t("تأخير مبدئي", "Provisional late", "ابتدائی تاخیر")
              : t("متأخر", "Late", "تاخیر")}</span>
          )}
          {dayFacts.closed && day.date === today && !dayFacts.review && (
            <span>{t("انصرف", "Out", "روانگی")}</span>
          )}
          {!detailed && !!day.permissions.length && (
            <span className="warn">{t("استئذان", "Permission", "اجازت")}</span>
          )}
        </button>
      )}
      {dayFacts.pause && (
        <ShiftBreaks
          worker={worker}
          day={day}
          sources={sources}
          now={now}
          language={language}
          compact={day.date !== today}
        />
      )}
    </div>
  );
}

function reviewLabel(present: boolean, t: ReturnType<typeof copyFor>) {
  return present
    ? t("حضر · مراجعة", "Review punch", "حاضری · جائزہ")
    : t("للمراجعة", "Review", "جائزہ");
}

export function ShiftRoster({
  workers,
  actions,
  dates,
  selected,
  daily,
  pickDay,
}: {
  workers: ShiftsWorkerView[];
  actions: RosterActions;
  dates: string[];
  selected: string;
  daily: boolean;
  pickDay: (value: string) => void;
}) {
  const { language, sources, now } = actions,
    t = copyFor(language);
  const editHint = actions.toggleWorker && (
    <small className="sv-edit-hint">
      {actions.quick
        ? daily
          ? t(
              "اضغط الوقت لتعديله أو النقطة للنسخ",
              "Tap time to edit or dot to copy",
              "وقت دبائیں یا نقطے سے نقل کریں",
            )
          : t(
              "اضغط الوقت لتعديله. اسحب الفترة للنسخ، أو الراحة للتبديل، أو النقطة لتعبئة الأيام. على الجوال اضغط مطولًا.",
              "Tap time to edit. Drag a shift to copy, rest to swap, or the dot to fill. Hold on mobile.",
              "وقت بدلنے کے لیے دبائیں۔ نقل کے لیے شفٹ، تبادلے کے لیے چھٹی یا کئی دن کے لیے نقطہ گھسیٹیں۔ موبائل پر دیر تک دبائیں۔",
            )
        : t(
            "اضغط الاسم للتعديل والرصيد للملخص",
            "Select a name to edit or the balance for a summary",
            "ترمیم کے لیے نام، خلاصے کے لیے بیلنس دبائیں",
          )}
    </small>
  );
  const dayButton = (date: string) => (
    <button
      key={date}
      type="button"
      className="sv-date"
      onClick={() => pickDay(date)}
      aria-pressed={date === selected}
      aria-current={date === actions.today ? "date" : undefined}
    >
      {shiftDateLabel(date, language, {
        weekday: daily ? "short" : "long",
        day: undefined,
        month: undefined,
      })}
      <b>{Number(date.slice(-2))}</b>
    </button>
  );
  return (
    <>
      {actions.closures?.notice}
      {actions.closures?.editor}
      {daily && <div className="sv-dates">{dates.map(d=><div key={d}>{dayButton(d)}{actions.closures?.dayButton(d)}</div>)}</div>}
      {!workers.length ? (
        <p className="sv-empty">
          {t(
            "لا يوجد عمال يطابقون التصفية.",
            "No matching workers.",
            "کوئی کارکن نہیں ملا۔",
          )}
        </p>
      ) : daily ? (
        <div className="sv-daylist">
          {editHint}
          {workers.map((worker) => {
            const day = worker.days.find((d) => d.date === selected);
            if (!day) return null;
            const current = facts(day, sources, now);
            const { first, last } = latestPunchPair(day, now);
            const state = current.break
              ? t("في استراحة", "On break", "وقفے پر")
              : current.review
                ? reviewLabel(current.present, t)
                : current.absent
                  ? t("غائب", "Absent", "غیر حاضر")
                  : current.closed
                    ? t("انصرف", "Checked out", "روانگی")
                    : current.late
                      ? t("متأخر", "Late", "تاخیر")
                      : current.present
                        ? t("حاضر", "Present", "حاضر")
                        : null;
            return (
              <div
                key={worker.id}
                className="sv-row"
                data-edit-selected={actions.editWorkerId === worker.id}
              >
                <WorkerButton worker={worker} actions={actions} />
                <ShiftCell day={day} actions={actions} worker={worker} />
                {actions.attendance && (
                  <>
                    <div className="sv-punch">
                      <small>{t("الدخول", "In", "آمد")}</small>
                      <bdi>{shiftTimeLabel(first, language)}</bdi>
                    </div>
                    <div className="sv-punch">
                      <small>{t("الخروج", "Out", "روانگی")}</small>
                      <bdi>{shiftTimeLabel(last, language)}</bdi>
                    </div>
                    {state && (
                      <button
                        className={
                          "sv-state " +
                          (current.absent
                            ? "bad"
                            : current.break || current.review || current.late
                              ? "warn"
                              : "")
                        }
                        onClick={() => actions.select(worker, day)}
                      >
                        {state}
                      </button>
                    )}
                  </>
                )}
              </div>
            );
          })}
        </div>
      ) : (
        <div className="sv-scroll">
          <table
            className="sv-grid"
            aria-label={t("شفتات الأسبوع", "Weekly shifts", "ہفتہ وار شفٹیں")}
          >
            <thead>
              <tr>
                <th>
                  {t(
                    "العامل · تقدم الجدول",
                    "Worker · Schedule",
                    "ملازم · شیڈول",
                  )}
                  {editHint}
                </th>
                {dates.map((d) => (
                  <th key={d} data-selected={d === selected}>
                    {dayButton(d)}
                    {actions.closures?.dayButton(d)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {workers.map((worker) => (
                <tr
                  key={worker.id}
                  data-edit-selected={actions.editWorkerId === worker.id}
                >
                  <td>
                    <WorkerButton worker={worker} actions={actions} />
                  </td>
                  {dates.map((date) => {
                    const day = worker.days.find((d) => d.date === date);
                    return (
                      <td
                        key={date}
                        data-selected={date === selected}
                        data-shift-worker={worker.id}
                        data-shift-date={date}
                      >
                        {day && (
                          <ShiftCell
                            worker={worker}
                            day={day}
                            actions={actions}
                          />
                        )}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
