import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Link } from "wouter";
import { useIsMutating, useQuery } from "@tanstack/react-query";
import { getQueryKey } from "@trpc/react-query";
import {
  ArrowLeft,
  CheckCheck,
  ChevronRight,
  ClipboardList,
  ListChecks,
  RefreshCw,
  X,
} from "lucide-react";
import { useAuth } from "@/_core/hooks/useAuth";
import { overtimeRows } from "@/components/overtime/overtime-model";
import { reviewKindLabel } from "@/components/policies/policy-ui";
import { useLanguage, type Language } from "@/lib/i18n";
import { trpc } from "@/lib/trpc";
import { addCalendarDays, sundayOf } from "@shared/weekly-schedule";
import { operationalDate } from "@shared/operational-day";
import { permits } from "@shared/access-control";
import { shiftDateLabel, shiftText } from "./shifts-format";
import { requestShifts } from "./shifts-request";
import {
  buildTasks,
  taskSources,
  taskWindow,
  tasksInWeek,
  type SupervisorTask,
} from "./supervisor-tasks-model";
import { SupervisorTaskForm } from "./SupervisorTaskForms";
import "./supervisor-tasks.css";

const options = {
  networkMode: "always",
  retry: false,
  staleTime: 60_000,
  refetchOnWindowFocus: true,
} as const;

export function useSupervisorTasks(enabled: boolean, weekStart?: string) {
  const { user } = useAuth();
  const { language } = useLanguage();
  const { client } = trpc.useUtils();
  const sources = taskSources(enabled, user);
  const permissions = user?.permissions ?? [];
  const scope = [user?.id, user?.role, permissions, user?.accessScope];
  const range = taskWindow(weekStart);
  const input = { ...range, status: "awaiting_explanation" as const };
  // Keep the larger overtime calculation out of the board and policy HTTP batches.
  const [started, setStarted] = useState("");
  const [delayed, setDelayed] = useState("");
  useEffect(() => {
    if (!sources.active) return;
    const timer = setTimeout(() => setStarted(range.fromDate), 80);
    const second = setTimeout(() => setDelayed(range.fromDate), 180);
    return () => {
      clearTimeout(timer);
      clearTimeout(second);
    };
  }, [sources.active, range.fromDate]);
  const cases = useQuery({
    ...options,
    queryKey: [...getQueryKey(trpc.policies.reviews, input, "query"), ...scope],
    enabled: sources.reviews && started === range.fromDate,
    queryFn: ({ signal }) =>
      requestShifts(signal, (s) =>
        client.policies.reviews.query(input, { signal: s }),
      ),
  });
  const moves = useQuery({
    ...options,
    queryKey: [
      ...getQueryKey(trpc.policies.rest.list, range, "query"),
      ...scope,
    ],
    enabled: sources.rest && started === range.fromDate,
    queryFn: ({ signal }) =>
      requestShifts(signal, (s) =>
        client.policies.rest.list.query(range, { signal: s }),
      ),
  });
  const overtime = useQuery({
    ...options,
    queryKey: [...getQueryKey(trpc.overtime.list, range, "query"), ...scope],
    enabled: sources.overtime && delayed === range.fromDate,
    queryFn: ({ signal }) =>
      requestShifts(signal, (s) =>
        client.overtime.list.query(range, { signal: s }),
      ),
  });
  const reviews = sources.reviews && !cases.isError ? cases.data : undefined;
  const rest = sources.rest && !moves.isError ? moves.data : undefined;
  const extra =
    sources.overtime && !overtime.isError ? overtime.data : undefined;
  // Once a supervisor requests a makeup correction the next decision belongs to administration.
  // Reuse one scoped list for all such cases, never a read per worker.
  const checkCorrections = Boolean(
    sources.rest && reviews?.items.some((r) => r.makeup),
  );
  const corrections = useQuery({
    ...options,
    queryKey: [
      ...getQueryKey(trpc.schedules.shiftCorrections, undefined, "query"),
      ...scope,
    ],
    enabled: checkCorrections,
    queryFn: ({ signal }) =>
      requestShifts(signal, (s) =>
        client.schedules.shiftCorrections.query(undefined, { signal: s }),
      ),
  });
  const pending = checkCorrections ? corrections.data : undefined;
  const index = useMemo(
    () => buildTasks(reviews, rest, overtimeRows(extra), pending, language),
    [reviews, rest, extra, pending, language],
  );
  const queries = [
    ...(sources.reviews ? [cases] : []),
    ...(sources.rest ? [moves] : []),
    ...(sources.overtime ? [overtime] : []),
    ...(checkCorrections ? [corrections] : []),
  ];
  const incomplete = {
    policy:
      sources.reviews &&
      (cases.isError || reviews?.ready === false || !!reviews?.truncated),
    rest:
      sources.rest &&
      (moves.isError || rest?.ready === false || !!rest?.truncated),
    overtime: sources.overtime && overtime.isError,
    corrections: checkCorrections && corrections.isError,
  };
  function refresh(staleOnly = false) {
    for (const q of queries)
      if (!q.isFetching && (!staleOnly || q.isStale)) void q.refetch();
  }
  return {
    ...index,
    rosterWeek: sundayOf(weekStart ?? operationalDate()),
    range,
    sources,
    incomplete,
    partial: Object.values(incomplete).some(Boolean),
    refresh,
    refetch: () => refresh(),
    loading: queries.some((q) => q.isPending),
    fetching: queries.some((q) => q.isFetching),
    showRequests:
      sources.active &&
      [
        "attendance:read",
        "attendance:approve",
        "leave:read",
        "overtime:read",
      ].some((p) => permits(permissions, p)),
  };
}

type Queue = ReturnType<typeof useSupervisorTasks>;
type Context = { tasks: Queue; workerId?: number; date?: string };

function title(task: SupervisorTask, language: Language) {
  const t = (ar: string, en: string, ur: string) =>
    shiftText(language, ar, en, ur);
  if (task.type === "rest")
    return t(
      "نقل الراحة الأسبوعية",
      "Move weekly rest",
      "ہفتہ وار آرام منتقل کریں",
    );
  if (task.type === "explain")
    return task.row.makeup
      ? t(
          "محاولة تعويض تأخير",
          "Late arrival makeup",
          "تاخیر پوری کرنے کی کوشش",
        )
      : reviewKindLabel(task.row.kind, language);
  const row = task.rows[0];
  if (row.settlementPart === "weekly")
    return t("إضافي أسبوعي", "Weekly overtime", "ہفتہ وار اوور ٹائم");
  if (row.settlementPart === "independent")
    return t(
      "عمل أثناء الراحة أو الإجازة",
      "Rest or leave work",
      "چھٹی کے دوران کام",
    );
  if (row.settlementPart === "break_work")
    return t("عمل أثناء الاستراحة", "Break work", "وقفے میں کام");
  return row.kind === "planned"
    ? t("إضافي مخطط", "Planned overtime", "منصوبہ بند اوور ٹائم")
    : t("إضافي فعلي", "Actual overtime", "اصل اوور ٹائم");
}

function QueuePanel({
  tasks,
  items,
  date,
  workerId,
  close,
}: Context & { items: SupervisorTask[]; close: () => void }) {
  const { language } = useLanguage();
  const t = (ar: string, en: string, ur: string) =>
    shiftText(language, ar, en, ur);
  const ref = useRef<HTMLDialogElement>(null);
  const heading = useId();
  const [key, setKey] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [weekOnly, setWeekOnly] = useState(false);
  const weekItems = tasksInWeek(items, tasks.rosterWeek);
  const visible = weekOnly ? weekItems : items;
  const busy =
    useIsMutating({
      predicate: (mutation) => {
        if (mutation.state.isPaused) return false;
        const path = mutation.options.mutationKey?.[0];
        return (
          Array.isArray(path) &&
          ["policies", "overtime", "schedules"].includes(path[0])
        );
      },
    }) > 0;
  const selected = visible.find((item) => item.key === key);
  const current = sundayOf(operationalDate());
  const groups = new Map<string, SupervisorTask[]>();
  for (const item of visible) {
    const week = sundayOf(item.workDate);
    const rows = groups.get(week) ?? [];
    rows.push(item);
    groups.set(week, rows);
  }
  useEffect(() => {
    const node = ref.current!;
    node.showModal();
    return () => node.close();
  }, []);
  useEffect(() => {
    const node = ref.current;
    if (node) {
      node.scrollTop = 0;
      node.querySelector("h2")?.focus({ preventScroll: true });
    }
  }, [key]);
  useEffect(() => {
    if (key && !selected && !tasks.loading) setKey(null);
  }, [key, selected, tasks.loading]);
  const weekly =
    selected?.type === "overtime" &&
    selected.rows[0].settlementPart === "weekly";
  const from = weekly
    ? sundayOf(selected.workDate)
    : (selected?.workDate ?? date ?? tasks.range.fromDate);
  const to = weekly
    ? addCalendarDays(from, 6)
    : (selected?.workDate ?? date ?? tasks.range.toDate);
  const params = new URLSearchParams({ fromDate: from, toDate: to });
  const worker = selected?.workerId ?? workerId;
  if (worker) params.set("workerId", String(worker));
  if (selected?.type === "explain") params.set("caseId", selected.row.id);
  if (selected?.type === "rest") params.set("tab", "rest");
  const taskLink =
    selected?.type === "overtime" ? "/overtime" : "/policy-reviews";
  const back = () => setKey(null);
  const noItems = !visible.length && !tasks.loading && !tasks.partial;
  const missing = [
    tasks.incomplete.policy && t("المراجعات", "Reviews", "جائزے"),
    tasks.incomplete.rest &&
      t("نقل الراحة", "Rest transfers", "آرام کی منتقلی"),
    tasks.incomplete.overtime && t("الإضافي", "Overtime", "اوور ٹائم"),
    tasks.incomplete.corrections && t("التصحيحات", "Corrections", "درستگیاں"),
  ].filter(Boolean);
  return (
    <dialog
      ref={ref}
      className="svt-panel"
      dir={language === "en" ? "ltr" : "rtl"}
      aria-labelledby={heading}
      onCancel={(e) => {
        e.preventDefault();
        e.stopPropagation();
        if (busy) return;
        if (selected) back();
        else close();
      }}
      onClick={(event) => {
        if (!busy && event.target === event.currentTarget) close();
        event.stopPropagation();
      }}
    >
      <div className="svt-body">
        <div className="svt-bar">
          {selected && (
            <button
              type="button"
              aria-label={t("رجوع", "Back", "واپس")}
              disabled={busy}
              onClick={back}
            >
              <ArrowLeft size={18} className="rtl:rotate-180" />
            </button>
          )}
          <h2 id={heading} tabIndex={-1}>
            {selected
              ? title(selected, language)
              : t("مهامي", "My tasks", "میرے کام")}
          </h2>
          {!selected && (
            <button
              type="button"
              disabled={busy || tasks.fetching}
              aria-label={t("تحديث", "Refresh", "تازہ کریں")}
              onClick={() => tasks.refresh()}
            >
              <RefreshCw
                className={tasks.fetching ? "animate-spin" : ""}
                size={17}
              />
            </button>
          )}
          <button
            type="button"
            onClick={close}
            disabled={busy}
            aria-label={t("إغلاق", "Close", "بند کریں")}
          >
            <X size={19} />
          </button>
        </div>
        {!selected && (
          <div className="svt-range">
            <strong>
              {workerId && items.length
                ? items[0].name
                : t("المهام المفتوحة", "Open tasks", "زیر التوا کام")}{" "}
              ·{" "}
              <bdi>
                {tasks.partial || tasks.loading
                  ? visible.length
                    ? visible.length + "+"
                    : "—"
                  : visible.length}
              </bdi>
            </strong>
            <bdi>
              {weekOnly ? tasks.rosterWeek + " – " + addCalendarDays(tasks.rosterWeek, 6)
                        : date ?? tasks.range.fromDate + " – " + tasks.range.toDate}
            </bdi>
            {!date && (
              <label className="flex items-center gap-2 cursor-pointer">
                <input type="checkbox" checked={weekOnly} onChange={e => setWeekOnly(e.target.checked)} />
                {t("أسبوع الجدول فقط", "Roster week only", "صرف شیڈول کا ہفتہ")} ({weekItems.length}{tasks.partial || tasks.loading ? "+" : ""})
              </label>
            )}
          </div>
        )}
        {busy && (
          <p role="status">{t("جارٍ الحفظ…", "Saving…", "محفوظ ہو رہا ہے…")}</p>
        )}
        {tasks.partial && (
          <p role="alert">
            {t(
              "القائمة غير مكتملة. حدّث المهام أو راجع السجلات التفصيلية.",
              "Some tasks may be missing. Refresh or check the full records.",
              "فہرست نامکمل ہے۔ تازہ کریں یا تفصیلی ریکارڈ دیکھیں۔",
            )}
            <br />
            {missing.join(" · ")}
          </p>
        )}
        {selected ? (
          <>
            <div className="svt-person">
              <strong>{selected.name}</strong> ·{" "}
              <bdi>{selected.employeeId}</bdi>
              {selected.type !== "rest" && (
                <bdi>
                  {selected.type === "overtime" && selected.rows.length > 1
                    ? sundayOf(selected.workDate) +
                      " – " +
                      addCalendarDays(sundayOf(selected.workDate), 6)
                    : selected.workDate}
                </bdi>
              )}
            </div>
            <SupervisorTaskForm
              key={
                selected.type === "explain"
                  ? selected.key + selected.row.issueHash
                  : selected.key
              }
              task={selected}
              date={date}
              canCorrect={tasks.sources.rest}
              onBack={back}
              onSaved={() => {
                back();
                setSaved(true);
              }}
            />
          </>
        ) : (
          <>
            {saved && (
              <p role="status" className="svt-saved">
                <CheckCheck size={18} />
                {t("حُفظ الإجراء", "Action saved", "کارروائی محفوظ ہوئی")}
              </p>
            )}
            {tasks.loading && (
              <p role="status">
                {t(
                  "جارٍ التحقق من المهام…",
                  "Checking tasks…",
                  "کام دیکھے جا رہے ہیں…",
                )}
              </p>
            )}
            {noItems && (
              <div className="svt-empty">
                <CheckCheck size={28} />
                {t(
                  "لا توجد مهام معلّقة في هذه الفترة",
                  "No pending tasks in this period",
                  "اس مدت میں کوئی زیر التوا کام نہیں",
                )}
              </div>
            )}
            {[...groups].map(([week, rows]) => (
              <section className="svt-week" key={week}>
                <h3>
                  {week === current
                    ? t("هذا الأسبوع", "This week", "یہ ہفتہ")
                    : week === addCalendarDays(current, -7)
                      ? t("الأسبوع السابق", "Last week", "گزشتہ ہفتہ")
                      : week === addCalendarDays(current, 7)
                        ? t("الأسبوع القادم", "Next week", "اگلا ہفتہ")
                        : shiftDateLabel(week, language) +
                          " – " +
                          shiftDateLabel(
                            addCalendarDays(week, 6),
                            language,
                          )}{" "}
                  · {rows.length}
                </h3>
                {rows.map((task) => {
                  const weekly =
                    task.type === "overtime" && task.rows.length > 1;
                  const minutes =
                    task.type === "explain"
                      ? task.row.minutes
                      : task.type === "overtime" && !weekly
                        ? task.rows[0].minutes
                        : 0;
                  return (
                    <button
                      type="button"
                      key={task.key}
                      disabled={busy}
                      onClick={() => {
                        setSaved(false);
                        setKey(task.key);
                      }}
                    >
                      <span>
                        <strong>{task.name}</strong>{" "}
                        <small>#{task.employeeId}</small>
                        <span>
                          {title(task, language)}
                          {minutes > 0
                            ? " · " +
                              Number(minutes.toFixed(2)) +
                              " " +
                              t("د", "min", "منٹ")
                            : ""}
                        </span>
                      </span>
                      <small>
                        {weekly
                          ? t("اختيار الفترة", "Choose shift", "شفٹ منتخب کریں")
                          : shiftDateLabel(task.workDate, language, {
                              weekday: "short",
                            })}
                      </small>
                      <ChevronRight size={16} className="rtl:rotate-180" />
                    </button>
                  );
                })}
              </section>
            ))}
          </>
        )}
        <div className="svt-links" inert={busy}>
          {(selected || tasks.sources.reviews) && (
            <Link href={taskLink + "?" + params} onClick={close}>
              <ClipboardList size={15} />
              {selected
                ? t("السجل الكامل", "Full record", "مکمل ریکارڈ")
                : t("سجل المراجعات", "Review history", "جائزے کی تاریخ")}
            </Link>
          )}
          {!selected && tasks.showRequests && (
            <Link
              href={"/requests" + (workerId ? "?workerId=" + workerId : "")}
              onClick={close}
            >
              {t("الطلبات", "Requests", "درخواستیں")}
            </Link>
          )}
          {!selected && tasks.sources.overtime && (
            <Link href={"/overtime?" + params} onClick={close}>
              {t("الإضافي", "Overtime", "اوور ٹائم")}
            </Link>
          )}
        </div>
      </div>
    </dialog>
  );
}

function Trigger({ tasks, workerId, date }: Context) {
  const { language } = useLanguage();
  const [open, setOpen] = useState(false);
  if (!tasks.sources.active) return null;
  const items = workerId
    ? tasks.items.filter(
        (task) =>
          task.workerId === workerId && (!date || task.dates.includes(date)),
      )
    : tasks.items;
  if (workerId && !items.length && !open) return null;
  const label = workerId
    ? shiftText(
        language,
        date ? "مهام اليوم" : "مهام العامل",
        date ? "Day tasks" : "Worker tasks",
        date ? "دن کے کام" : "کارکن کے کام",
      )
    : shiftText(language, "مهامي · ٥ أسابيع", "My tasks · 5 weeks", "میرے کام · ۵ ہفتے");
  return (
    <>
      <button
        type="button"
        className={workerId ? "svt-trigger svt-context" : "svt-trigger"}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => {
          setOpen(true);
          tasks.refresh(true);
        }}
      >
        <ListChecks size={workerId ? 16 : 19} aria-hidden="true" />
        {label}
        <b>
          {tasks.loading && !items.length
            ? "…"
            : tasks.partial && !items.length
              ? "!"
              : String(items.length) +
                (tasks.partial || tasks.loading ? "+" : "")}
        </b>
      </button>
      {open && (
        <QueuePanel
          tasks={tasks}
          items={items}
          workerId={workerId}
          date={date}
          close={() => setOpen(false)}
        />
      )}
    </>
  );
}

export function SupervisorTasks({ tasks }: { tasks: Queue }) {
  return <Trigger tasks={tasks} />;
}

export function SupervisorTaskActions(props: Context & { workerId: number }) {
  return <Trigger {...props} />;
}
