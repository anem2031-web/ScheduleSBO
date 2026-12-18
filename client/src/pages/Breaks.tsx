import { useQuery } from "@tanstack/react-query";
import { getQueryKey } from "@trpc/react-query";
import {
  requestShifts,
  ShiftsTimeoutError,
} from "@/features/shifts/shifts-request";
import { useMemo, useState } from "react";
import { Link, useSearch } from "wouter";
import { Coffee, Printer, RefreshCw, SlidersHorizontal } from "lucide-react";
import { DashboardLayout } from "@/components/DashboardLayout";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  pickCopy,
  reviewStatusLabel,
  reviewKindLabel,
} from "@/components/policies/policy-ui";
import { useLanguage } from "@/lib/i18n";
import { trpc } from "@/lib/trpc";
import { operationalDate } from "@shared/operational-day";
import { isCalendarDate, addCalendarDays } from "@shared/weekly-schedule";
import { normalizeDigits } from "@shared/display-format";
import { useAuth } from "@/_core/hooks/useAuth";
import { navigationForUser } from "@shared/navigation";

const dimensions = ["supervisor", "center", "department", "location"] as const;
const clock = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Riyadh",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
const minutes = (n?: number | null) =>
  n == null ? "—" : String(Math.round(n * 100) / 100);
const pageSize = 50;

export default function Breaks() {
  const { user } = useAuth();
  const { language } = useLanguage();
  const t = (ar: string, en: string, ur: string) =>
    pickCopy(language, [ar, en, ur]);
  const params = new URLSearchParams(useSearch());
  const date = params.get("date") ?? "";
  const initial = isCalendarDate(date) ? date : operationalDate();
  const [fromDate, setFrom] = useState(initial);
  const [toDate, setTo] = useState(initial);
  const [workerId, setWorker] = useState<number | undefined>(
    () => Number(params.get("workerId")) || undefined,
  );
  const [filters, setFilters] = useState<Record<string, string>>({});
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("");
  const [page, setPage] = useState(0);
  const valid =
    isCalendarDate(fromDate) &&
    isCalendarDate(toDate) &&
    fromDate <= toDate &&
    toDate <= addCalendarDays(fromDate, 30);
  const allowed =
    !!user && navigationForUser(user).some((n) => n.key === "breaks");
  const { client } = trpc.useUtils();
  const input = { fromDate, toDate, workerId };
  const query = useQuery({
    queryKey: [
      ...getQueryKey(trpc.policies.breakReport, input, "query"),
      user?.id,
      user?.role,
      user?.permissions,
      user?.accessScope,
    ],
    queryFn: ({ signal }) =>
      requestShifts(signal, (s) =>
        client.policies.breakReport.query(input, { signal: s }),
      ),
    enabled: valid && allowed,
    staleTime: 30_000,
    retry: false,
    refetchOnWindowFocus: true,
    networkMode: "always",
  });
  const error =
    query.error instanceof ShiftsTimeoutError
      ? t(
          "انتهت مهلة القراءة. أعد التحديث.",
          "Request timed out. Refresh to retry.",
          "وقت ختم ہو گیا۔ دوبارہ کوشش کریں۔",
        )
      : query.error ? t("تعذّر تحميل تقرير الاستراحات. أعد المحاولة.", "Could not load breaks. Try again.", "وقفوں کی رپورٹ لوڈ نہیں ہو سکی۔ دوبارہ کوشش کریں۔") : undefined;
  const labels = {
    matched: t("ضمن المسموح", "Within limit", "حد کے اندر"),
    excess: t("تجاوز المدة", "Over limit", "زائد وقت"),
    unplanned: t("استراحة غير مجدولة", "Unplanned", "غیر مقررہ"),
    second: t("استراحة ثانية للمراجعة", "Extra break", "اضافی وقفہ"),
    worked: t(
      "عمل أثناء الاستراحة للمراجعة",
      "Possible break work",
      "وقفے میں ممکنہ کام",
    ),
    missing: t("بصمات تحتاج مراجعة", "Check punches", "حاضری کا جائزہ"),
    waiting: t("بانتظار بيانات الحضور", "Awaiting evidence", "حاضری کا انتظار"),
    excluded: t(
      "فترة مستثناة أو احتياطية",
      "Excluded or backup",
      "مستثنیٰ یا متبادل",
    ),
    none: t("دون استراحة", "No break", "کوئی وقفہ نہیں"),
  };
  const fields = {
    supervisor: t("المشرف", "Supervisor", "نگران"),
    center: t("مركز التكلفة", "Cost center", "لاگت کا مرکز"),
    department: t("القسم", "Department", "شعبہ"),
    location: t("الموقع", "Site", "مقام"),
  };
  const rows = useMemo(() => {
    const q = normalizeDigits(search.trim()).toLowerCase();
    return (query.data?.items ?? []).filter(
      (r) =>
        dimensions.every((k) => !filters[k] || filters[k] === r[k]) &&
        (!q ||
          [r.name, r.nameEn, r.nameUr, r.employeeId]
            .join(" ")
            .toLowerCase()
            .includes(q)),
    );
  }, [query.data, filters, search]);
  const counts = rows.reduce<Record<string, number>>((acc, r) => {
    acc[r.status] = (acc[r.status] ?? 0) + 1;
    return acc;
  }, {});
  const list = rows.filter((r) => query.data?.evidenceUnavailable || !status || r.status === status);
  const current = Math.min(
    page,
    Math.max(0, Math.ceil(list.length / pageSize) - 1),
  );
  const cards = [
    "",
    "matched",
    "excess",
    "unplanned",
    "second",
    "worked",
    "missing",
    "waiting",
  ] as const;
  const [print, setPrint] = useState(false);
  const visible = print
    ? list
    : list.slice(current * pageSize, (current + 1) * pageSize);
  const field =
    "h-10 min-w-0 w-full rounded-xl bg-background border px-2 text-sm";
  const all = t("الكل", "All", "سب");
  const choose = (value: string) => {
    setStatus(value);
    setPage(0);
  };
  return (
    <DashboardLayout>
      <main dir={language === "en" ? "ltr" : "rtl"} className="space-y-5">
        <header className="flex flex-wrap justify-between items-center gap-3">
          <div>
            <h1 className="text-3xl font-bold">
              <Coffee className="inline size-7 me-2" />
              {t("الاستراحات", "Breaks", "وقفے")}
            </h1>
            <p className="text-muted-foreground text-sm mt-2">
              {t(
                "مقارنة الاستراحة المدفوعة ببصمات الخروج والعودة حسب الفترة. جميع المدد بالدقائق.",
                "Compare paid breaks with clocked exits and returns by shift. All durations in minutes.",
                "ہر شفٹ کے بااجرت وقفے اور واپسی کا موازنہ۔ تمام دورانیے منٹوں میں ہیں۔",
              )}
            </p>
          </div>
          {allowed && (
            <div className="flex gap-2 flex-wrap print:hidden">
              {query.data?.canManage && (
                <Button variant="outline" asChild>
                  <a href="/policies#breaks">
                    <SlidersHorizontal />
                    {t("التهيئة", "Settings", "ترتیب")}
                  </a>
                </Button>
              )}
              <Button variant="outline" asChild>
                <Link href="/policy-reviews?tab=breaks">
                  {t("التسوية", "Settlement", "تصفیہ")}
                </Link>
              </Button>
              <Button
                disabled={!valid || query.isFetching}
                onClick={() => void query.refetch()}
              >
                <RefreshCw className={query.isFetching ? "animate-spin" : ""} />
                {t("تحديث", "Refresh", "تازہ کریں")}
              </Button>
              <Button
                variant="outline"
                disabled={!valid || !list.length}
                onClick={() => {
                  setPrint(true);
                  requestAnimationFrame(() =>
                    requestAnimationFrame(() => {
                      window.print();
                      setPrint(false);
                    }),
                  );
                }}
              >
                <Printer />
                {t("طباعة", "Print", "پرنٹ")}
              </Button>
            </div>
          )}
        </header>
        {!allowed ? (
          <p role="alert">
            {t(
              "لا تملك صلاحية الحضور",
              "Attendance access required",
              "اجازت درکار ہے",
            )}
          </p>
        ) : (
          <>
            <div className="rounded-2xl border bg-card p-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4 text-sm print:hidden">
              <label>
                {t("من", "From", "سے")}
                <Input
                  type="date"
                  value={fromDate}
                  onChange={(e) => {
                    setFrom(e.target.value);
                    setPage(0);
                  }}
                />
              </label>
              <label>
                {t("إلى", "To", "تک")}
                <Input
                  type="date"
                  min={fromDate}
                  value={toDate}
                  onChange={(e) => {
                    setTo(e.target.value);
                    setPage(0);
                  }}
                />
              </label>
              <label>
                {t(
                  "الاسم أو الرقم الوظيفي",
                  "Name or employee ID",
                  "نام یا نمبر",
                )}
                <Input
                  type="search"
                  value={search}
                  onChange={(e) => {
                    setSearch(e.target.value);
                    setPage(0);
                  }}
                />
              </label>
              <label>
                {t("الحالة", "Status", "حالت")}
                <select
                  className={field}
                  value={status}
                  onChange={(e) => choose(e.target.value)}
                >
                  <option value="">{all}</option>
                  {Object.entries(labels).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </select>
              </label>
              {dimensions.map((k) => (
                <label key={k}>
                  {fields[k]}
                  <select
                    className={field}
                    value={filters[k] ?? ""}
                    onChange={(e) => {
                      setFilters({ ...filters, [k]: e.target.value });
                      setPage(0);
                    }}
                  >
                    <option value="">{all}</option>
                    {[
                      ...new Set([
                        filters[k],
                        ...(query.data?.items ?? []).map((r) => r[k]),
                      ]),
                    ].map((v) => (v ? <option key={v}>{v}</option> : null))}
                  </select>
                </label>
              ))}
              {(workerId ||
                search ||
                status ||
                Object.values(filters).some(Boolean)) && (
                <Button
                  variant="outline"
                  onClick={() => {
                    setWorker(undefined);
                    setFilters({});
                    setSearch("");
                    choose("");
                  }}
                >
                  {t("إلغاء التصفية", "Clear filters", "فلٹر ہٹائیں")}
                </Button>
              )}
            </div>
            {query.data?.evidenceUnavailable && (
              <p role="alert">{t(
                "تظهر الفترات المجدولة فقط. تعذّر تحميل نتائج الاستراحات المحفوظة. أعد التحديث.",
                "Showing the schedule only. Saved break results could not be loaded. Refresh to retry.",
                "صرف شیڈول دکھایا گیا ہے۔ وقفوں کے محفوظ نتائج لوڈ نہیں ہو سکے۔ دوبارہ تازہ کریں۔",
              )}</p>
            )}
            {query.data && error && (
              <p role="alert">
                {error}{" "}
                {t(
                  "تظهر آخر نسخة محفوظة.",
                  "Showing the last saved data.",
                  "آخری محفوظ ڈیٹا دکھایا گیا ہے۔",
                )}
              </p>
            )}
            {!valid ? (
              <p role="alert">
                {t(
                  "اختر فترة صحيحة حتى 31 يومًا",
                  "Select a range up to 31 days",
                  "زیادہ سے زیادہ 31 دن منتخب کریں",
                )}
              </p>
            ) : error && !query.data ? (
              <p role="alert">{error}</p>
            ) : query.isLoading ? (
              <p role="status">
                {t(
                  "جارٍ تحميل الفترات…",
                  "Loading shifts…",
                  "شفٹیں لوڈ ہو رہی ہیں…",
                )}
              </p>
            ) : (
              <>
                {query.data?.truncated && (
                  <p role="alert">
                    {t(
                      "المعروض أول 3000 فترة. قلل نطاق التاريخ.",
                      "Showing 3,000 shifts. Narrow the date range.",
                      "صرف 3000 شفٹیں، مدت کم کریں۔",
                    )}
                  </p>
                )}
                <div className="grid grid-cols-2 gap-2 md:grid-cols-4 xl:grid-cols-8 print:hidden">
                  {cards.map((k) => (
                    <button
                      key={k}
                      disabled={!!k && query.data?.evidenceUnavailable}
                      aria-pressed={status === k && !query.data?.evidenceUnavailable}
                      onClick={() => choose(status === k ? "" : k)}
                      className={
                        "rounded-2xl p-3 text-start border flex flex-col justify-between gap-2 " +
                        (status === k
                          ? "bg-primary text-primary-foreground"
                          : "bg-card")
                      }
                    >
                      <span className="text-xs">
                        {k
                          ? labels[k]
                          : t("جميع الفترات", "All shifts", "تمام شفٹیں")}
                      </span>
                      <b className="text-2xl">
                        {k ? query.data?.evidenceUnavailable ? "—" : (counts[k] ?? 0) : rows.length}
                      </b>
                    </button>
                  ))}
                </div>
                <p className="text-sm text-muted-foreground">
                  {fromDate} — {toDate} ·{" "}
                  {t("الفترات المعروضة", "Filtered shifts", "منتخب شفٹیں")}{" "}
                  {list.length} ·{" "}
                  {t(
                    "الشرطة تعني أن المدة غير مؤكدة. لا يُخصم شيء تلقائيًا.",
                    "A dash indicates unverified time. No automatic deductions.",
                    "ڈیش غیر مصدقہ وقت ہے۔ خودکار کٹوتی نہیں ہوتی۔",
                  )}
                </p>
                {!list.length ? (
                  <p className="p-8 rounded-2xl text-center bg-card">
                    {t(
                      "لا توجد فترات مطابقة",
                      "No matching shifts",
                      "کوئی شفٹ نہیں ملی",
                    )}
                  </p>
                ) : (
                  <section className="overflow-auto rounded-2xl bg-card border">
                    <table className="w-full text-start text-sm">
                      <thead>
                        <tr className="bg-muted/50">
                          {[
                            t(
                              "العامل والفترة",
                              "Worker and shift",
                              "کارکن اور شفٹ",
                            ),
                            fields.supervisor,
                            t("المجدولة", "Planned", "مقررہ"),
                            t("الفعلية", "Observed", "اصل"),
                            t("المدفوعة", "Paid", "بااجرت"),
                            t("الزيادة", "Excess", "زائد"),
                            t(
                              "الحالة والبصمات",
                              "Status and punches",
                              "حالت اور ریکارڈ",
                            ),
                          ].map((label) => (
                            <th
                              key={label}
                              className="text-start whitespace-nowrap p-3"
                            >
                              {label}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {visible.map((r) => (
                          <tr key={r.id} className="border-t align-top">
                            <td className="p-3 min-w-44">
                              <b>
                                {(language === "en"
                                  ? r.nameEn
                                  : language === "ur"
                                    ? r.nameUr
                                    : r.name) || r.name}
                              </b>{" "}
                              · {r.employeeId}
                              <div className="text-xs mt-1 text-muted-foreground">
                                <bdi>{r.workDate}</bdi> ·{" "}
                                <bdi>
                                  {r.startTime.slice(0, 5)} –{" "}
                                  {r.endTime.slice(0, 5)}
                                </bdi>
                              </div>
                            </td>
                            <td className="p-3 min-w-32">
                              {r.supervisor}
                              <div className="text-xs text-muted-foreground">
                                {[r.center, r.department, r.location]
                                  .filter(Boolean)
                                  .join(" · ")}
                              </div>
                            </td>
                            {[
                              r.scheduled,
                              r.observed,
                              r.paid,
                              r.excess || null,
                            ].map((v, i) => (
                              <td className="p-3 tabular-nums" key={i}>
                                {minutes(v)}
                              </td>
                            ))}
                            <td className="p-3 min-w-52">
                              <details>
                                <summary className="cursor-pointer font-medium">
                                  {labels[r.status]}
                                  {r.worked ? " · " + minutes(r.worked) : ""}
                                </summary>
                                {r.movements.map((m, i) => (
                                  <div className="text-xs my-1" key={i}>
                                    {m.type === "break_out"
                                      ? t("خروج", "Out", "روانگی")
                                      : t("عودة", "In", "واپسی")}{" "}
                                    {clock.format(new Date(m.at))}
                                  </div>
                                ))}
                                {!r.movements.length && (
                                  <small>
                                    {t(
                                      "لا توجد حركات استراحة مؤكدة",
                                      "No verified break punches",
                                      "وقفے کا مصدقہ ریکارڈ نہیں",
                                    )}
                                  </small>
                                )}
                                {r.evaluated && (
                                  <div className="text-xs text-muted-foreground">
                                    {t(
                                      "آخر احتساب",
                                      "Last evaluated",
                                      "آخری حساب",
                                    )}{" "}
                                    {new Date(r.evaluated).toLocaleString(
                                      "en-GB",
                                      { timeZone: "Asia/Riyadh" },
                                    )}
                                  </div>
                                )}
                              </details>
                              {r.cases.map((c) => (
                                <Link
                                  key={c.id}
                                  className="block underline mt-1 text-xs"
                                  href={
                                    "/policy-reviews?tab=cases&fromDate=" +
                                    r.workDate +
                                    "&toDate=" +
                                    r.workDate +
                                    "&workerId=" +
                                    r.workerId +
                                    "&caseId=" +
                                    c.id
                                  }
                                >
                                  {reviewKindLabel(c.kind, language)} ·{" "}
                                  {minutes(c.minutes)} ·{" "}
                                  {reviewStatusLabel(c.status, language)}
                                </Link>
                              ))}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </section>
                )}
                {list.length > pageSize && (
                  <div className="flex gap-3 items-center justify-center print:hidden">
                    <Button
                      variant="outline"
                      disabled={!current}
                      onClick={() => setPage(current - 1)}
                    >
                      {t("السابق", "Previous", "پچھلا")}
                    </Button>
                    {current + 1} / {Math.ceil(list.length / pageSize)}
                    <Button
                      disabled={(current + 1) * pageSize >= list.length}
                      onClick={() => setPage(current + 1)}
                    >
                      {t("التالي", "Next", "اگلا")}
                    </Button>
                  </div>
                )}
              </>
            )}
          </>
        )}
      </main>
    </DashboardLayout>
  );
}
