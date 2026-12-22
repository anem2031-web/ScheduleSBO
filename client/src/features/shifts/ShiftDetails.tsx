import { useCallback, useEffect, useRef } from "react";
import { Link } from "wouter";
import { ArrowUpRight, X } from "lucide-react";
import type { Language } from "@/lib/i18n";
import { periodClockRange } from "@/components/schedules/period-destination";
import { WorkerPhoto } from "@/components/workers/WorkerPhoto";
import type {
  ShiftDayView,
  ShiftOvertimeView,
  ShiftsWorkerView,
} from "@shared/shifts";
import { sundayOf } from "@shared/weekly-schedule";
import { ShiftReviewAction } from "./ShiftCorrectionAction";
import { plannedSpan } from "./roster-model";
import {
  shiftAttendanceLabel,
  shiftDateLabel,
  shiftDayLabel,
  shiftDuration,
  shiftIssueLabel,
  shiftMovementLabel,
  shiftMovementTime,
  shiftText,
  shiftTimeLabel,
  shiftWorkerName,
  shiftWorkerTitle,
} from "./shifts-format";

export type ShiftSelection = {
  workerId: number;
  date: string;
  periodId?: number;
};
type Access = {
  correctionSupervisorId?: number;
  temporaryPunchEdit?: boolean;
  attendance: boolean;
  overtime: boolean;
  workers: boolean;
  leaves: boolean;
  scheduleEdit: boolean;
  policyReviews?: boolean;
};

export function overtimeStatusLabel(
  status: ShiftOvertimeView["status"],
  language: Language,
) {
  const labels: Record<ShiftOvertimeView["status"], [string, string, string]> =
    {
      pending_supervisor: [
        "بانتظار المشرف",
        "Awaiting supervisor",
        "سپروائزر کا انتظار",
      ],
      pending_hr: [
        "بانتظار الشؤون الإدارية",
        "Awaiting administration",
        "انتظامیہ کا انتظار",
      ],
      approved: ["معتمد", "Approved", "منظور شدہ"],
      rejected: ["مرفوض", "Rejected", "مسترد"],
      reopened: [
        "أعيد فتحه للمراجعة",
        "Reopened for review",
        "جائزے کے لیے دوبارہ کھولا گیا",
      ],
      pending: ["بانتظار المراجعة", "Awaiting review", "جائزے کا انتظار"],
    };
  return shiftText(language, ...labels[status]);
}

export function ShiftDetails({
  dayTools,
  supervisorActions,
  worker,
  photo,
  day,
  selectedPeriodId,
  readOnly,
  onEditDay,
  language,
  access,
  overtimeUnavailable,
  onClose,
}: {
  dayTools?: React.ReactNode;
  supervisorActions?: React.ReactNode;
  worker: ShiftsWorkerView;
  photo?: string;
  day: ShiftDayView;
  selectedPeriodId?: number;
  readOnly?: boolean;
  onEditDay?: () => void;
  language: Language;
  access: Access;
  overtimeUnavailable: boolean;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const corrections = useRef(new Map<number, "dirty" | "saving">());
  const onCorrectionChange = useCallback(
    (id: number, state: "dirty" | "saving" | null) => {
      if (state) corrections.current.set(id, state);
      else corrections.current.delete(id);
    },
    [],
  );
  const text = (ar: string, en: string, ur: string) =>
    shiftText(language, ar, en, ur);
  const canLeave = () => {
    if (Array.from(corrections.current.values()).includes("saving"))
      return false;
    return (
      !corrections.current.size ||
      window.confirm(
        text(
          "لديك طلب تعديل لم ترسله. هل تريد تجاهل التغييرات والمغادرة؟",
          "Your change request has not been sent. Discard it and leave?",
          "آپ کی درخواست نہیں بھیجی گئی۔ تبدیلیاں ضائع کر کے نکلیں؟",
        ),
      )
    );
  };
  const close = () => {
    if (canLeave()) onClose();
  };
  useEffect(() => {
    const node = dialog.current;
    if (node && !node.open) node.showModal();
    const protect = (event: BeforeUnloadEvent) => {
      if (!corrections.current.size) return;
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener("beforeunload", protect);
    return () => {
      window.removeEventListener("beforeunload", protect);
      if (node?.open) node.close();
    };
  }, []);
  const workerName = shiftWorkerName(worker, language);
  const movements = Array.from(day.movements ?? []).sort(
    (left, right) =>
      Date.parse(left.eventTimeUtc) - Date.parse(right.eventTimeUtc) ||
      left.id.localeCompare(right.id),
  );
  const context = `workerId=${worker.id}`;
  const schedulesUrl = `/schedules?weekStart=${sundayOf(day.date)}&${context}`;
  const attendanceUrl = `/attendance?${context}&date=${day.date}`;
  return (
    <dialog
      ref={dialog}
      className="sp-dialog"
      aria-labelledby="shift-detail-title"
      onCancel={(event) => {
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        close();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          const box = event.currentTarget.getBoundingClientRect();
          if (
            event.clientX < box.left ||
            event.clientX > box.right ||
            event.clientY < box.top ||
            event.clientY > box.bottom
          )
            close();
        }
      }}
    >
      <header className="sp-detail-head">
        <WorkerPhoto
          className="sp-avatar self-center"
          name={workerName}
          jpeg={photo}
        />
        <div className="min-w-0 flex-1">
          <h2 id="shift-detail-title">{workerName}</h2>
          <p>
            {worker.employeeId} · {shiftWorkerTitle(worker, language)} ·{" "}
            {shiftDateLabel(day.date, language, {
              weekday: "long",
              year: "numeric",
            })}
          </p>
        </div>
        <button
          type="button"
          className="sp-button sp-icon-button"
          onClick={close}
          aria-label={text(
            "إغلاق التفاصيل",
            "Close details",
            "تفصیلات بند کریں",
          )}
        >
          <X size={18} />
        </button>
      </header>
      <div className="sp-detail-body">
        {readOnly && (
          <p data-shift-readonly="" role="status" className="sp-day-summary">
            {text(
              "للاطلاع فقط. للتعديل، أغلق التفاصيل واضغط على اسم العامل أو صورته في الجدول.",
              "View only. To edit, close details and select the worker’s name or photo in the roster.",
              "صرف دیکھنے کے لیے۔ ترمیم کے لیے تفصیل بند کریں اور فہرست میں نام یا تصویر منتخب کریں۔",
            )}
          </p>
        )}
        {dayTools}
        {access.attendance && !!day.recordedDayStates?.length && (
          <section className="sp-day-records">
            <h3>
              {text(
                "حالة مسجلة لليوم",
                "Recorded day status",
                "دن کی درج شدہ حیثیت",
              )}
            </h3>
            {day.recordedDayStates.map((record) => (
              <div
                key={record.id}
                className={`sp-official-day-state ${record.status}`}
              >
                <strong>
                  {record.status === "absent"
                    ? text(
                        "غياب مسجل لليوم",
                        "Recorded day absence",
                        "دن کی درج شدہ غیر حاضری",
                      )
                    : text(
                        "إعفاء مسجل لليوم",
                        "Recorded day exemption",
                        "دن کی درج شدہ معافی",
                      )}
                </strong>
                <span>
                  {text(
                    "المصدر: سجل الحضور في وردية",
                    "Source: Wardia attendance record",
                    "ماخذ: وردیہ حاضری ریکارڈ",
                  )}
                </span>
              </div>
            ))}
          </section>
        )}
        {(day.kind === "weekly_rest" ||
          day.kind === "leave" ||
          day.kind === "holiday") && (
          <div
            className={`sp-state-card ${day.kind === "weekly_rest" ? "rest" : "leave"}`}
          >
            {shiftDayLabel(day, language)}
            {day.annualLeaveDay != null && (
              <small>
                <bdi>V{day.annualLeaveDay}</bdi>
              </small>
            )}
          </div>
        )}
        {worker.requiredDailyMinutes == null && (
          <p className="sp-detail-issue">
            {text(
              "بطاقة الدوام غير مكتملة؛ الساعات المطلوبة للعامل غير محددة.",
              "Duty settings are incomplete; this worker's required hours are not set.",
              "ڈیوٹی کی ترتیبات نامکمل ہیں؛ ملازم کے مطلوبہ اوقات مقرر نہیں۔",
            )}
          </p>
        )}
        {day.periods.map((period, index) => (
          <section
            key={period.id}
            className={`sp-detail-period ${selectedPeriodId === period.id ? "selected" : ""}`}
          >
            <h3>
              <span>
                {text("الفترة", "Shift", "شفٹ")} {index + 1}
              </span>
              {access.attendance && (
                <span className={`sp-status ${period.attendance.status}`}>
                  {shiftAttendanceLabel(period.attendance.status, language)}
                </span>
              )}
            </h3>
            {(period.attendance.takeoverState ||
              period.attendance.isTakeoverBackup) && (
              <p className="sp-detail-issue" role="status">
                {period.attendance.takeoverState ===
                "awaiting_morning_checkout" ? (
                  text(
                    "مسائية احتياطية — بانتظار خروج الدوام الصباحي",
                    "Backup evening shift — awaiting morning check-out",
                    "شام کی متبادل شفٹ — صبح کی روانگی کا انتظار",
                  )
                ) : period.attendance.takeoverState === "cancel_recommended" ? (
                  text(
                    "إلغاء المسائية قيد التنفيذ",
                    "Evening cancellation is being processed",
                    "شام کی شفٹ کی منسوخی زیرِ عمل ہے",
                  )
                ) : period.attendance.takeoverState ===
                  "released_with_remaining" ? (
                  <>
                    {text(
                      "المطلوب المتبقي للمسائية:",
                      "Remaining evening requirement:",
                      "شام کے لیے باقی مطلوبہ وقت:",
                    )}{" "}
                    {period.attendance.regularQuotaMinutes != null ? (
                      <>
                        {period.attendance.regularQuotaMinutes}{" "}
                        {text("دقيقة", "min", "منٹ")}
                      </>
                    ) : (
                      "—"
                    )}
                  </>
                ) : (
                  text(
                    "مسائية احتياطية",
                    "Backup evening shift",
                    "شام کی متبادل شفٹ",
                  )
                )}
              </p>
            )}
            <dl className="sp-detail-facts">
              <div>
                <dt>
                  {text("الدوام المخطط", "Scheduled hours", "منصوبہ بند اوقات")}
                  {period.status === "planned" && (
                    <small> · {text("الاحتساب مبدئي حتى الاعتماد", "Provisional until approval", "منظوری تک عارضی حساب")}</small>
                  )}
                </dt>
                <dd>
                  <bdi className="sp-clock">
                    {periodClockRange(period.startTime, period.endTime)}
                  </bdi>
                </dd>
              </div>
              <div>
                <dt>
                  {text(
                    "مدة العمل المخططة",
                    "Planned work duration",
                    "منصوبہ بند کام کی مدت",
                  )}
                </dt>
                <dd>
                  {shiftDuration(plannedSpan(period), language)} ·{" "}
                  {text("راحة", "Break", "وقفہ")} {period.breakMinutes}{" "}
                  {text("دقيقة", "min", "منٹ")}
                  {period.breakMinutes > 0 &&
                    text(" ضمن المدة", " included", " شامل")}
                </dd>
              </div>
              <div>
                <dt>
                  {text(
                    "مكان العمل والقسم",
                    "Workplace and department",
                    "کام کی جگہ اور شعبہ",
                  )}
                </dt>
                <dd>
                  {period.locationName} · {period.departmentName}
                </dd>
              </div>
              <div>
                <dt>{text("مركز التكلفة", "Cost center", "لاگت مرکز")}</dt>
                <dd>{period.costCenter || "—"}</dd>
              </div>
              <div>
                <dt>
                  {text(
                    "المشرف المسؤول",
                    "Assigned supervisor",
                    "متعلقہ سپروائزر",
                  )}
                </dt>
                <dd>{period.supervisorName || "—"}</dd>
              </div>
              {period.jobTitleName && (
                <div>
                  <dt>
                    {text("مهمة الفترة المسجّلة", "Scheduled task", "شفٹ کا مقررہ کام")}
                  </dt>
                  <dd>{period.jobTitleName}</dd>
                </div>
              )}
              {access.attendance && (
                <>
                  <div>
                    <dt>
                      {text(
                        "الحضور الفعلي",
                        "Recorded check-in",
                        "درج شدہ آمد",
                      )}
                    </dt>
                    <dd>
                      <bdi>
                        {shiftTimeLabel(period.attendance.checkInUtc, language)}
                      </bdi>
                    </dd>
                  </div>
                  <div>
                    <dt>
                      {text(
                        "الانصراف الفعلي",
                        "Recorded check-out",
                        "درج شدہ روانگی",
                      )}
                    </dt>
                    <dd>
                      <bdi>
                        {shiftTimeLabel(
                          period.attendance.checkOutUtc,
                          language,
                        )}
                      </bdi>
                    </dd>
                  </div>
                  <div>
                    <dt>
                      {text(
                        "مدة الحضور المسجلة",
                        "Recorded presence",
                        "درج شدہ حاضری کی مدت",
                      )}
                    </dt>
                    <dd>
                      {shiftDuration(period.attendance.actualMinutes, language)}
                    </dd>
                  </div>
                  <div>
                    <dt>
                      {text(
                        "مصدر الحضور",
                        "Attendance source",
                        "حاضری کا ماخذ",
                      )}
                    </dt>
                    <dd>
                      {period.attendance.source === "biometric"
                        ? text(
                            "حركات البصمة",
                            "Biometric movements",
                            "بایومیٹرک اندراجات",
                          )
                        : period.attendance.source === "attendance"
                          ? text(
                              "سجل الحضور في وردية",
                              "Wardia attendance record",
                              "وردیہ کا حاضری ریکارڈ",
                            )
                          : text(
                              "لا يوجد سجل مؤكد",
                              "No confirmed record",
                              "تصدیق شدہ ریکارڈ نہیں",
                            )}
                    </dd>
                  </div>
                  {period.attendance.lateMinutes != null && (
                    <div>
                      <dt>
                        {text(
                          "فرق الوصول عن البداية",
                          "Arrival after scheduled start",
                          "مقررہ آغاز کے بعد آمد",
                        )}
                      </dt>
                      <dd>
                        {period.attendance.lateMinutes}{" "}
                        {text("دقيقة", "min", "منٹ")}
                        {!!period.attendance.excludedMakeupMinutes && (
                          <>
                            {" · "}
                            {text(
                              "مستبعد من الإضافي",
                              "Excluded from overtime",
                              "اوور ٹائم سے خارج",
                            )}{" "}
                            {period.attendance.excludedMakeupMinutes}{" "}
                            {text("دقيقة", "min", "منٹ")}
                          </>
                        )}
                      </dd>
                    </div>
                  )}
                  {!!period.attendance.closureMinutes && (
                    <div>
                      <dt>{text("إغلاق مبكر","Early closure","جلد بندش")}</dt>
                      <dd>{Number(period.attendance.closureMinutes.toFixed(2))} {text("دقيقة","min","منٹ")}</dd>
                    </div>
                  )}
                  {period.attendance.earlyMinutes != null && (
                    <div>
                      <dt>
                        {text(
                          "فرق المغادرة قبل النهاية",
                          "Departure before scheduled end",
                          "مقررہ اختتام سے پہلے روانگی",
                        )}
                      </dt>
                      <dd>
                        {period.attendance.earlyMinutes}{" "}
                        {text("دقيقة", "min", "منٹ")}
                      </dd>
                    </div>
                  )}
                </>
              )}
            </dl>
            {access.attendance && !!period.attendance.observedBreakMinutes && (
              <div className="sp-detail-issue">
                {text("الاستراحة المسجلة", "Recorded break", "درج شدہ وقفہ")} ·{" "}
                {shiftDuration(
                  period.attendance.observedBreakMinutes,
                  language,
                )}
                {!!period.attendance.breakExcessMinutes && (
                  <>
                    {" "}
                    · {text("الزيادة", "Excess", "اضافہ")}{" "}
                    {shiftDuration(
                      period.attendance.breakExcessMinutes,
                      language,
                    )}
                  </>
                )}
                {!period.breakMinutes && (
                  <>
                    {" "}
                    · {text("خارج الفترة المعتمدة", "Unscheduled", "غیر مقررہ")}
                  </>
                )}
              </div>
            )}
            {access.attendance &&
              !!period.attendance.breakWorkCandidateMinutes && (
                <div className="sp-detail-issue">
                  {text(
                    "لم تُسجل استراحة. راجع قرار العمل خلالها في الإضافي والتبرير.",
                    "No break recorded. See the decision in overtime reviews.",
                    "وقفہ درج نہیں۔ اوور ٹائم میں فیصلہ دیکھیں۔",
                  )}
                </div>
              )}
            {access.attendance &&
              !period.attendance.breakWorkCandidateMinutes &&
              period.attendance.issues.length > 0 && (
                <div className="sp-detail-issue">
                  {Array.from(
                    new Set(
                      period.attendance.issues.map((issue) =>
                        shiftIssueLabel(issue, language),
                      ),
                    ),
                  ).join(" · ")}
                </div>
              )}
            {access.overtime && (
              <div className="sp-detail-overtime">
                <strong>
                  {text(
                    "طلبات العمل الإضافي",
                    "Overtime requests",
                    "اوور ٹائم کی درخواستیں",
                  )}
                </strong>
                {overtimeUnavailable ? (
                  <p className="sp-detail-issue">
                    {text(
                      "تعذر تحديث طلبات الإضافي؛ حالة الطلبات غير متاحة حاليًا.",
                      "Overtime requests could not be refreshed; their current status is unavailable.",
                      "اوور ٹائم کی درخواستیں تازہ نہیں ہو سکیں؛ ان کی موجودہ حیثیت دستیاب نہیں۔",
                    )}
                  </p>
                ) : period.overtime.length > 0 ? (
                  <ul>
                    {period.overtime.map((item) => (
                      <li key={item.id}>
                        <span>
                          {item.workedBreak
                            ? text(
                                "العمل خلال الاستراحة المعتمدة",
                                "Worked through a paid break",
                                "منظور شدہ وقفے میں کام",
                              )
                            : item.kind === "actual"
                              ? text(
                                  "إضافي فعلي",
                                  "Actual overtime",
                                  "حقیقی اوور ٹائم",
                                )
                              : text(
                                  "إضافي مخطط",
                                  "Planned overtime",
                                  "منصوبہ بند اوور ٹائم",
                                )}{" "}
                          · {shiftDuration(item.requestedMinutes, language)}
                        </span>
                        <span>
                          {overtimeStatusLabel(item.status, language)}
                          {item.status === "approved" &&
                          item.approvedMinutes != null
                            ? ` · ${shiftDuration(item.approvedMinutes, language)}`
                            : ""}
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p>
                    {text(
                      "لا يوجد طلب إضافي مرتبط بهذه الفترة.",
                      "No overtime request is linked to this shift.",
                      "اس شفٹ کے ساتھ اوور ٹائم کی کوئی درخواست منسلک نہیں۔",
                    )}
                  </p>
                )}
              </div>
            )}
            {!readOnly &&
              access.attendance &&
              access.correctionSupervisorId != null &&
              access.correctionSupervisorId === period.supervisorId &&
              (!access.temporaryPunchEdit || period.status === "completed") &&
              (selectedPeriodId == null || selectedPeriodId === period.id) &&
              period.attendance.checkInUtc && (
                <ShiftReviewAction
                  onDraftChange={onCorrectionChange}
                  date={day.date}
                  key={[period.id, period.startTime, period.endTime].join("/")}
                  workerId={worker.id}
                  period={period}
                  language={language}
                />
              )}
          </section>
        ))}
        {!day.periods.length && (
          <p className="sp-day-summary">
            {day.kind === "work"
              ? text(
                  "تكليف هذا اليوم في جهة أخرى خارج التصفية الحالية.",
                  "This day is assigned elsewhere outside the current filters.",
                  "اس دن کی ذمہ داری موجودہ فلٹرز سے باہر دوسری جگہ ہے۔",
                )
              : text(
                  "لا توجد فترة عمل مخططة لهذا اليوم.",
                  "No shift is scheduled for this day.",
                  "اس دن کے لیے کوئی شفٹ مقرر نہیں۔",
                )}
          </p>
        )}
        {day.permissions.length > 0 && (
          <section className="sp-detail-permissions">
            <h3>
              {text(
                "الاستئذان المعتمد",
                "Approved time off",
                "منظور شدہ عارضی چھٹی",
              )}
            </h3>
            {day.permissions.map((permission) => (
              <div key={permission.id} className="sp-permission">
                <strong>
                  <bdi>
                    {periodClockRange(permission.startTime, permission.endTime)}
                  </bdi>
                </strong>
                <span>
                  {permission.mode === "departure"
                    ? text(
                        "خروج بإذن — الساعات المطلوبة كاملة",
                        "Authorized departure — required hours unchanged",
                        "اجازت سے روانگی — مطلوبہ اوقات برقرار",
                      )
                    : permission.mode === "excused"
                      ? text(
                          "إعفاء معتمد من الساعات",
                          "Approved excused hours",
                          "منظور شدہ معاف اوقات",
                        )
                      : permission.mode === "make_up"
                        ? text(
                            "يتطلب تعويض الساعات",
                            "Hours must be made up",
                            "اوقات پورے کرنا ضروری ہیں",
                          )
                        : text(
                            "استئذان معتمد",
                            "Approved time off",
                            "منظور شدہ عارضی چھٹی",
                          )}
                </span>
              </div>
            ))}
          </section>
        )}
        {access.attendance && day.unmatchedPunches > 0 && (
          <p className="sp-detail-issue">
            {day.unmatchedPunches}{" "}
            {text(
              "حركة بصمة غير مطابقة لفترة؛ راجع سجل الحضور.",
              "biometric movements could not be matched to a shift; review attendance.",
              "بایومیٹرک اندراجات کسی شفٹ سے مطابقت نہیں رکھتے؛ حاضری کا جائزہ لیں۔",
            )}
          </p>
        )}
        {access.attendance &&
          (day.movementCount ?? day.movements?.length ?? 0) > 0 && (
            <details
              className="sp-original-movements"
              open={day.periods.length === 0}
            >
              <summary>
                {movements.some(m => m.id.startsWith("manual:"))
                  ? text("حركات الجهاز والتصحيحات", "Device events and corrections", "مشین کے اندراجات اور تصحیحات")
                  : text("الحركات الأصلية", "Original movements", "اصل اندراجات")}{" "}
                · {day.movementCount ?? day.movements?.length}
              </summary>
              <p>
                {text(
                  "تظهر أوقات الحضور المعتمدة وحالة المطابقة في تفاصيل الفترة أعلاه.",
                  "See the shift details above for effective attendance times and reconciliation status.",
                  "حاضری کے منظور شدہ اوقات اور مطابقت کی صورت حال اوپر شفٹ کی تفصیل میں دیکھیں۔",
                )}
              </p>
              <div className="sp-movements-scroll">
                <table className="sp-movements-table">
                  <thead>
                    <tr>
                      <th scope="col">
                        {text("الحركة", "Movement", "اندراج")}
                      </th>
                      <th scope="col">
                        {text(
                          "التاريخ والوقت · الرياض",
                          "Date and time · Riyadh",
                          "تاریخ اور وقت · ریاض",
                        )}
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {movements.map((movement) => (
                      <tr key={movement.id}>
                        <td>
                          {shiftMovementLabel(movement.eventType, language)}
                          {movement.id.startsWith("manual:") &&
                            text(" (تصحيح يدوي معتمد)", " (approved manual correction)", " (منظور شدہ دستی تصحیح)")}
                        </td>
                        <td>
                          {shiftMovementTime(movement.eventTimeUtc, language)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {(day.movementCount ?? 0) > (day.movements?.length ?? 0) && (
                <p>
                  {text("عرض", "Showing", "دکھائے جا رہے ہیں")}{" "}
                  {day.movements?.length ?? 0} {text("من", "of", "از")}{" "}
                  {day.movementCount}{" "}
                  {text(
                    "حركة. افتح سجل الحضور للمراجعة.",
                    "movements. Open the attendance record to review.",
                    "اندراجات۔ جائزے کے لیے حاضری کا ریکارڈ کھولیں۔",
                  )}
                </p>
              )}
            </details>
          )}
        <p className="sp-detail-note">
          {text(
            "الأوقات بتوقيت الرياض. الاستئذان المعتمد مستقل عن بصمة المغادرة الفعلية، وفروق الوقت المعروضة لا تمثل قرارًا ماليًا أو اعتمادًا للإضافي.",
            "Times use Riyadh time. Approved time off is separate from recorded departure; displayed time differences are not a payroll decision or overtime approval.",
            "اوقات ریاض کے مطابق ہیں۔ منظور شدہ چھٹی اور درج شدہ روانگی الگ ہیں؛ وقت کا فرق تنخواہ کا فیصلہ یا اوور ٹائم کی منظوری نہیں۔",
          )}
        </p>
      </div>
      <footer
        className="sp-detail-footer"
        onClickCapture={(event) => {
          if ((event.target as Element).closest("a, button") && !canLeave()) {
            event.preventDefault();
            event.stopPropagation();
          }
        }}
      >
        {readOnly ? (
          <button type="button" onClick={close} className="sp-button">
            {text("العودة إلى شفتات", "Back to shifts", "شفٹوں پر واپس")}
          </button>
        ) : (
          <>
            {access.scheduleEdit && onEditDay && (
              <button
                type="button"
                onClick={onEditDay}
                className="sp-button sp-button-primary"
              >
                {text("تعديل الفترة", "Edit shift", "شفٹ میں ترمیم")}
              </button>
            )}
            {supervisorActions ?? (
              <>
                {!access.scheduleEdit && (
                  <Link
                    href={schedulesUrl}
                    className="sp-button sp-button-primary"
                  >
                    <ArrowUpRight size={15} />
                    {text(
                      "فتح الجدول الأسبوعي",
                      "Open weekly schedule",
                      "ہفتہ وار شیڈول کھولیں",
                    )}
                  </Link>
                )}
                {access.attendance && (
                  <Link href={attendanceUrl} className="sp-button">
                    {text("سجل الحضور", "Attendance record", "حاضری کا ریکارڈ")}
                  </Link>
                )}
                {access.attendance && (
                  <Link
                    href={`/breaks?${context}&date=${day.date}`}
                    className="sp-button"
                  >
                    {text("الاستراحات", "Breaks", "وقفے")}
                  </Link>
                )}
                {access.policyReviews && (
                  <Link
                    href={`/policy-reviews?workerId=${worker.id}&fromDate=${day.date}&toDate=${day.date}`}
                    className="sp-button"
                  >
                    {text(
                      "التفسيرات والتقارير",
                      "Explanations and reports",
                      "وضاحتیں اور رپورٹیں",
                    )}
                  </Link>
                )}
                {access.overtime && (
                  <Link href={`/overtime?${context}`} className="sp-button">
                    {text("العمل الإضافي", "Overtime", "اوور ٹائم")}
                  </Link>
                )}
                {access.leaves && (
                  <Link href={`/requests?${context}`} className="sp-button">
                    {text(
                      "الإجازات والاستئذان",
                      "Leave and time off",
                      "چھٹی اور عارضی چھٹی",
                    )}
                  </Link>
                )}
                {access.workers && (
                  <Link href={`/workers/${worker.id}`} className="sp-button">
                    {text("بطاقة العامل", "Worker profile", "ملازم کی پروفائل")}
                  </Link>
                )}
              </>
            )}
          </>
        )}
      </footer>
    </dialog>
  );
}
