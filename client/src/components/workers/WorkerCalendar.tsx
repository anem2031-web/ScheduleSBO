import { useEffect, useMemo, useState } from "react";
import { useLocation } from "wouter";
import { skipToken } from "@tanstack/react-query";
import { CalendarDays, ChevronLeft, ChevronRight, Search } from "lucide-react";
import { useAuth } from "@/_core/hooks/useAuth";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useLanguage } from "@/lib/i18n";
import { localizedName } from "@/lib/localized-data";
import { riyadhDateKey } from "@/lib/operational-date";
import { trpc } from "@/lib/trpc";
import { byWorkDate, workerMonth } from "@/lib/worker-month";
import { permits } from "@shared/access-control";
import { normalizeDigits } from "@shared/display-format";
import { navigationForUser } from "@shared/navigation";
import "./worker-calendar.css";

type Translate = (ar: string, en: string, ur: string) => string;
export type WorkerHeading = { name: string; number: string; department: string; job: string };
type Props = {
  workerId: number;
  worker: WorkerHeading;
  date: string;
  selectDate: (key: string) => void;
  totals?: { required: string; scheduled: string; actual: string };
  dayNote?: string;
  onProfile: () => void;
};

function initials(name: string) {
  return name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0])
    .join(" ")
    .toUpperCase();
}

function WorkerList({ id, text }: { id: number; text: Translate }) {
  const { language } = useLanguage();
  const [, navigate] = useLocation();
  const [term, setTerm] = useState("");
  const [filter, setFilter] = useState({ search: "", page: 1 });
  useEffect(() => {
    const timer = window.setTimeout(() => setFilter({ search: term.trim(), page: 1 }), 250);
    return () => window.clearTimeout(timer);
  }, [term]);
  const query = trpc.workers.list.useQuery({
    search: filter.search || undefined,
    isActive: true,
    page: filter.page,
    pageSize: 5,
  });
  const pages = query.data?.totalPages ?? 0;
  const changePage = (step: number) => setFilter((prev) => ({ ...prev, page: prev.page + step }));
  const label = text("بحث عن عامل", "Find a worker", "کارکن تلاش کریں");
  return (
    <aside className="worker-picker" aria-label={label}>
      <label>
        <Search size={17} />
        <Input
          type="search"
          value={term}
          aria-label={label}
          placeholder={label}
          onChange={(e) => setTerm(e.target.value)}
          maxLength={100}
        />
      </label>
      {query.isError && <p role="alert">{query.error.message}</p>}
      {query.isLoading && <p role="status">{text("جارٍ التحميل…", "Loading…", "لوڈ ہو رہا ہے…")}</p>}
      {query.data?.items.length === 0 && (
        <p>{text("لا توجد نتائج", "No results", "کوئی نتیجہ نہیں")}</p>
      )}
      {query.data?.items.map((item) => {
        const name = normalizeDigits(localizedName(item, language));
        return (
          <button
            key={item.id}
            aria-current={item.id === id ? "page" : undefined}
            onClick={() => navigate(`/workers/${item.id}`)}
          >
            <span className="worker-monogram" aria-hidden>
              {initials(name)}
            </span>
            <span>
              {name}
              <small dir="ltr">#{normalizeDigits(item.employeeId)}</small>
            </span>
          </button>
        );
      })}
      {pages > 1 && (
        <div className="wc-pager">
          <Button
            variant="outline"
            size="icon"
            aria-label={text("الصفحة السابقة", "Previous page", "پچھلا صفحہ")}
            disabled={filter.page <= 1}
            onClick={() => changePage(-1)}
          >
            <ChevronLeft />
          </Button>
          <span dir="ltr">
            {filter.page} / {pages}
          </span>
          <Button
            variant="outline"
            size="icon"
            aria-label={text("الصفحة التالية", "Next page", "اگلا صفحہ")}
            disabled={filter.page >= pages}
            onClick={() => changePage(1)}
          >
            <ChevronRight />
          </Button>
        </div>
      )}
    </aside>
  );
}

export function WorkerCalendar({
  workerId,
  worker,
  date,
  selectDate,
  totals,
  dayNote,
  onProfile,
}: Props) {
  const { language } = useLanguage();
  const { user } = useAuth();
  const text: Translate = (ar, en, ur) => ({ ar, en, ur })[language];
  const canBrowse = user && navigationForUser(user).some((item) => item.key === "workers");
  const canRead = (code: string) => user?.role === "admin" || permits(user?.permissions ?? [], code);
  const month = workerMonth(date);
  const assignments = trpc.schedules.listAssignments.useQuery(
    month && canRead("schedule:read") ? { workerId } : skipToken,
  );
  const absences = trpc.leaves.list.useQuery(
    month && canRead("leave:read")
      ? {
          workerId,
          fromDate: month.fromDate,
          toDate: month.toDate,
        }
      : skipToken,
  );
  const monthKey = date.slice(0, 7);
  const periods = useMemo(
    () => byWorkDate(assignments.data ?? [], monthKey),
    [assignments.data, monthKey],
  );
  if (!month) return null;
  const leaveLabels: Record<string, string> = {
    annual: text("إجازة سنوية", "Annual leave", "سالانہ چھٹی"),
    sick: text("إجازة مرضية", "Sick leave", "بیماری کی چھٹی"),
    emergency: text("إجازة طارئة", "Emergency leave", "ہنگامی چھٹی"),
    permission: text("استئذان", "Permission", "اجازت"),
  };
  const compactLabels: Record<string, string> = {
    annual: "Leave",
    sick: "Sick",
    emergency: "Leave",
    permission: "Away",
    rest: "Off",
  };
  const noteFor = (key: string) => {
    const kind = absences.data?.items.find(
      (row) =>
        row.status === "approved" &&
        row.workerId === workerId &&
        row.startDate <= key &&
        row.endDate >= key,
    )?.leaveKind;
    if (kind && leaveLabels[kind]) return { kind, label: leaveLabels[kind] };
    if (key === date && dayNote) return { kind: "rest", label: dayNote };
  };
  const times = (key: string) =>
    (periods.get(key) ?? []).map(
      (p) =>
        p.startTime.slice(0, 5) + " – " + p.endTime.slice(0, 5) + (p.crossesMidnight ? " (+1)" : ""),
    );
  const selectedPeriods = times(date);
  const today = riyadhDateKey();
  const locale = language + "-u-ca-gregory-nu-latn";
  const format = (d: Date, options: Intl.DateTimeFormatOptions) =>
    d.toLocaleDateString(locale, { ...options, timeZone: "UTC" });
  const dir = language === "en" ? "ltr" : "rtl";
  return (
    <section
      className="worker-month"
      data-list={!!canBrowse}
      dir={dir}
      aria-label={text("تقويم العامل", "Worker calendar", "کارکن کا کیلنڈر")}
    >
      {canBrowse && <WorkerList id={workerId} text={text} />}
      <div className="wc-main">
        <div className="wc-top">
          <h2 aria-live="polite">{format(month.first, { month: "long", year: "numeric" })}</h2>
          <div className="wc-pager">
            <Button
              size="icon"
              variant="outline"
              aria-label={text("الشهر السابق", "Previous month", "پچھلا مہینہ")}
              disabled={!month.previous}
              onClick={() => month.previous && selectDate(month.previous)}
            >
              <ChevronLeft />
            </Button>
            <Button size="sm" variant="outline" onClick={() => selectDate(today)}>
              {text("اليوم", "Today", "آج")}
            </Button>
            <Button
              size="icon"
              variant="outline"
              aria-label={text("الشهر التالي", "Next month", "اگلا مہینہ")}
              disabled={!month.next}
              onClick={() => month.next && selectDate(month.next)}
            >
              <ChevronRight />
            </Button>
          </div>
        </div>
        {totals && (
          <dl className="wc-totals">
            <div>
              <dt>{text("المطلوب", "Required", "مطلوب")}</dt>
              <dd>{totals.required}</dd>
            </div>
            <div>
              <dt>{text("المخطط", "Planned", "منصوبہ بند")}</dt>
              <dd>{totals.scheduled}</dd>
            </div>
            <div>
              <dt>{text("الحضور المسجل", "Recorded", "درج شدہ")}</dt>
              <dd>{totals.actual}</dd>
            </div>
          </dl>
        )}
        <div className="wc-grid">
          {Array.from({ length: 7 }, (_, i) => (
            <span key={i}>{format(new Date(Date.UTC(2023, 0, i + 1)), { weekday: "short" })}</span>
          ))}
          {month.cells.map((key, i) => {
            if (!key) return <i key={i} aria-hidden />;
            const slots = times(key);
            const note = noteFor(key);
            const compactNote = note && language === "en" ? compactLabels[note.kind] : note?.label;
            const description = [key, note?.label, ...slots].filter(Boolean).join(" · ");
            return (
              <button
                key={key}
                title={description}
                data-date={key}
                aria-label={description}
                data-note={note?.kind}
                aria-pressed={date === key}
                aria-current={key === today ? "date" : undefined}
                onClick={() => selectDate(key)}
              >
                <b>{Number(key.slice(-2))}</b>
                {note ? (
                  <small>
                    <span className="wc-note">{note.label}</span>
                    <span className="wc-note-compact">{compactNote}</span>
                  </small>
                ) : (
                  slots.length > 0 && (
                    <small dir="ltr">
                      {slots[0].slice(0, 5)}
                      {slots.length > 1 && ` +${slots.length - 1}`}
                    </small>
                  )
                )}
              </button>
            );
          })}
        </div>
        {(assignments.isError || absences.isError) && (
          <p className="text-sm text-destructive" role="alert">
            {assignments.error?.message ?? absences.error?.message}
          </p>
        )}
        <div className="wc-selected" aria-live="polite">
          <CalendarDays size={18} />
          <strong>{format(month.selected, { weekday: "long", day: "numeric", month: "short" })}</strong>
          {noteFor(date)?.label}
          {selectedPeriods.map((range, i) => (
            <span dir="ltr" key={i}>
              {range}
            </span>
          ))}
        </div>
      </div>
      <aside className="wc-profile">
        <div className="wc-cover" aria-hidden />
        <span className="worker-monogram" aria-hidden>
          {initials(worker.name)}
        </span>
        <h3>{worker.name}</h3>
        <p>{worker.job}</p>
        <dl>
          <dt>{text("الرقم الوظيفي", "Employee ID", "ملازم نمبر")}</dt>
          <dd>{worker.number}</dd>
          <dt>{text("القسم", "Department", "شعبہ")}</dt>
          <dd>{worker.department}</dd>
        </dl>
        <Button variant="outline" onClick={onProfile}>
          {text("بيانات العامل", "Worker details", "کارکن کی تفصیلات")}
        </Button>
      </aside>
    </section>
  );
}
