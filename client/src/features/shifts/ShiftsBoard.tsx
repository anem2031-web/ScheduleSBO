import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Link, useSearch } from "wouter";
import { toast } from "sonner";
import {
  CalendarPlus,
  CalendarDays,
  ChartNoAxesColumn,
  Rows3,
  ChevronLeft,
  ChevronRight,
  ClipboardList,
  Clock3,
  Coffee,
  RefreshCw,
  Search,
  SlidersHorizontal,
  PencilLine,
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
import { shiftEditTarget, type ShiftAccess } from "./shift-access";
import { operationalDate } from "@shared/operational-day";
import { addCalendarDays, sundayOf } from "@shared/weekly-schedule";
import {
  SHIFTS_PAGE_SIZE,
  type ShiftsBoardView,
  type ShiftsWorkerView,
} from "@shared/shifts";
import { ShiftRoster, copyFor, type RosterActions } from "./ShiftRoster";
import { useClosures } from "./EarlyClosure";
import { ShiftReport, WorkerSummary } from "./ShiftSummary";
import { RosterDownload } from "./RosterDownload";
import {
  useSupervisorTasks,
  SupervisorTaskActions,
  SupervisorTasks,
} from "./SupervisorTasks";
import {
  categories,
  summaryRows,
  rosterTotals,
  balanceTime,
  type SummaryFilter,
} from "./roster-model";
import { SourceSummary, useShiftsQuery } from "./ShiftSources";
import {
  shiftDateLabel,
  shiftTimeLabel,
  shiftTone,
  shiftWorkerName,
} from "./shifts-format";
import { ShiftDetails, type ShiftSelection } from "./ShiftDetails";
import { ShiftBreaks } from "./ShiftBreaks";
import { useShiftEditRow } from "./useShiftEditRow";
import { useShiftDrag } from "./useShiftDrag";
import { ShiftQuickEdit } from "./ShiftQuickEdit";
import { ShiftBulkEdit } from "./ShiftBulkEdit";
import { selected, toggleSelected, type BulkSelection } from "./bulk-shift-model";
import {
  canCopyFrom,
  isShiftDrop,
  quickTimeAllowed,
  type QuickRequest,
  type QuickSession,
} from "./quick-shift-model";
import "./shifts.css";
import "./roster.css";
import "./quick-shift.css";
import "./bulk-shift.css";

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
  | { kind: "plan"; date: string; workerId?: number; periodId?: number }
  | {
      kind: "rest" | "leave" | "overtime";
      date: string;
      workerId: number;
      person: Pick<ShiftsWorkerView, "name" | "nameEn" | "nameUr">;
    };

export function ShiftsBoard({ access: baseAccess }: { access: ShiftAccess }) {
  const { edit, supervisor } = baseAccess;
  const limit = SHIFTS_PAGE_SIZE;
  const { user } = useAuth();
  const { language } = useLanguage(),
    t = copyFor(language);
  const route = useSearch();
  const reports =
    baseAccess.attendance && new URLSearchParams(route).get("view") === "reports";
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
  const [detailed, setDetailed] = useState(false);
  const [search, setSearch] = useState("");
  const [term, setTerm] = useState("");
  const boardRef = useRef<HTMLElement>(null);
  const [page, setPage] = useState({ language, offset: 0 });
  const offset = page.language === language ? page.offset : 0;
  const setOffset = useCallback(
    (offset: number) => setPage({ language, offset }),
    [language],
  );
  const [filters, setFilters] = useState(reset);
  const [showFilters, setShowFilters] = useState(false);
  const [category, setCategory] = useState<SummaryFilter>("all");
  const [selection, setSelection] = useState<ShiftSelection | null>(null);
  const [profile, setProfile] = useState<number | null>(null);
  const [pane, setPane] = useState<Pane | null>(null);
  const [quick, setQuick] = useState<QuickSession | null>(null);
  const [bulk,setBulk] = useState<BulkSelection | null>(null);
  const [bulkCount,setBulkCount] = useState(0);
  useEffect(()=>{
    setBulk(null);
    setBulkCount(0);
  },[weekStart, user?.id, reports, filters, category, term, pane]);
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
    if (page.language !== language) setOffset(0);
  }, [language, page.language, setOffset]);
  useEffect(() => {
    if (search.trim() === term) return;
    const timer = window.setTimeout(() => {
      setTerm(search.trim());
      setOffset(0);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [search, term, setOffset]);
  useEffect(() => {
    setCategory("all");
    close();
    setPane(null);
  }, [route, close]);
  const input = {
    weekStart,
    language,
    offset,
    limit,
    search: term || undefined,
    center: filters.center || undefined,
    locationId: Number(filters.locationId) || undefined,
    departmentId: Number(filters.departmentId) || undefined,
  };
  const lockedDay =
    pane?.kind === "plan" && pane.workerId != null
      ? { workerId: pane.workerId, date: pane.date, periodId: pane.periodId }
      : undefined;
  const {
    query,
    data: response,
    timedOut,
  } = useShiftsQuery(
    input,
    !pane || !!lockedDay,
    !!lockedDay || !!selection || !!quick || !!bulkCount,
  );
  const data = term === search.trim() ? response : undefined;
  const access: ShiftAccess = {
    ...baseAccess, temporaryPunchEdit: supervisor && weekStart <= sundayOf(today) &&
      data?.weekStart === weekStart && !!data.temporaryPunchEdit,
  };
  const photos = useWorkerPhotos(user, data?.workers);
  const closures = useClosures(weekStart,access.update && !reports,filters.center,language,()=>{
    void query.refetch();
    tasks.refresh();
  });
  useEffect(() => {
    if (!data) return;
    setCatalog(data.filters);
    if (offset && offset >= data.totalWorkers) setOffset(0);
  }, [data, offset, setOffset]);
  const tasks = useSupervisorTasks(
    supervisor && !pane && (!reports || !!profile || !!selection),
    weekStart,
  );
  const visible =
    access.attendance && data?.sources.attendance !== "restricted";
  const overtime = access.overtime && data?.sources.overtime !== "restricted";

  const labels = {
    all: supervisor && data && data.totalWorkers > limit
      ? t("عمال الصفحة", "On this page", "اس صفحے پر")
      : t("كل العمال", "All workers", "تمام ملازمین"),
    present: t("سجّل حضورًا", "Attendance logged", "حاضری درج"),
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
  const totals =
    !reports && workers.length
      ? rosterTotals(workers, daily ? date : undefined)
      : undefined;
  const canBulk = access.update && !reports && !pane;
  const pageOnly = category !== "all" || !!filters.period;
  const count = !bulk ? 0 : bulk.all ? Math.max(0,(data?.totalWorkers ?? 0)-bulk.ids.size) : bulk.ids.size;
  const allChecked = bulk && (pageOnly
    ? !!workers.length && workers.every(w=>selected(bulk,w.id))
    : count>0 && count===data?.totalWorkers);
  const toggleBulkWorker = (id:number) => setBulk(prev=>prev && toggleSelected(prev,id));
  const rowEditing = !bulk && edit && !data?.sources.pending && !reports && (!pane || !!lockedDay);
  const { editWorkerId, toggleWorker, clear } = useShiftEditRow({
    userId: user?.id,
    weekStart,
    enabled: rowEditing,
    workers: data && workers,
  });
  const beginQuick = (request: QuickRequest) => {
    if (
      quick ||
      !rowEditing ||
      request.workerId !== editWorkerId ||
      !dates.includes(request.targetDate)
    )
      return;
    const worker = workers.find((w) => w.id === request.workerId);
    // Normalize both drag directions to work -> rest. Zero denotes the rest tile.
    if (request.mode === "copy" && request.periodId === 0) {
      const rest = worker?.days.find(d => d.date === request.sourceDate);
      const work = worker?.days.find(d => d.date === request.targetDate);
      if (rest?.kind !== "weekly_rest" || rest.periods.length || work?.kind !== "work" || !work.periods.length) {
        toast.info(t("اختر يوم عمل للتبديل مع الراحة", "Drop on a workday", "کام کا دن منتخب کریں"));
        return;
      }
      request = { ...request, periodId: work.periods[0].id, sourceDate: work.date, targetDate: rest.date };
    }
    const day = worker?.days.find((d) => d.date === request.sourceDate);
    const period = day?.periods.find((p) => p.id === request.periodId);
    if (!worker || !day || !period || !canCopyFrom(access, period)) return;
    if (
      request.mode === "edit" &&
      !quickTimeAllowed(access, day, period, today)
    )
      return;
    setQuick({ worker, period, request });
  };
  const drag = useShiftDrag({
    workerId: editWorkerId,
    weekStart,
    enabled: rowEditing && !daily && !pane && !selection && !profile && !quick,
    onDrop: beginQuick,
    onInvalid: () =>
      toast.info(
        t(
          "اسحب داخل صف العامل المحدد فقط",
          "Drop within the selected worker’s row",
          "صرف منتخب ملازم کی قطار میں چھوڑیں",
        ),
      ),
  });
  const worker = data?.workers.find(
    (w) => w.id === (selection?.workerId ?? profile),
  );
  const selectedForEdit = rowEditing && !!worker && worker.id === editWorkerId;
  const readOnly = edit && !selectedForEdit;
  const day = worker?.days.find((d) => d.date === selection?.date);
  const target = shiftEditTarget(
    access,
    selectedForEdit,
    day,
    selection?.periodId,
  );
  const changeDate = (value: string | null) => {
    if (sundayOf(value ?? today) !== weekStart) setOffset(0);
    close();
    setPicked(value);
  };
  const changePage = (start: number) => {
    close();
    clear();
    setOffset(start);
    boardRef.current?.scrollIntoView({ block: "start" });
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
    if (view.workerId != null && (readOnly || view.workerId !== worker?.id))
      return;
    close();
    setPane(view);
    if (view.kind !== "plan" || !view.workerId) window.scrollTo(0, 0);
  };
  const goBack = () => {
    setPane(null);
    window.scrollTo(0, 0);
  };
  const go = (kind: "rest" | "leave" | "overtime", w: ShiftsWorkerView) =>
    enter({
      kind,
      workerId: w.id,
      person: { name: w.name, nameEn: w.nameEn, nameUr: w.nameUr },
      date: day?.date ?? date,
    });
  const loading = (
    <p className="sv-empty" role="status">
      {t("جارٍ تحميل البيانات…", "Loading…", "لوڈ ہو رہا ہے…")}
    </p>
  );
  const rtl = language !== "en";
  if (!user) return null;
  if (pane && !lockedDay) {
    const start = sundayOf(pane.date);
    return (
      <Suspense fallback={loading}>
        {pane.kind === "plan" ? (
          <Planner
            key={[pane.workerId, pane.date, pane.periodId].join("-")}
            initial={{
              workerId: pane.workerId,
              weekStart: start,
              // A planning center is a destination, not a roster location filter.
              ...(supervisor && !pane.workerId && {
                search,
                offset: filters.center || filters.departmentId || filters.locationId ||
                  search.trim() !== term ? 0 : offset,
              }),
            }}
            onReturn={(plannedWeek = start, pageOffset) => {
              changeDate(plannedWeek);
              setDaily(false);
              if (pageOffset != null && supervisor && !filters.center && !filters.departmentId && !filters.locationId)
                setOffset(pageOffset);
              goBack();
            }}
          />
        ) : (
          <section className="sv-workspace">
            <div className="sv-tools">
              <button onClick={goBack} className="sv-btn">
                <ArrowRight size={17} />
                {t("العودة لشفتات", "Back to shifts", "واپس")}
              </button>
              <strong>{shiftWorkerName(pane.person, language)}</strong>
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
        closures,
        sources: data.sources,
        photos,
        language,
        today,
        now,
        supervisorId: access.supervisorId,
        detailed,
        attendance: visible,
        editWorkerId,
        bulk: canBulk && bulk ? {checked:id=>selected(bulk,id),toggle:toggleBulkWorker} : undefined,
        quick:
          rowEditing && editWorkerId !== null
            ? { ...drag, access, open: beginQuick }
            : undefined,
        toggleWorker: rowEditing ? toggleWorker : undefined,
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
  const openEditor =
    target && worker
      ? () => enter({ kind: "plan", workerId: worker.id, ...target })
      : undefined;
  const planningWeek = weekStart > next ? weekStart : next;
  const planNext = () => enter({ kind: "plan", date: planningWeek });
  const saturday = addCalendarDays(today, 1) === next;
  const weeklyTitle = t("الجدول الأسبوعي", "Weekly schedule", "ہفتہ وار شیڈول");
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
    <>
      <div
        className="sv"
        inert={!!lockedDay || (!!quick && isShiftDrop(quick.request))}
        dir={rtl ? "rtl" : "ltr"}
      >
        <header className="sv-head">
          <div>
            <h1>
              {reports
                ? t("التقارير", "Reports", "رپورٹس")
                : t("شفتات", "Shifts", "شفٹیں")}
            </h1>
            <div className="sv-sync">
              <b>{shiftDateLabel(date, language, { weekday: "long" })}</b>
              {data && !data.sources.pending && (
                <span>
                  {data.sources.checkedAtUtc
                    ? t("آخر مزامنة للبصمة", "Last clock sync", "آخری حاضری ہم وقت سازی")
                    : timeLabel}{" "}
                  <bdi>{shiftTimeLabel(data.sources.checkedAtUtc ?? data.updatedAtUtc, language)}</bdi>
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
          <div className="sv-tools">
            {!supervisor && visible && (
              <Link
                href={reports ? "/shifts" : "/shifts?view=reports"}
                className="sv-btn"
              >
                {reports ? (
                  <ArrowRight size={16} />
                ) : (
                  <ChartNoAxesColumn size={16} />
                )}
                {reports
                  ? t("العودة لشفتات", "Back to shifts", "واپس")
                  : t("التقارير", "Reports", "رپورٹس")}
              </Link>
            )}
            {!supervisor && !reports && (
              <Link
                className="sv-btn sv-next"
                title={weeklyTitle}
                aria-label={weeklyTitle}
                href={`/schedules?weekStart=${weekStart}`}
              >
                <CalendarDays size={16} />
                {weeklyTitle}
              </Link>
            )}
            {supervisor && !reports && edit && weekStart === sundayOf(today) && (
              <button className="sv-btn" onClick={() => enter({ kind: "plan", date: weekStart })}>
                <CalendarDays size={16} />
                {t("جدول هذا الأسبوع", "This week's schedule", "اس ہفتے کا شیڈول")}
              </button>
            )}
            {supervisor && !reports && access.exportRoster && (
              <RosterDownload weekStart={weekStart} />
            )}
            {supervisor && !reports && edit && (
              <button className="sv-btn sv-next" onClick={planNext}>
                <CalendarPlus size={16} />
                {planningWeek > next ? t("إعداد الأسبوع المعروض", "Plan displayed week", "منتخب ہفتے کا شیڈول") : t(
                  "إعداد الأسبوع القادم",
                  "Plan next week",
                  "اگلے ہفتے کا شیڈول",
                )}
              </button>
            )}
            {tasks.sources.active && !reports && (
              <SupervisorTasks tasks={tasks} />
            )}
          </div>
        </header>
        {supervisor && saturday && edit && !reports && (
          <button onClick={planNext} className="sv-notice">
            {t(
              "اليوم السبت، راجع جدول الأسبوع القادم قبل اعتماده.",
              "Saturday · Review next week before approval.",
              "ہفتہ · اگلے ہفتے کا شیڈول چیک کریں۔",
            )}{" "}
            <bdi>{next}</bdi>
          </button>
        )}
        {data && data.totalWorkers > limit && (
          <p className="sv-note">
            {reports
              ? t(
                  "التصدير يشمل الصفحة الحالية فقط.",
                  "Export covers only this page.",
                  "صرف موجودہ صفحہ برآمد ہوگا۔",
                )
              : t(
                  "الأعداد وتصفية الحالة والفترة تخص الصفحة الحالية. البحث بالاسم أو الرقم يشمل جميع الصفحات.",
                  "Counts, status and shift filters apply to this page. Search by name or ID covers all pages.",
                  "اعداد، حالت اور شفٹ کے فلٹر اسی صفحے کے لیے ہیں۔ نام یا نمبر سے تلاش تمام صفحات پر ہوتی ہے۔",
                )}
            {supervisor && !reports && visible && (
              <Link className="ms-2 font-semibold underline underline-offset-4" href={`/dashboard?view=daily&date=${date}`}>
                {t("ملخص الفريق لهذا اليوم", "Team overview for this day", "اس دن کی ٹیم کا خلاصہ")}
              </Link>
            )}
          </p>
        )}
        {!reports && (
          <div className="sv-stats" aria-label={shiftDateLabel(date, language)}>
            {categories.map((key) => {
              if (
                key === "todo"
                  ? !tasks.sources.active
                  : key !== "all" && !visible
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
                      rows.some(
                        (r) =>
                          r.day?.biometricLinked === false &&
                          r.day.periods.length > 0,
                      ));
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
        <section className="sv-board" ref={boardRef}>
          <div className={canBulk ? "sv-control sv-with-bulk" : "sv-control"}>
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
                <button
                  className="sv-backtoday"
                  onClick={() => changeDate(null)}
                >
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
              {canBulk && <button type="button" className="sv-btn sv-bulk-btn"
                aria-pressed={!!bulk}
                aria-label={bulk ? t(`تعديل المحددين (${count})`,`Edit selected (${count})`,`منتخب میں ترمیم (${count})`) : t("تعديل جماعي","Bulk edit","اجتماعی ترمیم")}
                title={bulk ? t("تعديل المحددين","Edit selected","منتخب میں ترمیم") : t("تعديل جماعي","Bulk edit","اجتماعی ترمیم")}
                disabled={!data || data.weekStart!==weekStart || !!data.sources.pending || (!!bulk && !count)}
                onClick={()=>{
                  if (bulk) setBulkCount(count);
                  else { clear(); close(); setBulk({all:false,ids:new Set()}); }
                }}>
                <PencilLine size={16}/>
                <span>{bulk ? t("تعديل المحددين","Edit selected","منتخب میں ترمیم") : t("تعديل جماعي","Bulk edit","اجتماعی ترمیم")}</span>
                {!!bulk && <b>({count})</b>}
              </button>}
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
                  <option value="morning">
                    {t("صباحي", "Morning", "صبح")}
                  </option>
                  <option value="evening">
                    {t("مسائي", "Evening", "شام")}
                  </option>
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
          {canBulk && bulk && <div className="sv-bulk-bar">
            <label><input type="checkbox" checked={!!allChecked} disabled={!data || !workers.length}
              onChange={()=>{
                if (!pageOnly) setBulk({all:!allChecked,ids:new Set()});
                else {
                  const ids = new Set(bulk.ids);
                  for (const w of workers) if (allChecked) ids.delete(w.id); else ids.add(w.id);
                  setBulk({all:false,ids});
                }
              }}/>
              {pageOnly ? t("تحديد المعروض","Select visible","ظاہر ملازمین منتخب کریں")
                : t("تحديد الكل عبر الصفحات","Select all pages","تمام صفحات منتخب کریں")}
              {" "}({pageOnly ? workers.length : data?.totalWorkers ?? "…"})
            </label>
            <button type="button" onClick={()=>setBulk(null)}>{t("إلغاء","Cancel","منسوخ")}</button>
          </div>}
          {!reports && (
            <div className="sv-guide">
              <span className="morning">{t("صباحي", "Morning", "صبح")}</span>
              <span className="evening">{t("مسائي", "Evening", "شام")}</span>
              <span className="rest">
                {t("راحة أسبوعية", "Weekly rest", "آرام")}
              </span>
              <span className="leave">{t("إجازة", "Leave", "چھٹی")}</span>
              {tasks.sources.active && (
                <span className="todo">
                  {t("بحاجة لإجراء", "Action", "کارروائی")}
                </span>
              )}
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
              <button
                className="sv-detail-switch"
                type="button"
                aria-pressed={detailed}
                onClick={() => setDetailed((v) => !v)}
              >
                <Rows3 size={14} />
                {t("تفاصيل الفترات", "Shift details", "شفٹ کی تفصیلات")}
              </button>
              <details>
                <summary>
                  <CircleHelp size={14} />
                  {t("الدليل", "Guide", "رہنمائی")}
                </summary>
                <div className="sv-guide-copy">
                  {edit && (
                    <p>
                      {t(
                        "اضغط على اسم العامل أو صورته لتحديد صفّه للتعديل. اضغط مجددًا لإلغاء التحديد، واضغط على الرصيد لفتح الملخص.",
                        "Select the name or photo to edit a row. Select it again to clear it. Open the balance for the worker summary.",
                        "ترمیم کے لیے نام یا تصویر منتخب کریں۔ دوبارہ دبانے سے انتخاب ہٹ جائے گا۔ خلاصے کے لیے بیلنس دبائیں۔",
                      )}
                    </p>
                  )}
                  <p>
                    {t(
                      "الأعداد تخص اليوم المحدد. اضغط الفترة للتفاصيل ورمز الكوب لسجل الاستراحات. عدم وجود بصمة لا يعني الغياب. النجمة تعني أن العدد أولي.",
                      "Counts follow the selected day. Select a shift for details or the cup for break history. Missing punches do not imply absence. A star means provisional.",
                      "اعداد منتخب دن کے ہیں۔ شفٹ پر تفصیل اور کپ پر وقفے کا ریکارڈ دیکھیں۔ اندراج کی کمی کا مطلب غیر حاضری نہیں۔ ستارہ عارضی تعداد ہے۔",
                    )}
                  </p>
                  {tasks.sources.active && (
                    <p>
                      {t(
                        "تشمل المهام جميع الطلبات المفتوحة ضمن «مهامي».",
                        "Tasks include all open requests in My tasks.",
                        "کاموں میں میری فہرست کی تمام کھلی درخواستیں شامل ہیں۔",
                      )}
                    </p>
                  )}
                </div>
              </details>
            </div>
          )}
          {data?.sources.pending && (
            <p className="sv-note" role="status">
              {t("جارٍ تحديث الحضور والأرصدة…", "Updating attendance and balances…", "حاضری اور بقایا اوقات تازہ ہو رہے ہیں…")}
            </p>
          )}
          {(!data && query.isPending) || term !== search.trim() ? (
            loading
          ) : !data || !actions ? (
            <div className="sv-empty" role="alert">
              <p>
                {timedOut
                  ? t(
                      "تأخر تحميل الشفتات. تحقّق من الاتصال وأعد المحاولة.",
                      "Loading shifts timed out. Check your connection and retry.",
                      "شفٹیں لوڈ ہونے میں تاخیر ہوئی۔ کنکشن چیک کریں اور دوبارہ کوشش کریں۔",
                    )
                  : t(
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
            <ShiftReport
              showRelatedLinks={!supervisor}
              workers={workers}
              actions={actions}
              weekStart={weekStart}
              overtime={overtime}
              canDownload={access.exportReport && visible && !timedOut}
            />
          ) : (
            <ShiftRoster
              key={offset}
              workers={workers}
              actions={actions}
              dates={dates}
              selected={date}
              daily={daily}
              pickDay={changeDate}
            />
          )}
          {totals && (
            <div className="sv-totals">
              <span>
                {t("المعروض", "Shown", "دکھائے گئے")}{" "}
                <bdi>{workers.length}</bdi>
              </span>
              <span>
                {t("الدوام المخطط", "Planned hours", "مقررہ وقت")}{" "}
                <bdi>{balanceTime(totals.planned)}</bdi>
              </span>
              {visible && (
                <span>
                  {t("حضور مسجل", "Recorded hours", "درج شدہ حاضری")}{" "}
                  <bdi>{balanceTime(totals.recorded)}</bdi>
                </span>
              )}
              <small>
                {t(
                  "بتوقيت الرياض · الفرق عن ساعات البطاقة اليومية بالساعات · زيادة (+) أو نقص (−)",
                  "Riyadh time · Planned hours above (+) or below (−) the daily target",
                  "ریاض کا وقت · روزانہ ہدف سے زیادہ (+) یا کم (−) گھنٹے",
                )}
              </small>
            </div>
          )}
          {data && data.totalWorkers > limit && (
            <div className="sv-tools sv-pager">
              <button
                className="sv-btn"
                disabled={!offset}
                onClick={() => changePage(offset - limit)}
              >
                {t("السابق", "Previous", "پچھلا")}
              </button>
              <bdi dir="ltr" aria-live="polite">
                {1 + offset} – {offset + data.workers.length} /{" "}
                {data.totalWorkers}
              </bdi>
              <button
                className="sv-btn"
                disabled={offset + limit >= data.totalWorkers}
                onClick={() => changePage(offset + limit)}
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
            profile={!readOnly && access.workers}
            attendance={visible}
            overtime={overtime}
            onOvertime={readOnly ? undefined : () => go("overtime", worker)}
          >
            {tasks.sources.active && !readOnly && (
              <SupervisorTaskActions tasks={tasks} workerId={worker.id} />
            )}
          </WorkerSummary>
        )}
        {data && actions && worker && day && (
          <div className="shifts-page sv-details">
            <ShiftDetails
              key={worker.id + "-" + day.date}
              worker={worker}
              photo={photos[worker.id]}
              day={day}
              selectedPeriodId={selection?.periodId ?? target?.periodId}
              onEditDay={openEditor}
              readOnly={readOnly}
              language={language}
              onClose={close}
              overtimeUnavailable={data.sources.overtime === "unavailable"}
              access={{
                attendance: visible,
                overtime,
                policyReviews: access.policyReviews,
                workers: access.workers,
                leaves: access.leaves,
                scheduleEdit: selectedForEdit,
                temporaryPunchEdit: access.temporaryPunchEdit,
                correctionSupervisorId:
                  selectedForEdit &&
                  visible &&
                  access.update &&
                  day.date <= today
                    ? access.supervisorId
                    : undefined,
              }}
              dayTools={
                <>
                  {visible && (
                    <ShiftBreaks
                      worker={worker}
                      day={day}
                      sources={data.sources}
                      now={now}
                      language={language}
                    />
                  )}
                  {tasks.sources.active && !readOnly && (
                    <SupervisorTaskActions
                      tasks={tasks}
                      workerId={worker.id}
                      date={day.date}
                    />
                  )}
                </>
              }
              supervisorActions={
                supervisor ? (
                  <>
                    {!readOnly && access.leaves && (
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
                    {selectedForEdit &&
                      access.update &&
                      day.kind === "weekly_rest" && (
                        <button
                          className="sp-button"
                          onClick={() => go("rest", worker)}
                        >
                          {t("نقل الراحة", "Move rest", "آرام منتقل کریں")}
                        </button>
                      )}
                    {!readOnly && overtime && (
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
                ) : undefined
              }
            />
          </div>
        )}
      </div>
      {canBulk && bulk && bulkCount>0 && <ShiftBulkEdit
        initialDay={daily ? date : undefined}
        dates={dates} today={today} language={language} supervisorId={access.supervisorId}
        selection={bulk} scope={filters} search={term} count={bulkCount}
        close={saved=>{setBulkCount(0);if(saved)setBulk(null);}}/>}
      {quick && (
        <ShiftQuickEdit
          session={quick}
          access={access}
          today={today}
          language={language}
          active={
            editWorkerId === quick.worker.id &&
            dates.includes(quick.request.sourceDate)
          }
          onClose={() => setQuick(null)}
        />
      )}
      {lockedDay && (
        <Suspense fallback={<div className="sp-editor-loading">{loading}</div>}>
          <Planner
            key={[lockedDay.workerId, lockedDay.date, lockedDay.periodId].join(
              "-",
            )}
            initial={{
              workerId: lockedDay.workerId,
              weekStart: sundayOf(lockedDay.date),
            }}
            lockedDay={lockedDay}
            onReturn={() => setPane(null)}
          />
        </Suspense>
      )}
    </>
  );
}
