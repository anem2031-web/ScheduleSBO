import { createContext, useContext, useState, type ReactNode } from "react";
import { monthRange } from "./overtime/overtime-model";
import { useLocation, useSearch } from "wouter";
import { useAuth } from "@/_core/hooks/useAuth";
import { useLanguage } from "@/lib/i18n";
import { trpc } from "@/lib/trpc";
import { permits } from "@shared/access-control";
import { riyadhDateKey } from "@/lib/operational-date";
import { reviewKindLabel } from "./policies/policy-ui";
import { ChevronLeft, RefreshCcw } from "lucide-react";

export function useWords() {
  const { language } = useLanguage();
  return (ar: string, en: string, ur: string) => ({ ar, en, ur })[language];
}
type Entry = {
  worker: number;
  name: string;
  employee: string;
  kind: string;
  date: string;
  stage: number;
  url: string;
  key: string;
};
type Queue = {
  entries: Entry[];
  loading: boolean;
  partial: boolean;
  refresh: () => void;
  load: () => void;
  enabled: boolean;
};
const Context = createContext<Queue>({
  entries: [],
  loading: false,
  partial: false,
  refresh: () => {},
  load: () => {},
  enabled: false,
});
export const useQueue = () => useContext(Context);
export function ManagementProvider({
  enabled,
  children,
}: {
  enabled: boolean;
  children: ReactNode;
}) {
  return enabled ? <QueueLoader>{children}</QueueLoader> : <>{children}</>;
}
function QueueLoader({ children }: { children: ReactNode }) {
  const { user } = useAuth(),
    [path] = useLocation(),
    [asked, setAsked] = useState(false);
  const { language } = useLanguage(),
    t = useWords();
  const active = asked || path.endsWith("dashboard") || path === "/requests";
  const can = (p: string) => permits(user?.permissions ?? [], p);
  const options = (allow: boolean) => ({
    enabled: active && allow,
    staleTime: 60000,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const today = riyadhDateKey(),
    month = today.slice(0, 7),
    fromDate = month + "-01";
  const end = new Date(today + "T00:00:00Z");
  end.setUTCMonth(end.getUTCMonth() + 3);
  const toDate = end.toISOString().slice(0, 10);
  const allowReview = can("attendance:read") || can("attendance:approve");
  const ot = trpc.overtime.list.useQuery(
    monthRange(today),
    options(can("overtime:read")),
  );
  const allowPolicy = [
    "schedule:read",
    "settings:read",
    "attendance:read",
    "attendance:approve",
  ].some(can);
  const q = trpc.operations.reviewQueue.useQuery(
    { month },
    options(allowReview),
  );
  const l = trpc.leaves.list.useQuery(
    { fromDate, toDate },
    options(can("leave:read")),
  );
  const r = trpc.policies.rest.list.useQuery(
    { fromDate, toDate },
    options(allowPolicy),
  );
  const p = trpc.policies.reviews.useQuery(
    { fromDate, toDate: today },
    options(allowPolicy),
  );
  const entries: Entry[] = [];
  const stage = (status: string, mine: boolean) =>
    status === "approved" || status === "paid"
      ? 2
      : status === "rejected"
        ? 3
        : status === "cancelled"
          ? 4
          : mine
            ? 0
            : 1;
  const date = (v: Date | string) =>
    typeof v === "string" ? v.slice(0, 10) : riyadhDateKey(v);
  const push = (
    x: {
      id: number | string;
      name?: string | null;
      employeeId?: string | null;
      workerId: number;
    },
    kind: string,
    d: string,
    s: number,
    url: string,
  ) =>
    entries.push({
      key: url + "-" + x.id,
      worker: x.workerId,
      name: x.name ?? String(x.workerId),
      employee: x.employeeId ?? "",
      kind,
      date: d,
      stage: s,
      url,
    });
  if (allowReview) {
    for (const x of q.data?.corrections ?? [])
      push(
        x,
        t("تصحيح بصمة", "Correction", "درستی"),
        date(x.attendanceDate),
        q.data?.canApproveCorrections ? 0 : 1,
        "/requests?workerId=" + x.workerId + "&focus=corrections",
      );
  }
  if (can("overtime:read"))
    for (const x of ot.data?.items ?? [])
      push(
        x,
        t("عمل إضافي", "Overtime", "اوور ٹائم"),
        date(x.overtimeDate),
        stage(x.status, x.canDecide || x.canReview),
        "/overtime?workerId=" + x.workerId,
      );
  if (can("leave:read"))
    for (const x of l.data?.items ?? [])
      push(
        x,
        x.leaveKind === "permission"
          ? t("استئذان", "Permission", "اجازت")
          : x.leaveKind === "sick"
            ? t("مرضية", "Sick leave", "بیماری")
            : t("إجازة", "Leave", "چھٹی"),
        x.startDate,
        stage(x.status, !!l.data?.canApprove),
        "/requests?workerId=" + x.workerId + "&focus=leave",
      );
  if (allowPolicy) {
    for (const x of r.data?.items ?? [])
      push(
        x,
        t("نقل الراحة", "Rest move", "آرام کی منتقلی"),
        x.originalDate,
        stage(x.status, x.canReview),
        "/policy-reviews?tab=rest&workerId=" +
          x.workerId +
          "&fromDate=" +
          fromDate +
          "&toDate=" +
          toDate,
      );
    for (const x of p.data?.items ?? [])
      push(
        x,
        reviewKindLabel(x.kind, language),
        x.workDate,
        x.status === "resolved"
          ? 4
          : p.data?.canResolve &&
              ["awaiting_hr", "awaiting_settlement"].includes(x.status)
            ? 0
            : 1,
        "/policy-reviews?workerId=" +
          x.workerId +
          "&caseId=" +
          x.id +
          "&fromDate=" +
          fromDate +
          "&toDate=" +
          today,
      );
  }
  entries.sort((a, b) => a.stage - b.stage || a.date.localeCompare(b.date));
  const queries = [
    ...(can("overtime:read") ? [ot] : []),
    ...(allowReview ? [q] : []),
    ...(can("leave:read") ? [l] : []),
    ...(allowPolicy ? [p, r] : []),
  ];
  const partial =
    queries.some((x) => x.isError) ||
    !!(
      allowPolicy &&
      (p.data?.truncated ||
        r.data?.truncated ||
        p.data?.ready === false ||
        r.data?.ready === false)
    );
  return (
    <Context.Provider
      value={{
        entries,
        enabled: active,
        partial,
        loading: queries.some((x) => x.isLoading),
        load: () => setAsked(true),
        refresh: () => queries.forEach((x) => void x.refetch()),
      }}
    >
      {children}
    </Context.Provider>
  );
}
export function ManagementQueue({ compact = false }: { compact?: boolean }) {
  const { entries, partial, loading, refresh } = useQueue(),
    t = useWords(),
    [, go] = useLocation(),
    search = useSearch();
  const [stage, setStage] = useState(compact ? 0 : -1),
    [term, setTerm] = useState(""),
    [kind, setKind] = useState(""),
    [limit, setLimit] = useState(15);
  const labels = [
    t("بانتظار قراري", "My decisions", "میرا فیصلہ"),
    t("بانتظار المراجعة", "Awaiting review", "زیر جائزہ"),
    t("المعتمدة", "Approved", "منظور"),
    t("المرفوضة", "Rejected", "مسترد"),
    t("مغلقة", "Closed", "بند"),
  ];
  const rows = entries.filter(
    (x) =>
      (stage < 0 || stage === x.stage) &&
      (!kind || x.kind === kind) &&
      (x.name + " " + x.employee + " " + x.kind)
        .toLowerCase()
        .includes(term.trim().toLowerCase()),
  );
  if (!compact && new URLSearchParams(search).has("focus"))
    return (
      <button
        className="rounded-full bg-primary px-5 py-2"
        onClick={() => go("/requests")}
      >
        {t("كل المعاملات", "All requests", "تمام درخواستیں")}
      </button>
    );
  return (
    <section className="mg-panel">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2>
          {compact
            ? t("تحتاج إلى قرارك", "Your decisions", "آپ کا فیصلہ")
            : t("مركز الاعتمادات", "Approval center", "منظوری مرکز")}{" "}
          {loading ? "…" : " · " + rows.length}
        </h2>
        {compact ? (
          <button
            onClick={() => go("/requests")}
            className="flex items-center gap-2 text-sm"
          >
            {t("كل المعاملات", "All requests", "تمام درخواستیں")}
            <ChevronLeft size={16} />
          </button>
        ) : (
          <button
            aria-label={t("تحديث", "Refresh", "تازہ کریں")}
            onClick={refresh}
          >
            <RefreshCcw size={18} />
          </button>
        )}
      </div>
      {!compact && (
        <>
          <p className="text-xs text-muted-foreground my-3">
            {t(
              "تصحيحات معلقة، وإضافي وحالات الشهر الحالي، وإجازات ونقل راحة من بداية الشهر حتى ثلاثة أشهر قادمة.",
              "Pending corrections, current month overtime and cases, leave and rest moves through the next three months.",
              "زیر التوا درستیاں، رواں ماہ کے کیسز اور اگلے تین ماہ تک چھٹیاں اور آرام۔",
            )}
          </p>
          <div className="mg-tabs">
            {[t("الكل", "All", "سب"), ...labels].map((label, i) => (
              <button
                key={i}
                aria-pressed={stage === i - 1}
                onClick={() => setStage(i - 1)}
              >
                {label}
              </button>
            ))}
          </div>
          <div className="flex flex-wrap gap-2 my-3">
            <input
              className="flex-1 min-w-0 rounded-xl border p-2"
              placeholder={t(
                "العامل أو الرقم الوظيفي",
                "Name or ID",
                "نام یا نمبر",
              )}
              value={term}
              onChange={(e) => setTerm(e.target.value)}
            />
            <select
              className="rounded-xl border p-2"
              value={kind}
              onChange={(e) => setKind(e.target.value)}
            >
              <option value="">
                {t("كل الأنواع", "All types", "تمام اقسام")}
              </option>
              {[...new Set(entries.map((x) => x.kind))].map((k) => (
                <option key={k}>{k}</option>
              ))}
            </select>
          </div>
        </>
      )}
      {partial && (
        <p role="status" className="text-amber-800">
          {t(
            "بعض المصادر غير مكتملة. راجع الصفحات التفصيلية.",
            "Some sources are incomplete. Check details.",
            "کچھ نتائج نامکمل ہیں۔",
          )}
        </p>
      )}
      {!rows.length && !loading && !partial && (
        <p className="py-5 text-muted-foreground">
          {t(
            "لا توجد معاملات مطابقة",
            "No matching requests",
            "کوئی درخواست نہیں",
          )}
        </p>
      )}
      {rows.slice(0, compact ? 5 : limit).map((x) => (
        <button
          key={x.key}
          className="mg-request"
          onClick={() => {
            go(x.url);
          }}
        >
          <span>
            <b>{x.name}</b>
            <small>{x.employee}</small>
          </span>
          <span>
            {x.kind}
            <small>{x.date}</small>
          </span>
          <span className="rounded-full bg-muted px-3 py-1 text-xs">
            {compact ? t("مراجعة", "Review", "جائزہ") : labels[x.stage]}
          </span>
        </button>
      ))}
      {!compact && rows.length > limit && (
        <button onClick={() => setLimit(limit + 15)}>
          {t("عرض المزيد", "Show more", "مزید")}
        </button>
      )}
    </section>
  );
}
