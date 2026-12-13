import { useState, useEffect } from "react";
import { useLocation } from "wouter";
import {
  Home,
  Users,
  CalendarDays,
  Fingerprint,
  ClipboardCheck,
  Settings,
  Search,
  Star,
  Bell,
  ArrowUpLeft,
} from "lucide-react";
import { groupNavigation, navigationForUser } from "@shared/navigation";
import { permits } from "@shared/access-control";
import { useAuth } from "@/_core/hooks/useAuth";
import { trpc } from "@/lib/trpc";
import { Dialog, DialogContent, DialogTitle } from "./ui/dialog";
import { useWords, useQueue, ManagementQueue } from "./ManagementQueue";
import "./management.css";

type Items = ReturnType<typeof navigationForUser>;
type Props = {
  items: Items;
  active?: Items[number];
  navLabel: (key: string, fallback: string) => string;
};
const icons = [
  Home,
  Users,
  CalendarDays,
  Fingerprint,
  ClipboardCheck,
  Settings,
];
function useTitle(navLabel: Props["navLabel"]) {
  const t = useWords();
  return (i: Items[number]) =>
    i.key === "reviews"
      ? t("مركز الاعتمادات", "Approval center", "منظوری مرکز")
      : i.key === "policyReviews"
        ? t(
            "حالات الدوام ونقل الراحة",
            "Attendance cases & rest moves",
            "حاضری اور آرام",
          )
        : navLabel(i.key, i.label);
}
export function ManagementNav({ items, active }: Props) {
  const t = useWords(),
    [, go] = useLocation(),
    q = useQueue();
  const titles = [
    t("الرئيسية", "Home", "ہوم"),
    t("العمال", "Workers", "کارکنان"),
    t("الجداول", "Schedules", "شیڈول"),
    t("الحضور", "Attendance", "حاضری"),
    t("الاعتمادات", "Approvals", "منظوریاں"),
    t("الإدارة", "Administration", "انتظامیہ"),
  ];
  const count = q.entries.filter((x) => x.stage === 0).length;
  return (
    <nav className="mg-nav">
      {groupNavigation(items).map(({ index, items: list }) => {
        const Icon = icons[index];
        return (
          <button
            key={index}
            aria-current={active && list.includes(active) ? "page" : undefined}
            onClick={() => go(list[0].path)}
          >
            <Icon size={17} />
            {titles[index]}
            {index === 4 && count > 0 && <b>{count}</b>}
          </button>
        );
      })}
    </nav>
  );
}
export function ManagementTabs({ items, active, navLabel }: Props) {
  const { user } = useAuth(),
    [, go] = useLocation(),
    title = useTitle(navLabel),
    t = useWords();
  const key = "wardia.shortcuts." + user?.id + "." + user?.role;
  const [pins, setPins] = useState<string[]>(() => {
    try {
      const a = JSON.parse(localStorage.getItem(key) || "[]");
      return Array.isArray(a) ? a : [];
    } catch {
      return [];
    }
  });
  if (!active) return null;
  const home = active.key === "today",
    pinned = pins.includes(active.path);
  const list = home
    ? items.filter((i) => pins.includes(i.path))
    : (groupNavigation(items).find((g) => g.items.includes(active))?.items ??
      []);
  if (home && !list.length) return null;
  function toggle(path: string) {
    const next = pinned ? pins.filter((p) => p !== path) : [...pins, path];
    setPins(next);
    try {
      localStorage.setItem(key, JSON.stringify(next));
    } catch {
      /* Session only */
    }
  }
  return (
    <div className="mg-tabs mb-4">
      {home && <Star size={16} />}
      {list.map((i) => (
        <button
          key={i.key}
          aria-pressed={i === active}
          onClick={() => go(i.path)}
        >
          {title(i)}
        </button>
      ))}
      {!home && (
        <button
          className="ms-auto"
          aria-pressed={pinned}
          onClick={() => toggle(active.path)}
        >
          <Star size={15} fill={pinned ? "#ffdf73" : "none"} />
          {t("المفضلة", "Favorites", "پسندیدہ")}
        </button>
      )}
    </div>
  );
}
export function ManagementTools({
  items,
  navLabel,
  roleLabel,
}: Props & { roleLabel: string }) {
  const [mode, setMode] = useState(""),
    [term, setTerm] = useState(""),
    [search, setSearch] = useState("");
  const t = useWords(),
    title = useTitle(navLabel),
    q = useQueue(),
    [, go] = useLocation();
  useEffect(() => {
    const timer = setTimeout(() => setSearch(term.trim()), 300);
    return () => clearTimeout(timer);
  }, [term]);
  const lookup =
    mode === "search" &&
    search.length >= 2 &&
    items.some((i) => i.key === "workers");
  const workers = trpc.workers.list.useQuery(
    { search, isActive: true, page: 1, pageSize: 10 },
    { enabled: lookup, staleTime: 30000 },
  );
  const label = t(
      "البحث عن صفحة أو عامل",
      "Find a page or worker",
      "صفحہ یا کارکن تلاش کریں",
    ),
    alerts = t("طلبات القرار", "Pending decisions", "فیصلے");
  function open(url: string) {
    setMode("");
    go(url);
  }
  return (
    <>
      <span className="hidden 2xl:inline text-xs">{roleLabel}</span>
      <button
        className="mg-tool"
        aria-label={label}
        onClick={() => {
          setTerm("");
          setSearch("");
          setMode("search");
        }}
      >
        <Search size={17} />
      </button>
      {items.some((i) => i.key === "reviews") && (
        <button
          className="mg-tool"
          aria-label={alerts}
          onClick={() => {
            q.load();
            setMode("alerts");
          }}
        >
          <Bell size={17} />
        </button>
      )}
      <Dialog open={!!mode} onOpenChange={() => setMode("")}>
        <DialogContent className="max-h-[85svh] overflow-auto">
          <DialogTitle>{mode === "search" ? label : alerts}</DialogTitle>
          {mode === "search" ? (
            <>
              <input
                className="rounded-xl border p-3"
                placeholder={label}
                value={term}
                onChange={(e) => setTerm(e.target.value)}
              />
              <div className="mg-tabs">
                {items
                  .filter((i) =>
                    title(i).toLowerCase().includes(term.trim().toLowerCase()),
                  )
                  .map((i) => (
                    <button key={i.key} onClick={() => open(i.path)}>
                      {title(i)}
                    </button>
                  ))}
              </div>
              {lookup &&
                search === term.trim() &&
                (workers.isError
                  ? t("تعذر البحث", "Search failed", "تلاش ناکام")
                  : workers.isLoading
                    ? "…"
                    : workers.data?.items.length
                      ? workers.data.items.map((w) => (
                          <button
                            key={w.id}
                            className="text-start"
                            onClick={() => open("/workers/" + w.id)}
                          >
                            {w.nameAr} · {w.employeeId}
                          </button>
                        ))
                      : t(
                          "لا يوجد عامل مطابق",
                          "No matching worker",
                          "کوئی کارکن نہیں",
                        ))}
            </>
          ) : (
            <div
              onClick={(e) => {
                if ((e.target as Element).closest("button")) setMode("");
              }}
            >
              <ManagementQueue compact />
            </div>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
type Summary = {
  workers: number;
  attended: number;
  onSite: number;
  late: number;
};
export function ManagementHome({
  summary,
  onFilter,
}: {
  summary?: Summary;
  onFilter: (value: string) => void;
}) {
  const { user } = useAuth(),
    [, go] = useLocation(),
    t = useWords();
  if (!user) return null;
  const hr = user.role === "hr_admin",
    items = navigationForUser(user);
  const metrics = [
    ["all", t("العمال", "Workers", "کارکنان"), summary?.workers],
    ["attended", t("سجّلوا الحضور", "Checked in", "حاضر"), summary?.attended],
    ["onSite", t("على رأس العمل", "On site", "موجود"), summary?.onSite],
    ["late", t("حضور متأخر", "Late", "تاخیر"), summary?.late],
  ] as const;
  const shortcuts = [
    ["workers", t("إضافة عامل", "Add worker", "کارکن شامل کریں")],
    ["schedule", t("الجدول الأسبوعي", "Weekly schedule", "ہفتہ وار شیڈول")],
    ["shifts", t("شفتات", "Shifts", "شفٹیں")],
    ["overtime", t("العمل الإضافي", "Overtime", "اوور ٹائم")],
    [
      "reviews",
      t("الإجازات والتصحيحات", "Leave & corrections", "چھٹیاں اور درستیاں"),
    ],
    ["policyReviews", t("متابعة التعارضات", "Review cases", "معاملات")],
    ["whatsappDelivery", t("رسائل واتساب", "WhatsApp delivery", "واٹس ایپ")],
    ["biometricAttendance", t("حركات البصمة", "Punches", "پنچ")],
    ["setup", t("التهيئة", "Settings", "ترتیبات")],
  ];
  return (
    <div className="mg-home">
      <div className="flex flex-col gap-4 min-w-0">
        {summary && (
          <section className="mg-panel" style={{ order: hr ? 1 : 0 }}>
            <h2>{t("ملخص الحضور", "Attendance overview", "حاضری کا خلاصہ")}</h2>
            <div className="mg-stats">
              {metrics.map(([key, label, value]) => (
                <button key={key} onClick={() => onFilter(key)}>
                  {label}
                  <strong>{value}</strong>
                </button>
              ))}
            </div>
            <div className="h-3 rounded-full bg-neutral-200 overflow-hidden">
              <div
                className="h-full bg-[#ffdb65]"
                style={{
                  width:
                    (summary.workers
                      ? (100 * summary.attended) / summary.workers
                      : 0) + "%",
                }}
              />
            </div>
            <button
              className="mt-3 text-sm"
              onClick={() => onFilter("noPunch")}
            >
              {t("دون تسجيل حضور", "No check-in", "غیر درج")} ·{" "}
              {summary.workers - summary.attended}
            </button>
          </section>
        )}
        {items.some((i) => i.key === "reviews") && <ManagementQueue compact />}
      </div>
      <aside className="mg-panel">
        <h2>
          {hr
            ? t("متابعة الشؤون الإدارية", "HR follow-up", "انتظامی امور")
            : t("وصول سريع", "Quick access", "فوری رسائی")}
        </h2>
        {shortcuts.map(([key, label]) => {
          const item = items.find((i) => i.key === key);
          if (
            !item ||
            (key === "workers" &&
              !permits(user.permissions ?? [], "workers:create"))
          )
            return null;
          return (
            <button
              key={key}
              onClick={() =>
                go(item.path + (key === "workers" ? "?action=new" : ""))
              }
            >
              {label}
              <ArrowUpLeft size={17} />
            </button>
          );
        })}
      </aside>
    </div>
  );
}
