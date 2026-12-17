import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from "react";
import { useSearch } from "wouter";
import {
  CalendarPlus,
  ChevronLeft,
  ChevronRight,
  ClipboardList,
  Clock3,
  Coffee,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Users,
  UserCheck,
  UserX,
  ArrowRight,
  CircleHelp,
} from "lucide-react";
import { useAuth } from "@/_core/hooks/useAuth";
import { useWorkerPhotos } from "@/components/workers/WorkerPhoto";
import { useLanguage } from "@/lib/i18n";
import { workspaceEntry } from "@/lib/workspace-entry";
import { permits } from "@shared/access-control";
import { operationalDate } from "@shared/operational-day";
import { addCalendarDays, sundayOf } from "@shared/weekly-schedule";
import type { ShiftsBoardView, ShiftsWorkerView } from "@shared/shifts";
import {
  SupervisorRoster,
  copyFor,
  type RosterActions,
} from "./SupervisorRoster";
import { SupervisorReport, WorkerSummary } from "./SupervisorSummary";
import {
  useSupervisorTasks,
  SupervisorTaskActions,
  SupervisorTasks,
} from "./SupervisorTasks";
import {
  categories,
  summaryRows,
  type SummaryFilter,
} from "./supervisor-model";
import { SourceSummary, useShiftsQuery } from "./ShiftsBoard";
import {
  shiftDateLabel,
  shiftTimeLabel,
  shiftTone,
  shiftWorkerName,
} from "./shifts-format";
import { ShiftDetails, type ShiftSelection } from "./ShiftDetails";
import { ShiftBreaks } from "./ShiftBreaks";
import "./supervisor.css";

const Planner = lazy(() =>
  import("@/components/schedules/WeeklyBoard").then((m) => ({
    default: m.WeeklyBoard,
  })),
);
const Leave = lazy(() =>
  import("@/components/leaves/WorkerAbsences").then((m) => ({
    default: m.WorkerAbsences,
  })),
);
const Rest = lazy(() =>
  import("@/components/policies/WorkerRestMoves").then((m) => ({
    default: m.WorkerRestMoves,
  })),
);
const Extra = lazy(() =>
  import("@/pages/Overtime").then((m) => ({ default: m.OvertimeWorkspace })),
);
const LIMIT = 100;
const icons = {
  all: Users,
  present: UserCheck,
  late: Clock3,
  absent: UserX,
  break: Coffee,
  todo: ClipboardList,
};
const reset = { center: "", departmentId: "", locationId: "", period: "" };
const initialDay = () => {
  const { date, weekStart } = workspaceEntry(window.location.search);
  return (
    date ??
    (weekStart !== sundayOf(operationalDate()) ? weekStart : null) ??
    null
  );
};
type Pane =
  | { kind: "plan"; date: string; workerId?: number }
  | {
      kind: "rest" | "leave" | "overtime";
      date: string;
      workerId: number;
      name: string;
    };

export function SupervisorShifts() {
  const { user } = useAuth();
  const { language } = useLanguage(),
    t = copyFor(language);
  const perms = user?.permissions ?? [];
  const can = (p: string) => permits(perms, p);
  const route = useSearch();
  const reports =
    can("attendance:read") &&
    new URLSearchParams(route).get("view") === "reports";
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const update = () => setNow(Date.now());
    const id = window.setInterval(update, 30000);
    document.addEventListener("visibilitychange", update);
    return () => {
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", update);
    };
  }, []);
  const today = operationalDate(now);
  const [picked, setPicked] = useState(initialDay);
  const date = picked ?? today;
  const weekStart = sundayOf(date);
  const next = addCalendarDays(sundayOf(today), 7);
  const dates = useMemo(
    () => Array.from({ length: 7 }, (_, i) => addCalendarDays(weekStart, i)),
    [weekStart],
  );
  const [daily, setDaily] = useState(
    () => window.matchMedia("(max-width:760px)").matches,
  );
  const [search, setSearch] = useState("");
  const [term, setTerm] = useState("");
  const [offset, setOffset] = useState(0);
  const [filters, setFilters] = useState(reset);
  const [showFilters, setShowFilters] = useState(false);
  const [category, setCategory] = useState<SummaryFilter>("all");
  const [selection, setSelection] = useState<ShiftSelection | null>(null);
  const [profile, setProfile] = useState<number | null>(null);
  const [pane, setPane] = useState<Pane | null>(null);
  const [catalog, setCatalog] = useState<ShiftsBoardView["filters"]>({
    centers: [],
    departments: [],
    locations: [],
  });
  const close = useCallback(() => {
    setSelection(null);
    setProfile(null);
  }, []);
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setTerm(search.trim());
      setOffset(0);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [search]);
  useEffect(() => {
    setCategory("all");
    close();
    setPane(null);
  }, [route, close]);
  const input = {
    weekStart,
    offset,
    limit: LIMIT,
    search: term || undefined,
    center: filters.center || undefined,
    locationId: Number(filters.locationId) || undefined,
    departmentId: Number(filters.departmentId) || undefined,
  };
  const { query, data: response, timedOut } = useShiftsQuery(input, !pane);
  const data = term === search.trim() ? response : undefined;
  const photos = useWorkerPhotos(user, pane ? [] : data?.workers);
  useEffect(() => {
    if (!data) return;
    setCatalog(data.filters);
    if (offset && offset >= data.totalWorkers) setOffset(0);
  }, [data, offset]);
  const tasks = useSupervisorTasks(!pane && (!reports || !!profile || !!selection), weekStart);
  const visible =
    can("attendance:read") && data?.sources.attendance !== "restricted";
  const overtime =
    can("overtime:read") && data?.sources.overtime !== "restricted";
  const edit = can("schedule:update") || can("schedule:create");
  const labels = {
    all: t("كل العمال", "All workers", "تمام ملازمین"),
    present: t("حاضر", "Present", "حاضر"),
    late: t("متأخر", "Late", "تاخیر"),
    absent: t("غائب", "Absent", "غیر حاضر"),
    break: t("في استراحة", "On break", "وقفے پر"),
    todo: t("بحاجة لإجراء", "Needs action", "کارروائی درکار"),
  };
  const rows = useMemo(() => {
    if (!data) return [];
    const filtered =
      filters.period && !reports
        ? data.workers.filter((w) =>
            w.days.some(
              (d) =>
                (!daily || d.date === date) &&
                d.periods.some(
                  (p) => shiftTone(p.startTime) === filters.period,
                ),
            ),
          )
        : data.workers;
    return summaryRows(filtered, date, data.sources, now, tasks.workerIds);
  }, [data, date, tasks.workerIds, filters.period, daily, reports, now]);
  const workers = rows
    .filter((r) => reports || r.flags[category])
    .map((r) => r.worker);
  const worker = data?.workers.find(
    (w) => w.id === (selection?.workerId ?? profile),
  );
  const day = worker?.days.find((d) => d.date === selection?.date);
  const selected = day?.periods.find((p) => p.id === selection?.periodId);
  const changeDate = (value: string | null) => {
    if (sundayOf(value ?? today) !== weekStart) setOffset(0);
    close();
    setPicked(value);
  };
  const filter = (key: keyof typeof filters, value: string) => {
    setFilters((prev) => ({
      ...prev,
      ...(key === "center" && { locationId: "" }),
      ...((key === "center" || key === "locationId") && { departmentId: "" }),
      [key]: value,
    }));
    setOffset(0);
  };
  const filtering = !!search || Object.values(filters).some(Boolean);
  const enter = (view: Pane) => {
    close();
    setPane(view);
    window.scrollTo(0, 0);
  };
  const goBack = () => {
    setPane(null);
    window.scrollTo(0, 0);
  };
  const go = (kind: "rest" | "leave" | "overtime", w: ShiftsWorkerView) =>
    enter({
      kind,
      workerId: w.id,
      name: shiftWorkerName(w, language),
      date: day?.date ?? date,
    });
  const loading = (
    <p className="sv-empty" role="status">
      {t("جارٍ تحميل البيانات…", "Loading…", "لوڈ ہو رہا ہے…")}
    </p>
  );
  const rtl = language !== "en";
  if (!user) return null;
  if (pane) {
    const start = sundayOf(pane.date);
    return (
      <Suspense fallback={loading}>
        {pane.kind === "plan" ? (
          <Planner
            initial={{ workerId: pane.workerId, weekStart: start }}
            onReturn={goBack}
          />
        ) : (
          <section className="sv-workspace">
            <div className="sv-tools">
              <button onClick={goBack} className="sv-btn">
                <ArrowRight size={17} />
                {t("العودة لشفتات", "Back to shifts", "واپس")}
              </button>
              <strong>{pane.name}</strong>
              <bdi>{pane.date}</bdi>
            </div>
            {pane.kind === "leave" ? (
              <Leave workerId={pane.workerId} initialDate={pane.date} />
            ) : pane.kind === "rest" ? (
              <Rest workerId={pane.workerId} initialDate={pane.date} />
            ) : (
              <Extra
                initial={{
                  workerId: pane.workerId,
                  fromDate: start,
                  toDate: addCalendarDays(start, 6),
                }}
              />
            )}
          </section>
        )}
      </Suspense>
    );
  }
  const actions: RosterActions | undefined = data
    ? {
        sources: data.sources,
        photos,
        language,
        today,
        now,
        supervisorId: user.id,
        hasDay: (id, d) => tasks.hasDay(id, d),
        openWorker: (w) => {
          setSelection(null);
          setProfile(w.id);
        },
        select: (w, d, id) => {
          setProfile(null);
          setSelection({ workerId: w.id, date: d.date, periodId: id });
        },
      }
    : undefined;
  const canPlan =
    edit &&
    day &&
    (!day.periods.length ||
      (selected ? [selected] : day.periods).some(
        (p) => p.supervisorId === user.id && !p.attendance.checkInUtc,
      ));
  const planNext = () => enter({ kind: "plan", date: next });
  const saturday = addCalendarDays(today, 1) === next;
  const timeLabel = t("آخر تحديث", "Updated", "تازہ کاری");
  const pick = (
    key: "center" | "locationId" | "departmentId",
    title: string,
    opts: ShiftsBoardView["filters"]["centers"],
  ) => (
    <select
      aria-label={title}
      value={filters[key]}
      onChange={(e) => filter(key, e.target.value)}
    >
      <option value="">{title}</option>
      {opts.map((o) => (
        <option value={o.id} key={o.id}>
          {o.name}
        </option>
      ))}
    </select>
  );
  const labelsWeek =
    shiftDateLabel(weekStart, language) +
    " – " +
    shiftDateLabel(dates[6], language, { year: "numeric" });
  const Prev = rtl ? ChevronRight : ChevronLeft,
    Next = rtl ? ChevronLeft : ChevronRight;
  const activeFilters = Object.entries(filters).filter(
    ([key, value]) => value && (!reports || key !== "period"),
  ).length;
  return (
    <div className="sv" dir={rtl ? "rtl" : "ltr"}>
      <header className="sv-head">
        <div>
          <h1>
            {reports
              ? t("التقارير", "Reports", "رپورٹس")
              : t("شفتات", "Shifts", "شفٹیں")}
          </h1>
          <div className="sv-sync">
            <b>{shiftDateLabel(date, language, { weekday: "long" })}</b>
            {data && (
              <span>
                {timeLabel}{" "}
                <bdi>{shiftTimeLabel(data.updatedAtUtc, language)}</bdi>
              </span>
            )}
            <button
              onClick={() => {
                void query.refetch();
                tasks.refresh();
              }}
              disabled={query.isFetching || term !== search.trim()}
              aria-label={t("تحديث", "Refresh", "تازہ کریں")}
            >
              <RefreshCw
                size={14}
                className={query.isFetching ? "animate-spin" : ""}
              />
            </button>
          </div>
        </div>
        {!reports && (
          <div className="sv-tools">
            {edit && (
              <button className="sv-btn sv-next" onClick={planNext}>
                <CalendarPlus size={16} />
                {t(
                  "إعداد الأسبوع القادم",
                  "Plan next week",
                  "اگلے ہفتے کا شیڈول",
                )}
              </button>
            )}
            <SupervisorTasks tasks={tasks} />
          </div>
        )}
      </header>
      {saturday && edit && !reports && (
        <button onClick={planNext} className="sv-notice">
          {t(
            "اليوم السبت، راجع جدول الأسبوع القادم قبل اعتماده.",
            "Saturday · Review next week before approval.",
            "ہفتہ · اگلے ہفتے کا شیڈول چیک کریں۔",
          )}{" "}
          <bdi>{next}</bdi>
        </button>
      )}
      {data && data.totalWorkers > LIMIT && (
        <p className="sv-note">
          {t(
            "الأعداد والتصفية والتصدير تخص الصفحة المعروضة فقط.",
            "Counts, filters and export cover the current page only.",
            "اعداد، فلٹر اور برآمد صرف اسی صفحے کے لیے ہیں۔",
          )}
        </p>
      )}
      {!reports && (
        <div className="sv-stats" aria-label={shiftDateLabel(date, language)}>
          {categories.map((key) => {
            if (
              key === "todo" ? !tasks.sources.active : key !== "all" && !visible
            )
              return null;
            const Icon = icons[key],
              count = rows.filter((r) => r.flags[key]).length;
            const pending = key === "todo" && tasks.loading;
            const missing =
              key === "todo"
                ? tasks.partial
                : key !== "all" &&
                  (data?.sources.policyUnavailable ||
                    data?.sources.biometric === "partial" ||
                    data?.sources.attendance === "unavailable" ||
                    data?.sources.biometric === "unavailable" ||
                    data?.sources.biometric === "not_configured" ||
                    rows.some(r=>r.day?.biometricLinked===false && r.day.periods.length>0));
            return (
              <button
                key={key}
                data-kind={key}
                disabled={!data || pending}
                aria-pressed={category === key}
                onClick={() => setCategory(category === key ? "all" : key)}
              >
                <span>
                  <Icon size={20} />
                </span>
                <span>
                  {labels[key]}
                  <b>
                    {!data || pending ? "…" : missing && !count ? "—" : count}
                    {data && missing && count > 0 ? "*" : ""}
                  </b>
                </span>
              </button>
            );
          })}
        </div>
      )}
      {data &&
        (data.sources.policyUnavailable ||
          [
            data.sources.attendance,
            data.sources.biometric,
            data.sources.overtime,
          ].some((value) => !["ready", "restricted"].includes(value))) && (
          <div className="shifts-page">
            <SourceSummary data={data} language={language} />
          </div>
        )}
      {data && timedOut && (
        <p role="alert" className="sv-notice">
          {t(
            "تأخر التحديث. تظهر آخر بيانات متاحة.",
            "Refresh timed out. Showing last known data.",
            "تازہ کاری میں تاخیر۔ سابقہ ڈیٹا دکھایا گیا ہے۔",
          )}
        </p>
      )}
      <section className="sv-board">
        <div className="sv-control">
          <div className="sv-period">
            <button
              aria-label={t("الأسبوع السابق", "Previous week", "پچھلا ہفتہ")}
              onClick={() => changeDate(addCalendarDays(date, -7))}
            >
              <Prev size={17} />
            </button>
            <label>
              <b>{labelsWeek}</b>
              <input
                type="date"
                aria-label={t("تحديد التاريخ", "Select date", "تاریخ")}
                value={date}
                onChange={(e) => e.target.value && changeDate(e.target.value)}
                onClick={(e) => e.currentTarget.showPicker?.()}
              />
            </label>
            <button
              aria-label={t("الأسبوع التالي", "Next week", "اگلا ہفتہ")}
              onClick={() => changeDate(addCalendarDays(date, 7))}
            >
              <Next size={17} />
            </button>
            {picked && (
              <button className="sv-backtoday" onClick={() => changeDate(null)}>
                {t("اليوم", "Today", "آج")}
              </button>
            )}
          </div>
          <div className="sv-tools">
            <label className="sv-find">
              <Search size={16} />
              <input
                value={search}
                type="search"
                maxLength={100}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={t(
                  "بحث عن عامل أو رقم وظيفي",
                  "Name or employee ID",
                  "نام یا ملازم نمبر",
                )}
              />
            </label>
            <button
              className="sv-btn"
              aria-expanded={showFilters}
              onClick={() => setShowFilters(!showFilters)}
            >
              <SlidersHorizontal size={16} />
              {t("تصفية", "Filters", "فلٹر")}
              {activeFilters || ""}
            </button>
            {!reports && (
              <div className="sv-switch">
                <button aria-pressed={!daily} onClick={() => setDaily(false)}>
                  {t("أسبوعي", "Week", "ہفتہ")}
                </button>
                <button aria-pressed={daily} onClick={() => setDaily(true)}>
                  {t("يومي", "Day", "دن")}
                </button>
              </div>
            )}
          </div>
        </div>
        {showFilters && (
          <div className="sv-filter">
            {pick(
              "center",
              t("كل المراكز", "All centers", "تمام مراکز"),
              catalog.centers,
            )}
            {pick(
              "locationId",
              t("كل المواقع", "All locations", "تمام مقامات"),
              catalog.locations,
            )}
            {pick(
              "departmentId",
              t("كل الأقسام", "All departments", "تمام شعبے"),
              catalog.departments,
            )}
            {!reports && (
              <select
                aria-label={t("الفترة", "Shift", "شفٹ")}
                value={filters.period}
                onChange={(e) => filter("period", e.target.value)}
              >
                <option value="">
                  {t("كل الفترات", "All shifts", "تمام شفٹیں")}
                </option>
                <option value="morning">{t("صباحي", "Morning", "صبح")}</option>
                <option value="evening">{t("مسائي", "Evening", "شام")}</option>
              </select>
            )}
            <button
              className="sv-btn"
              disabled={!filtering && category === "all"}
              onClick={() => {
                setFilters(reset);
                setSearch("");
                setCategory("all");
                setOffset(0);
              }}
            >
              {t("مسح التصفية", "Clear", "صاف کریں")}
            </button>
          </div>
        )}
        {!reports && (
          <div className="sv-guide">
            <span className="morning">{t("صباحي", "Morning", "صبح")}</span>
            <span className="evening">{t("مسائي", "Evening", "شام")}</span>
            <span className="rest">
              {t("راحة أسبوعية", "Weekly rest", "آرام")}
            </span>
            <span className="leave">{t("إجازة", "Leave", "چھٹی")}</span>
            <span className="todo">
              {t("بحاجة لإجراء", "Action", "کارروائی")}
            </span>
            {visible && (
              <div className="sv-key">
                <span>
                  <Coffee size={15} />
                  {t("لم تُسجّل", "No break", "وقفہ نہیں")}
                </span>
                <span>
                  <Coffee size={15} />
                  {t("في استراحة", "On break", "وقفے پر")}
                </span>
                <span>
                  <Coffee size={15} />
                  {t("عاد للعمل", "Returned", "واپس")}
                </span>
                <span>
                  <Coffee size={15} />
                  {t("تجاوز المدة", "Over time", "زائد وقت")}
                </span>
              </div>
            )}
            <details>
              <summary>
                <CircleHelp size={14} />
                {t("الدليل", "Guide", "رہنمائی")}
              </summary>
              <p>
                {t(
                  "الأعداد تخص اليوم المحدد، والمهام تشمل الطلبات المفتوحة في نطاق «مهامي». اضغط اسم العامل لرصيده، والفترة للتفاصيل، ورمز الكوب لسجل الاستراحات. «للانصراف» هو الوقت حتى النهاية المجدولة. عدم وجود بصمة لا يعني الغياب. النجمة تعني أن العدد أولي.",
                  "Counts follow the selected day. Tasks span the queue. Select a name for weekly totals, a shift for details or the cup for break history. Time left ends at the scheduled finish. Missing punches do not imply absence. A star means provisional.",
                  "اعداد منتخب دن اور کام پوری فہرست کے ہیں۔ نام پر ہفتے کا حساب، شفٹ پر تفصیل اور کپ پر وقفے کا ریکارڈ دیکھیں۔ باقی وقت مقررہ اختتام تک ہے۔ اندراج کی کمی کا مطلب غیر حاضری نہیں۔ ستارہ عارضی تعداد ہے۔",
                )}
              </p>
            </details>
          </div>
        )}
        {query.isPending || term !== search.trim() ? (
          loading
        ) : !data || !actions ? (
          <div className="sv-empty" role="alert">
            <p>
              {t(
                "تعذر تحميل الشفتات.",
                "Could not load shifts.",
                "شفٹیں لوڈ نہیں ہو سکیں۔",
              )}
            </p>
            <button className="sv-btn" onClick={() => void query.refetch()}>
              {t("إعادة المحاولة", "Retry", "دوبارہ کوشش")}
            </button>
          </div>
        ) : reports ? (
          <SupervisorReport
            workers={workers}
            actions={actions}
            weekStart={weekStart}
            overtime={overtime}
            canDownload={can("schedule:export") && !timedOut}
          />
        ) : (
          <SupervisorRoster
            workers={workers}
            actions={actions}
            dates={dates}
            selected={date}
            daily={daily}
            pickDay={changeDate}
          />
        )}
        {data && data.totalWorkers > LIMIT && (
          <div className="sv-tools sv-pager">
            <button
              className="sv-btn"
              disabled={!offset}
              onClick={() => setOffset(offset - LIMIT)}
            >
              {t("السابق", "Previous", "پچھلا")}
            </button>
            <bdi>
              {1 + offset} – {offset + data.workers.length} /{" "}
              {data.totalWorkers}
            </bdi>
            <button
              className="sv-btn"
              disabled={offset + LIMIT >= data.totalWorkers}
              onClick={() => setOffset(offset + LIMIT)}
            >
              {t("التالي", "Next", "اگلا")}
            </button>
          </div>
        )}
      </section>
      {actions && worker && profile && (
        <WorkerSummary
          worker={worker}
          actions={actions}
          onClose={close}
          profile={can("workers:read")}
          attendance={visible}
          overtime={overtime}
          onOvertime={() => go("overtime", worker)}
        >
          <SupervisorTaskActions tasks={tasks} workerId={worker.id} />
        </WorkerSummary>
      )}
      {data && actions && worker && day && (
        <div className="shifts-page sv-details">
          <ShiftDetails
            key={worker.id + "-" + day.date}
            worker={worker}
            photo={photos[worker.id]}
            day={day}
            selectedPeriodId={selection?.periodId}
            language={language}
            onClose={close}
            overtimeUnavailable={data.sources.overtime === "unavailable"}
            access={{
              attendance: visible,
              overtime,
              policyReviews: true,
              workers: can("workers:read"),
              leaves: can("leave:read"),
              scheduleEdit: edit,
              correctionSupervisorId:
                visible && can("schedule:update") && day.date <= today
                  ? user.id
                  : undefined,
            }}
            supervisorTools={
              <>
                <ShiftBreaks
                  worker={worker}
                  day={day}
                  sources={data.sources}
                  now={now}
                  language={language}
                />
                <SupervisorTaskActions
                  tasks={tasks}
                  workerId={worker.id}
                  date={day.date}
                />
              </>
            }
            supervisorFooter={
              <>
                {canPlan && (
                  <button
                    className="sp-button sp-button-primary"
                    onClick={() =>
                      enter({
                        kind: "plan",
                        date: day.date,
                        workerId: worker.id,
                      })
                    }
                  >
                    {t("تعديل الجدول", "Edit schedule", "شیڈول بدلیں")}
                  </button>
                )}
                {can("leave:read") && (
                  <button
                    className="sp-button"
                    onClick={() => go("leave", worker)}
                  >
                    {t(
                      "إجازة أو استئذان",
                      "Leave or time off",
                      "چھٹی یا اجازت",
                    )}
                  </button>
                )}
                {can("schedule:update") && day.kind === "weekly_rest" && (
                  <button
                    className="sp-button"
                    onClick={() => go("rest", worker)}
                  >
                    {t("نقل الراحة", "Move rest", "آرام منتقل کریں")}
                  </button>
                )}
                {overtime && (
                  <button
                    className="sp-button"
                    onClick={() => go("overtime", worker)}
                  >
                    {t("الإضافي", "Overtime", "اوور ٹائم")}
                  </button>
                )}
                <button
                  className="sp-button"
                  onClick={() => actions.openWorker(worker)}
                >
                  {t("ملخص العامل", "Worker summary", "کارکن کا خلاصہ")}
                </button>
              </>
            }
          />
        </div>
      )}
    </div>
  );
}
