import { memo, useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "wouter";
import {
  AlertCircle,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Clock3,
  Fingerprint,
  Info,
  Loader2,
  RefreshCw,
  Search,
} from "lucide-react";
import { useAuth } from "@/_core/hooks/useAuth";
import { WorkerPhoto, useWorkerPhotos } from "@/components/workers/WorkerPhoto";
import { useLanguage, type Language } from "@/lib/i18n";
import { trpc } from "@/lib/trpc";
import { useQuery } from "@tanstack/react-query";
import { getQueryKey } from "@trpc/react-query";
import { requestShifts, ShiftsTimeoutError } from "./shifts-request";
import { permits } from "@shared/access-control";
import { operationalDate } from "@shared/operational-day";
import {
  addCalendarDays,
  isCalendarDate,
  sundayOf,
} from "@shared/weekly-schedule";
import type {
  ShiftPeriodView,
  ShiftsBoardInput,
  ShiftsBoardView,
  ShiftsWorkerView,
} from "@shared/shifts";
import { periodClockRange } from "@/components/schedules/period-destination";
import { ShiftDetails, type ShiftSelection } from "./ShiftDetails";
import {
  periodPlace,
  shiftAttendanceLabel,
  shiftDateLabel,
  shiftDayLabel,
  shiftDuration,
  shiftText,
  shiftTimeLabel,
  shiftTone,
  shiftWorkerName,
} from "./shifts-format";
import "./shifts.css";

const PAGE_SIZE = 32;
const initialWeek = () => {
  const requested = new URLSearchParams(window.location.search).get(
    "weekStart",
  );
  return sundayOf(
    requested && isCalendarDate(requested) ? requested : operationalDate(),
  );
};

const PeriodCard = memo(function PeriodCard({
  period,
  language,
  userId,
  isSupervisor,
  attendanceVisible,
  onClick,
}: {
  period: ShiftPeriodView;
  language: Language;
  userId: number | undefined;
  isSupervisor: boolean;
  attendanceVisible: boolean;
  onClick: () => void;
}) {
  const text = (ar: string, en: string, ur: string) =>
    shiftText(language, ar, en, ur);
  const tone = shiftTone(period.startTime);
  const attendance = period.attendance;
  return (
    <button
      type="button"
      className={`sp-shift ${tone}`}
      onClick={onClick}
      aria-label={`${text("تفاصيل الفترة", "Shift details", "شفٹ کی تفصیلات")}: ${periodClockRange(period.startTime, period.endTime)} · ${periodPlace(period)}`}
    >
      <span className="sp-shift-title">
        <span>
          {tone === "morning"
            ? text("فترة صباحية", "Morning shift", "صبح کی شفٹ")
            : text("فترة مسائية", "Evening shift", "شام کی شفٹ")}
        </span>
        {isSupervisor && (
          <span className="sp-mine">
            {period.supervisorId === userId
              ? text("فترتي", "My shift", "میری شفٹ")
              : text("مشرف آخر", "Other supervisor", "دوسرا سپروائزر")}
          </span>
        )}
      </span>
      <bdi className="sp-clock">
        {periodClockRange(period.startTime, period.endTime)}
      </bdi>
      <span className="sp-place">{periodPlace(period)}</span>
      {period.costCenter && (
        <span className="sp-center">{period.costCenter}</span>
      )}
      {period.supervisorName && (
        <span className="sp-owner">{period.supervisorName}</span>
      )}
      {attendanceVisible && (
        <>
          <span className={`sp-status ${attendance.status}`}>
            {shiftAttendanceLabel(attendance.status, language)}
          </span>
          {(attendance.checkInUtc || attendance.checkOutUtc) && (
            <span className="sp-observed">
              <span>
                {text("دخول", "In", "آمد")}{" "}
                <bdi>{shiftTimeLabel(attendance.checkInUtc, language)}</bdi>
              </span>
              <span>
                {text("خروج", "Out", "روانگی")}{" "}
                <bdi>{shiftTimeLabel(attendance.checkOutUtc, language)}</bdi>
              </span>
            </span>
          )}
          {attendance.earlyMinutes != null && attendance.earlyMinutes > 0 && (
            <span className="sp-more-facts">
              {text(
                "مغادرة قبل النهاية",
                "Left before shift end",
                "اختتام سے پہلے روانگی",
              )}{" "}
              · {attendance.earlyMinutes} {text("د", "min", "منٹ")}
            </span>
          )}
        </>
      )}
    </button>
  );
});

const WorkerRow = memo(function WorkerRow({
  worker,
  photo,
  dates,
  language,
  today,
  userId,
  isSupervisor,
  attendanceVisible,
  canReadWorkers,
  onSelect,
}: {
  worker: ShiftsWorkerView;
  photo?: string;
  dates: string[];
  language: Language;
  today: string;
  userId: number | undefined;
  isSupervisor: boolean;
  attendanceVisible: boolean;
  canReadWorkers: boolean;
  onSelect: (selection: ShiftSelection) => void;
}) {
  const text = (ar: string, en: string, ur: string) =>
    shiftText(language, ar, en, ur);
  const name = shiftWorkerName(worker, language);
  return (
    <tr>
      <td className="sp-worker">
        <div className="sp-worker-info">
          <WorkerPhoto className="sp-avatar" name={name} jpeg={photo} />
          <div>
            {canReadWorkers ? (
              <Link className="sp-worker-name" href={`/workers/${worker.id}`}>
                {name}
              </Link>
            ) : (
              <strong className="sp-worker-name">{name}</strong>
            )}
            <div className="sp-worker-meta">
              {worker.employeeId} ·{" "}
              {worker.jobTitleName || worker.departmentName}
            </div>
          </div>
        </div>
        <div className="sp-worker-totals">
          <span>{text("عمل مخطط", "Planned work", "منصوبہ بند کام")}</span>
          <strong>{shiftDuration(worker.plannedMinutes, language)}</strong>
          {attendanceVisible && (
            <>
              <span>
                {text("حضور مسجل", "Recorded presence", "درج شدہ حاضری")}
              </span>
              <strong>{shiftDuration(worker.actualMinutes, language)}</strong>
            </>
          )}
        </div>
        {worker.requiredDailyMinutes == null && (
          <p className="sp-missing-settings">
            {text(
              "بطاقة الدوام غير مكتملة",
              "Incomplete duty settings",
              "ڈیوٹی کی ترتیبات نامکمل",
            )}
          </p>
        )}
      </td>
      {dates.map((date) => {
        const day = worker.days.find((item) => item.date === date);
        const open = (periodId?: number) =>
          onSelect({ workerId: worker.id, date, periodId });
        return (
          <td
            key={date}
            className={`sp-day-cell ${date === today ? "is-today" : ""}`}
          >
            <button
              type="button"
              className="sp-cell-details"
              onClick={() => open()}
              aria-label={`${text("تفاصيل يوم", "Day details", "دن کی تفصیلات")} ${name} ${shiftDateLabel(date, language)}`}
            >
              <Info size={12} />
              {text("تفاصيل اليوم", "Day details", "دن کی تفصیلات")}
            </button>
            {attendanceVisible &&
              day?.recordedDayStates?.map((record) => (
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
                    {text("سجل وردية", "Wardia record", "وردیہ ریکارڈ")}
                  </span>
                </div>
              ))}
            {day &&
              (day.kind === "weekly_rest" ||
                day.kind === "leave" ||
                day.kind === "holiday") && (
                <button
                  type="button"
                  className={`sp-state-card ${day.kind === "weekly_rest" ? "rest" : "leave"}`}
                  onClick={() => open()}
                >
                  <CalendarDays size={19} />
                  <span>{shiftDayLabel(day, language)}</span>
                  {day.annualLeaveDay != null && (
                    <small>
                      <bdi>V{day.annualLeaveDay}</bdi>
                    </small>
                  )}
                </button>
              )}
            <div className="sp-periods">
              {day?.periods.map((period) => (
                <PeriodCard
                  key={period.id}
                  period={period}
                  language={language}
                  userId={userId}
                  isSupervisor={isSupervisor}
                  attendanceVisible={attendanceVisible}
                  onClick={() => open(period.id)}
                />
              ))}
            </div>
            {(!day ||
              (!day.periods.length &&
                (day.kind === "work" || day.kind === "unplanned"))) && (
              <button
                type="button"
                className={`sp-empty-day ${attendanceVisible && (day?.movementCount ?? 0) > 0 ? "has-movements" : ""}`}
                onClick={() => open()}
              >
                <Clock3 size={17} />
                <span>
                  {day?.kind === "work"
                    ? text(
                        "تكليف في جهة أخرى",
                        "Assigned elsewhere",
                        "دوسری جگہ ذمہ داری",
                      )
                    : text(
                        "لا توجد فترة مخططة",
                        "No scheduled shift",
                        "کوئی مقررہ شفٹ نہیں",
                      )}
                </span>
                {attendanceVisible && (day?.movementCount ?? 0) > 0 && (
                  <strong>
                    {text(
                      "حركات مسجلة",
                      "Recorded movements",
                      "درج شدہ اندراجات",
                    )}{" "}
                    · {day?.movementCount}
                  </strong>
                )}
              </button>
            )}
            {day?.permissions.map((permission) => (
              <div key={permission.id} className="sp-permission">
                <strong>
                  {text(
                    "استئذان معتمد",
                    "Approved time off",
                    "منظور شدہ عارضی چھٹی",
                  )}
                </strong>
                <bdi>
                  {periodClockRange(permission.startTime, permission.endTime)}
                </bdi>
                <span>
                  {permission.mode === "departure"
                    ? text("خروج بإذن", "Authorized departure", "اجازت سے روانگی")
                    : permission.mode === "excused"
                    ? text("معفى", "Excused", "معاف")
                    : permission.mode === "make_up"
                      ? text(
                          "يتطلب تعويضًا",
                          "Make-up required",
                          "وقت پورا کرنا ہوگا",
                        )
                      : ""}
                </span>
              </div>
            ))}
            {attendanceVisible && !!day?.unmatchedPunches && (
              <p className="sp-unmatched">
                {day.unmatchedPunches}{" "}
                {text(
                  "حركات تحتاج مطابقة",
                  "movements need review",
                  "اندراجات کا جائزہ درکار",
                )}
              </p>
            )}
          </td>
        );
      })}
    </tr>
  );
});

export function SourceSummary({
  data,
  language,
}: {
  data: ShiftsBoardView;
  language: Language;
}) {
  const text = (ar: string, en: string, ur: string) =>
    shiftText(language, ar, en, ur);
  const stateLabel = (state: string) =>
    state === "ready"
      ? text("متصل", "Connected", "منسلک")
      : state === "restricted"
        ? text("حسب الصلاحية", "Restricted", "اجازت محدود")
        : state === "partial"
          ? text(
              "قيد الاستكمال",
              "Reading movements",
              "اندراجات پڑھے جا رہے ہیں",
            )
          : state === "not_configured"
            ? text("غير مفعّل", "Not configured", "فعال نہیں")
            : text("غير متاح", "Unavailable", "دستیاب نہیں");
  return (
    <>
      <div className="sp-sources">
        {(
          [
            [text("البصمة", "Biometric", "بایومیٹرک"), data.sources.biometric],
            [
              text("سجل الحضور", "Attendance records", "حاضری ریکارڈ"),
              data.sources.attendance,
            ],
            [
              text("العمل الإضافي", "Overtime", "اوور ٹائم"),
              data.sources.overtime,
            ],
          ] as const
        ).map(([label, state]) => (
          <span
            className={`sp-source ${state === "ready" ? "is-ready" : state !== "restricted" ? "is-warning" : ""}`}
            key={label}
          >
            <i aria-hidden="true" />
            {label}: {stateLabel(state)}
          </span>
        ))}
        <span className="sp-updated">
          {text("آخر تحديث", "Updated", "آخری تازہ کاری")}{" "}
          <bdi>{shiftTimeLabel(data.updatedAtUtc, language)}</bdi> ·{" "}
          {text("بتوقيت الرياض", "Riyadh time", "ریاض کا وقت")}
        </span>
      </div>
      {data.sources.biometric !== "ready" &&
        data.sources.biometric !== "restricted" && (
          <div className="sp-notice">
            <Fingerprint size={17} />
            <div>
              <p>
                {data.sources.biometric === "not_configured"
                  ? text(
                      "ربط البصمة غير مفعّل في هذه النسخة. تُعرض سجلات الحضور المتاحة في وردية دون افتراض الغياب.",
                      "Biometric integration is not configured in this instance. Available Wardia attendance records are shown without assuming absence.",
                      "اس نسخے میں بایومیٹرک رابطہ فعال نہیں۔ وردیہ کے دستیاب حاضری ریکارڈ دکھائے جاتے ہیں؛ غیر حاضری فرض نہیں کی جاتی۔",
                    )
                  : data.sources.biometric === "partial"
                    ? text(
                        "قراءة حركات البصمة قيد الاستكمال؛ النتائج الحالية أولية وقد تتغير بعد التحديث.",
                        "Biometric movements are still being read; current results are provisional and may change on refresh.",
                        "بایومیٹرک اندراجات ابھی پڑھے جا رہے ہیں؛ نتائج عارضی ہیں اور تازہ کاری پر بدل سکتے ہیں۔",
                      )
                    : text(
                        "تعذر تحديث حركات البصمة حاليًا. بيانات الحضور غير المكتملة تحتاج مراجعة.",
                        "Biometric movements could not be refreshed. Incomplete attendance data needs review.",
                        "بایومیٹرک اندراجات تازہ نہیں ہو سکے۔ نامکمل حاضری ڈیٹا کا جائزہ درکار ہے۔",
                      )}
              </p>
            </div>
          </div>
        )}
      {data.sources.attendance === "unavailable" && (
        <div className="sp-notice">
          <AlertCircle size={17} />
          <p>
            {text(
              "تعذر قراءة سجل حضور وردية. تظهر الأوقات المتاحة من المصادر الأخرى مع حالة المطابقة.",
              "Wardia attendance records are unavailable. Available observations from other sources show their reconciliation status.",
              "وردیہ کے حاضری ریکارڈ دستیاب نہیں۔ دوسرے ذرائع کے اندراجات اپنی مطابقت کی حیثیت کے ساتھ دکھائے جاتے ہیں۔",
            )}
          </p>
        </div>
      )}
      {data.sources.policyUnavailable && (
        <div className="sp-notice" role="alert">
          <AlertCircle size={17} />
          <p>
            {text(
              "تعذّر احتساب الحضور. يظهر الجدول المخطط فقط إلى أن ينجح التحديث.",
              "Attendance could not be calculated. Only the planned schedule is shown until the next successful refresh.",
              "حاضری کا حساب نہیں ہو سکا۔ کامیاب تازہ کاری تک صرف منصوبہ بند شیڈول دکھایا جائے گا۔",
            )}
          </p>
        </div>
      )}
      {data.sources.overtime === "unavailable" && (
        <div className="sp-notice">
          <AlertCircle size={17} />
          <p>
            {text(
              "تعذر تحديث طلبات العمل الإضافي. افتح صفحة العمل الإضافي لمراجعتها.",
              "Overtime requests could not be refreshed. Open Overtime to review them.",
              "اوور ٹائم کی درخواستیں تازہ نہیں ہو سکیں۔ ان کا جائزہ اوور ٹائم صفحے پر لیں۔",
            )}
          </p>
        </div>
      )}
    </>
  );
}

export function useShiftsQuery(input:ShiftsBoardInput, enabled=true) {
  const { user }=useAuth();
  const permissions=user?.permissions??[];
  const canRead=enabled && permits(permissions,"schedule:read");
  const { client } = trpc.useUtils();
  const query = useQuery({
    queryKey: [...getQueryKey(trpc.shifts.board, input, "query"), user?.id, user?.role, permissions, user?.accessScope],
    queryFn: ({ signal }) => requestShifts(signal, (requestSignal) =>
      client.shifts.board.query(input, { signal: requestSignal }),
    ),
    enabled: canRead,
    networkMode: "always",
    staleTime: 10_000,
    refetchInterval: (current) => current.state.status === "error" ? false :
      current.state.data?.sources.biometric === "partial" ? 2500 : 30_000,
    refetchOnWindowFocus: false,
    retry: false,
  });
  const timedOut = query.error instanceof ShiftsTimeoutError;
  // Never keep a previous response visible after the server denies access.
  const data: ShiftsBoardView | undefined =
    query.isError && !timedOut ? undefined : query.data;
  return {query, timedOut, data:canRead?data:undefined};
}

export function ShiftsBoard() {
  const { language } = useLanguage();
  const text = (ar: string, en: string, ur: string) =>
    shiftText(language, ar, en, ur);
  const { user } = useAuth();
  const permissions = user?.permissions ?? [];
  const canRead = permits(permissions, "schedule:read");
  const access = {
    attendance: permits(permissions, "attendance:read"),
    overtime: permits(permissions, "overtime:read"),
    workers: permits(permissions, "workers:read"),
    leaves: permits(permissions, "leave:read"),
    policyReviews: canRead && ["admin", "hr_admin", "supervisor", "modifier"].includes(user?.role ?? ""),
    scheduleEdit:
      permits(permissions, "schedule:create") ||
      permits(permissions, "schedule:update"),
  };
  const [weekStart, setWeekStart] = useState(initialWeek);
  const [today, setToday] = useState(() => operationalDate());
  const [view, setView] = useState<"week" | "day">(() =>
    window.matchMedia("(max-width:700px)").matches ? "day" : "week",
  );
  const [selectedDate, setSelectedDate] = useState(() => operationalDate());
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [center, setCenter] = useState("");
  const [locationId, setLocationId] = useState("");
  const [departmentId, setDepartmentId] = useState("");
  const [offset, setOffset] = useState(0);
  const [selection, setSelection] = useState<ShiftSelection | null>(null);
  useEffect(() => {
    const timer = window.setTimeout(
      () => setDebouncedSearch(search.trim()),
      300,
    );
    return () => clearTimeout(timer);
  }, [search]);
  useEffect(() => {
    const timer = window.setInterval(() => setToday(operationalDate()), 30_000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    setOffset(0);
    setSelection(null);
  }, [weekStart, debouncedSearch, center, locationId, departmentId]);
  const dates = useMemo(
    () =>
      Array.from({ length: 7 }, (_, index) =>
        addCalendarDays(weekStart, index),
      ),
    [weekStart],
  );
  const dayDate = dates.includes(selectedDate) ? selectedDate : weekStart;
  const visibleDates = useMemo(
    () => (view === "day" ? [dayDate] : dates),
    [view, dayDate, dates],
  );
  const input: ShiftsBoardInput = {
    weekStart,
    center: center || undefined,
    locationId: locationId ? Number(locationId) : undefined,
    departmentId: departmentId ? Number(departmentId) : undefined,
    search: debouncedSearch || undefined,
    offset,
    limit: PAGE_SIZE,
  };
  const {query, timedOut, data}=useShiftsQuery(input);
  const photos = useWorkerPhotos(user, data?.workers);
  const [filterCatalog, setFilterCatalog] = useState<
    ShiftsBoardView["filters"]
  >({ centers: [], locations: [], departments: [] });
  useEffect(() => {
    if (data) setFilterCatalog(data.filters);
  }, [data]);
  useEffect(() => {
    if (data && offset > 0 && offset >= data.totalWorkers)
      setOffset(
        Math.max(
          0,
          Math.floor((data.totalWorkers - 1) / PAGE_SIZE) * PAGE_SIZE,
        ),
      );
  }, [data?.totalWorkers, offset]);
  const attendanceVisible =
    access.attendance && data?.sources.attendance !== "restricted";
  const onSelect = useCallback(
    (value: ShiftSelection) => setSelection(value),
    [],
  );
  const closeDetails = useCallback(() => setSelection(null), []);
  const selectedWorker = data?.workers.find(
    (worker) => worker.id === selection?.workerId,
  );
  const selectedDay = selectedWorker?.days.find(
    (day) => day.date === selection?.date,
  );
  const totalPages = Math.max(
    1,
    Math.ceil((data?.totalWorkers ?? 0) / PAGE_SIZE),
  );
  const activePage = Math.floor(offset / PAGE_SIZE) + 1;
  const pagePlanned =
    data?.workers.reduce((total, worker) => total + worker.plannedMinutes, 0) ??
    0;
  const knownActual =
    data?.workers.filter((worker) => worker.actualMinutes != null) ?? [];
  const pageActual = knownActual.length
    ? knownActual.reduce((total, worker) => total + worker.actualMinutes!, 0)
    : null;
  const filtering = !!(search || center || locationId || departmentId);
  const changeWeek = (delta: number) => {
    const nextWeek = addCalendarDays(weekStart, delta * 7);
    setSelectedDate(addCalendarDays(nextWeek, dates.indexOf(dayDate)));
    setWeekStart(nextWeek);
  };
  const clearFilters = () => {
    setSearch("");
    setDebouncedSearch("");
    setCenter("");
    setLocationId("");
    setDepartmentId("");
    setOffset(0);
  };
  const readingDifferentFilters = search.trim() !== debouncedSearch;
  return (
    <div className="shifts-page" dir={language === "en" ? "ltr" : "rtl"}>
      <header className="sp-heading">
        <div>
          <h1>{text("شفتات", "Shifts", "شفٹیں")}</h1>
          <p>
            {text(
              "جدول فريقك ومواقع عملهم وحضورهم الفعلي في مكان واحد.",
              "Your team's schedule, workplaces and recorded attendance in one place.",
              "آپ کی ٹیم کا شیڈول، کام کی جگہیں اور درج شدہ حاضری ایک جگہ۔",
            )}
          </p>
        </div>
        <div className="sp-heading-actions">
          <Link
            href={`/schedules?weekStart=${weekStart}`}
            className="sp-button"
          >
            <CalendarDays size={16} />
            {text("الجدول الأسبوعي", "Weekly schedule", "ہفتہ وار شیڈول")}
          </Link>
          <button
            type="button"
            className="sp-button sp-button-primary"
            disabled={!canRead || query.isFetching}
            onClick={() => void query.refetch()}
          >
            <RefreshCw
              size={15}
              className={query.isFetching ? "sp-spinner" : ""}
            />
            {text("تحديث", "Refresh", "تازہ کریں")}
          </button>
        </div>
      </header>
      {!canRead ? (
        <div className="sp-empty" role="alert">
          <AlertCircle size={24} />
          <p>
            {text(
              "ليس لديك صلاحية عرض الشفتات.",
              "You do not have permission to view shifts.",
              "آپ کو شفٹیں دیکھنے کی اجازت نہیں۔",
            )}
          </p>
        </div>
      ) : (
        <>
          {data && timedOut && (
            <div className="sp-notice" role="alert">
              <AlertCircle size={17} />
              <p>
                {text(
                  "تأخر التحديث. تظهر آخر بيانات محفوظة لهذا العرض. اضغط «تحديث» للمحاولة مجددًا.",
                  "Refresh timed out. Showing the last data for this view. Select Refresh to try again.",
                  "تازہ کاری میں تاخیر ہوئی۔ پچھلا ڈیٹا دکھایا گیا ہے۔ دوبارہ کوشش کے لیے تازہ کریں۔",
                )}
              </p>
            </div>
          )}
          {data && <SourceSummary data={data} language={language} />}
          <section
            className="sp-panel"
            aria-label={text("عرض شفتات الفريق", "Team shifts", "ٹیم کی شفٹیں")}
          >
            <div className="sp-calendar-toolbar">
              <div className="sp-calendar-controls">
                <div className="sp-week-nav">
                  <button
                    type="button"
                    className="sp-button sp-icon-button"
                    onClick={() => changeWeek(-1)}
                    aria-label={text(
                      "الأسبوع السابق",
                      "Previous week",
                      "پچھلا ہفتہ",
                    )}
                  >
                    {language === "en" ? (
                      <ChevronLeft size={17} />
                    ) : (
                      <ChevronRight size={17} />
                    )}
                  </button>
                  <button
                    type="button"
                    className="sp-button sp-icon-button"
                    onClick={() => changeWeek(1)}
                    aria-label={text(
                      "الأسبوع التالي",
                      "Next week",
                      "اگلا ہفتہ",
                    )}
                  >
                    {language === "en" ? (
                      <ChevronRight size={17} />
                    ) : (
                      <ChevronLeft size={17} />
                    )}
                  </button>
                </div>
                <span className="sp-week-title">
                  {shiftDateLabel(weekStart, language)} —{" "}
                  {shiftDateLabel(addCalendarDays(weekStart, 6), language, {
                    year: "numeric",
                  })}
                </span>
                <button
                  type="button"
                  className="sp-button"
                  onClick={() => {
                    setWeekStart(sundayOf(today));
                    setSelectedDate(today);
                  }}
                >
                  {text("هذا الأسبوع", "This week", "یہ ہفتہ")}
                </button>
                <label className="sp-week-input">
                  <input
                    type="date"
                    value={weekStart}
                    onChange={(event) => {
                      if (isCalendarDate(event.target.value)) {
                        setSelectedDate(event.target.value);
                        setWeekStart(sundayOf(event.target.value));
                      }
                    }}
                    aria-label={text(
                      "اختر أسبوع العرض",
                      "Choose displayed week",
                      "دکھایا جانے والا ہفتہ منتخب کریں",
                    )}
                  />
                </label>
              </div>
              <div
                className="sp-segmented"
                aria-label={text("طريقة العرض", "View", "منظر")}
              >
                <button
                  type="button"
                  aria-pressed={view === "week"}
                  onClick={() => setView("week")}
                >
                  {text("أسبوعي", "Weekly", "ہفتہ وار")}
                </button>
                <button
                  type="button"
                  aria-pressed={view === "day"}
                  onClick={() => setView("day")}
                >
                  {text("يومي", "Daily", "روزانہ")}
                </button>
              </div>
            </div>
            <div className="sp-filters">
              <label className="sp-filter sp-search">
                <span>
                  {text("البحث عن عامل", "Find a worker", "ملازم تلاش کریں")}
                </span>
                <input
                  type="search"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  placeholder={text(
                    "الاسم أو الرقم الوظيفي",
                    "Name or employee number",
                    "نام یا ملازم نمبر",
                  )}
                />
              </label>
              <label className="sp-filter">
                <span>{text("مركز التكلفة", "Cost center", "لاگت مرکز")}</span>
                <select
                  value={center}
                  onChange={(event) => {
                    setCenter(event.target.value);
                    setLocationId("");
                    setDepartmentId("");
                  }}
                >
                  <option value="">
                    {text("كل المراكز", "All centers", "تمام مراکز")}
                  </option>
                  {filterCatalog.centers.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="sp-filter">
                <span>{text("مكان العمل", "Workplace", "کام کی جگہ")}</span>
                <select
                  value={locationId}
                  onChange={(event) => {
                    setLocationId(event.target.value);
                    setDepartmentId("");
                  }}
                >
                  <option value="">
                    {text("كل المواقع", "All workplaces", "تمام مقامات")}
                  </option>
                  {filterCatalog.locations.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="sp-filter">
                <span>{text("القسم", "Department", "شعبہ")}</span>
                <select
                  value={departmentId}
                  onChange={(event) => setDepartmentId(event.target.value)}
                >
                  <option value="">
                    {text("كل الأقسام", "All departments", "تمام شعبے")}
                  </option>
                  {filterCatalog.departments.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name}
                    </option>
                  ))}
                </select>
              </label>
              {filtering && (
                <button
                  type="button"
                  className="sp-reset"
                  onClick={clearFilters}
                >
                  {text("مسح التصفية", "Clear filters", "فلٹر صاف کریں")}
                </button>
              )}
            </div>
            <div
              className="sp-legend"
              aria-label={text("ألوان الشفتات", "Shift colors", "شفٹوں کے رنگ")}
            >
              <span>
                <i className="morning" />
                {text("صباحي", "Morning", "صبح")}
              </span>
              <span>
                <i className="evening" />
                {text("مسائي", "Evening", "شام")}
              </span>
              <span>
                <i className="rest" />
                {text("راحة أسبوعية", "Weekly day off", "ہفتہ وار چھٹی")}
              </span>
              <span>
                <i className="leave" />
                {text("إجازة", "Leave", "چھٹی")}
              </span>
              <span>
                <i className="permission" />
                {text(
                  "استئذان معتمد",
                  "Approved time off",
                  "منظور شدہ عارضی چھٹی",
                )}
              </span>
            </div>
            {view === "day" && (
              <div
                className="sp-days"
                aria-label={text("اختيار اليوم", "Choose day", "دن منتخب کریں")}
              >
                {dates.map((date) => (
                  <button
                    type="button"
                    key={date}
                    aria-pressed={date === dayDate}
                    onClick={() => setSelectedDate(date)}
                  >
                    {shiftDateLabel(date, language, {
                      weekday: "short",
                      day: undefined,
                      month: undefined,
                    })}
                    <small>{shiftDateLabel(date, language)}</small>
                  </button>
                ))}
              </div>
            )}
            {query.isPending || readingDifferentFilters ? (
              <div className="sp-loading" role="status">
                <Loader2 size={22} className="sp-spinner" />
                {text(
                  "جارٍ تحميل الشفتات…",
                  "Loading shifts…",
                  "شفٹیں لوڈ ہو رہی ہیں…",
                )}
              </div>
            ) : query.isError && !data ? (
              <div className="sp-empty" role="alert">
                <AlertCircle size={25} />
                <p>
                  {text(
                    "تعذر تحميل الشفتات.",
                    "Unable to load shifts.",
                    "شفٹیں لوڈ نہیں ہو سکیں۔",
                  )}
                </p>
                <p>{timedOut
                  ? text(
                      "لم يصل رد خلال 20 ثانية. تحقّق من الاتصال وأعد المحاولة.",
                      "No response in 20 seconds. Check your connection and try again.",
                      "20 سیکنڈ میں جواب نہیں ملا۔ کنکشن چیک کریں اور دوبارہ کوشش کریں۔",
                    )
                  : query.error.message}</p>
                <button
                  type="button"
                  className="sp-button"
                  onClick={() => void query.refetch()}
                >
                  {text("إعادة المحاولة", "Try again", "دوبارہ کوشش کریں")}
                </button>
              </div>
            ) : data && data.workers.length === 0 ? (
              <div className="sp-empty">
                <Search size={25} />
                <p>
                  {text(
                    "لا يوجد عمال يطابقون خيارات البحث.",
                    "No workers match these filters.",
                    "ان فلٹرز سے کوئی ملازم نہیں ملتا۔",
                  )}
                </p>
                {filtering && (
                  <button
                    type="button"
                    className="sp-button"
                    onClick={clearFilters}
                  >
                    {text(
                      "عرض جميع العمال",
                      "Show all workers",
                      "تمام ملازمین دکھائیں",
                    )}
                  </button>
                )}
              </div>
            ) : data ? (
              <>
                <div
                  className={`sp-table-scroll ${view === "day" ? "sp-daily" : ""}`}
                  aria-busy={query.isFetching}
                >
                  <table
                    className="sp-table"
                    aria-label={text(
                      "الدوام المخطط والحضور المسجل",
                      "Scheduled shifts and recorded attendance",
                      "مقررہ شفٹیں اور درج شدہ حاضری",
                    )}
                  >
                    <thead>
                      <tr>
                        <th scope="col" className="sp-worker">
                          {text("العامل", "Worker", "ملازم")}
                        </th>
                        {visibleDates.map((date) => (
                          <th
                            key={date}
                            scope="col"
                            className={date === today ? "is-today" : ""}
                          >
                            {shiftDateLabel(date, language, {
                              weekday: "long",
                              day: undefined,
                              month: undefined,
                            })}
                            {date === today &&
                              ` · ${text("اليوم", "Today", "آج")}`}
                            <small>{shiftDateLabel(date, language)}</small>
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {data.workers.map((worker) => (
                        <WorkerRow
                          key={worker.id}
                          worker={worker}
                          photo={photos[worker.id]}
                          dates={visibleDates}
                          language={language}
                          today={today}
                          userId={user?.id}
                          isSupervisor={user?.role === "supervisor"}
                          attendanceVisible={attendanceVisible}
                          canReadWorkers={access.workers}
                          onSelect={onSelect}
                        />
                      ))}
                    </tbody>
                  </table>
                </div>
                <footer className="sp-table-footer">
                  <span>
                    {text("في الصفحة", "On this page", "اس صفحے پر")}:{" "}
                    <strong>{data.workers.length}</strong>{" "}
                    {text("عامل", "workers", "ملازمین")} ·{" "}
                    {text("عمل مخطط", "Planned work", "منصوبہ بند کام")}:{" "}
                    <strong>{shiftDuration(pagePlanned, language)}</strong>
                    {attendanceVisible && (
                      <>
                        {" "}
                        ·{" "}
                        {text(
                          "حضور مسجل",
                          "Recorded presence",
                          "درج شدہ حاضری",
                        )}
                        : <strong>{shiftDuration(pageActual, language)}</strong>
                      </>
                    )}
                  </span>
                  <span>
                    {text(
                      "بتوقيت الرياض · +1 يعني اليوم التالي",
                      "Riyadh time · +1 means next day",
                      "ریاض کا وقت · +1 اگلا دن ہے",
                    )}
                  </span>
                </footer>
              </>
            ) : null}
          </section>
          {data && data.totalWorkers > 0 && (
            <div className="sp-page-controls">
              <span>
                {text("عرض", "Showing", "دکھائے جا رہے ہیں")}{" "}
                {Math.min(offset + 1, data.totalWorkers)}–
                {Math.min(offset + data.workers.length, data.totalWorkers)}{" "}
                {text("من", "of", "از")} {data.totalWorkers} ·{" "}
                {text("الصفحة", "Page", "صفحہ")} {activePage} / {totalPages}
              </span>
              <div className="sp-page-buttons">
                <button
                  type="button"
                  className="sp-button"
                  disabled={offset === 0 || query.isFetching}
                  onClick={() => {
                    setOffset((value) => Math.max(0, value - PAGE_SIZE));
                    setSelection(null);
                  }}
                >
                  {text("الصفحة السابقة", "Previous page", "پچھلا صفحہ")}
                </button>
                <button
                  type="button"
                  className="sp-button"
                  disabled={
                    offset + PAGE_SIZE >= data.totalWorkers || query.isFetching
                  }
                  onClick={() => {
                    setOffset((value) => value + PAGE_SIZE);
                    setSelection(null);
                  }}
                >
                  {text("الصفحة التالية", "Next page", "اگلا صفحہ")}
                </button>
              </div>
            </div>
          )}
          <p className="sp-legend-note">
            {text(
              "اضغط على الفترة أو تفاصيل اليوم لمراجعة المخطط والحضور والاستئذان. عدم وجود حركة لا يُعد غيابًا تلقائيًا.",
              "Select a shift or Day details to review planned hours, attendance and approved time off. Missing movements do not automatically mean absence.",
              "منصوبہ، حاضری اور منظور شدہ چھٹی دیکھنے کے لیے شفٹ یا دن کی تفصیلات منتخب کریں۔ اندراج نہ ہونا خود بخود غیر حاضری نہیں۔",
            )}
          </p>
          {selectedWorker && selectedDay && (
            <ShiftDetails
              key={`${selectedWorker.id}:${selectedDay.date}`}
              worker={selectedWorker}
              photo={photos[selectedWorker.id]}
              day={selectedDay}
              selectedPeriodId={selection?.periodId}
              language={language}
              overtimeUnavailable={data?.sources.overtime === "unavailable"}
              access={{
                ...access,
                correctionSupervisorId:
                  user?.role === "supervisor" && permits(permissions, "schedule:update") &&
                  attendanceVisible && selectedDay.date <= today ? user.id : undefined,
                attendance: attendanceVisible,
                overtime:
                  access.overtime && data?.sources.overtime !== "restricted",
              }}
              onClose={closeDetails}
            />
          )}
        </>
      )}
    </div>
  );
}
