import { useState } from "react";
import { monthlyClosures } from "@shared/early-closure";
import { trpc } from "@/lib/trpc";
import { reportLabels } from "@/lib/localized-data";
import { useLanguage } from "@/lib/i18n";
import { riyadhTime } from "@/lib/operational-date";
import { isCalendarDate } from "@shared/weekly-schedule";
import { operationalDate } from "@shared/operational-day";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

export function elapsedTime(minutes: number | null) {
  if (minutes == null) return "—";
  const seconds = Math.round(minutes * 60);
  const two = (n: number) => String(n).padStart(2, "0");
  return (
    Math.floor(seconds / 3600) +
    ":" +
    two(Math.floor(seconds / 60) % 60) +
    (seconds % 60 ? ":" + two(seconds % 60) : "")
  );
}

export default function TimeReport({
  date,
  setDate,
}: {
  date: string;
  setDate: (date: string) => void;
}) {
  const { language } = useLanguage();
  const t = (ar: string, en: string, ur: string) => ({ ar, en, ur })[language];
  const [period, setPeriod] = useState<"today" | "week" | "month">("week");
  const [term, setTerm] = useState("");
  const [filter, setFilter] = useState("all");
  const [limit, setLimit] = useState(50);
  const query = trpc.operations.timeReport.useQuery(
    { date, period },
    {
      staleTime: 0,
      retry: false,
      refetchOnWindowFocus: true,
      refetchInterval: (q) =>
        q.state.status === "error"
          ? false
          : q.state.data?.source === "partial"
            ? 2500
            : q.state.data?.rows.some((r) => r.pending)
              ? 60000
              : false,
    },
  );
  const data = query.data;
  const fields = {
    closure: t("خروج بسبب الإغلاق المبكر","Early closure","جلد بندش"),
    observedLate: t("التأخير الفعلي", "Arrival delay", "اصل تاخیر"),
    late: t("التأخير بعد السماح", "Counted late", "مہلت کے بعد تاخیر"),
    excluded: t("مستبعد من الإضافي", "Excluded from OT", "اوور ٹائم سے خارج"),
    extra: t("الزيادة المرصودة", "Observed extra time", "اضافی وقت"),
    approved: t(
      "إضافي فعلي معتمد",
      "Approved actual OT",
      "منظور شدہ اوور ٹائم",
    ),
  };
  const keys = Object.keys(fields) as (keyof typeof fields)[];
  const labeledRows = (data?.rows ?? []).map(row => reportLabels(row, language));
  const rows = labeledRows.filter(
    (row) =>
      [row.name, row.originalName, row.employeeId, row.department, row.originalDepartment]
        .join(" ")
        .toLowerCase()
        .includes(term.trim().toLowerCase()) &&
      (filter === "all" ||
        (filter === "pending"
          ? row.pending
          : (row[filter as keyof typeof fields] ?? 0) > 0)),
  );
  const pending = rows.filter((r) => r.pending).length;
  const visibleWorkers = new Set(rows.map(r=>r.workerId));
  const settlement = period === "month" ? monthlyClosures(labeledRows)
    .filter(r=>visibleWorkers.has(r.workerId) && r.closure>0) : [];
  const time = (m: number | null) => (
    <bdi dir="ltr" className="tabular-nums">
      {elapsedTime(m)}
    </bdi>
  );
  return (
    <section className="my-4 rounded-3xl bg-card p-4 space-y-4 min-w-0">
      <div className="flex gap-2 flex-wrap items-center">
        <h2 className="text-lg font-bold me-auto">
          {t("التأخير والإضافي", "Lateness & overtime", "تاخیر اور اوور ٹائم")}
        </h2>
        <select
          className="rounded-xl border p-2"
          value={period}
          aria-label={t("المدة", "Range", "مدت")}
          onChange={(e) => {
            setPeriod(e.target.value as typeof period);
            setLimit(50);
          }}
        >
          <option value="today">{t("يومي", "Daily", "روزانہ")}</option>
          <option value="week">{t("أسبوعي", "Weekly", "ہفتہ وار")}</option>
          <option value="month">{t("شهري", "Monthly", "ماہانہ")}</option>
        </select>
        <Input
          className="w-40"
          type="date"
          value={date}
          aria-label={t("تاريخ التقرير", "Report date", "تاریخ")}
          onChange={(e) => {
            if (isCalendarDate(e.target.value)) {
              setDate(e.target.value);
              setLimit(50);
            }
          }}
        />
        <Button variant="outline" onClick={() => setDate(operationalDate())}>
          {t("اليوم", "Today", "آج")}
        </Button>
        <Button
          disabled={query.isFetching}
          onClick={() => void query.refetch()}
        >
          {t("تحديث", "Refresh", "تازہ کریں")}
        </Button>
      </div>
      {query.isError ? (
        <p role="alert">
          {t(
            "تعذر تحميل التقرير. أعد التحديث.",
            "Could not load report. Retry.",
            "رپورٹ دوبارہ لوڈ کریں۔",
          )}
        </p>
      ) : !data || data.source === "partial" ? (
        <p role="status">
          {t(
            "جارٍ استكمال البصمات تلقائيًا…",
            "Loading punch records…",
            "حاضری کی تفصیل لوڈ ہو رہی ہے…",
          )}
        </p>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <bdi dir="ltr" className="me-auto text-sm">
              {data.from} — {data.to}
            </bdi>
            <Input
              className="max-w-xs"
              value={term}
              type="search"
              placeholder={t(
                "الاسم أو الرقم الوظيفي أو القسم",
                "Name, ID or department",
                "نام، نمبر یا شعبہ",
              )}
              onChange={(e) => {
                setTerm(e.target.value);
                setLimit(50);
              }}
            />
            <select
              value={filter}
              className="rounded-xl border p-2"
              aria-label={t("تصفية", "Filter", "فلٹر")}
              onChange={(e) => {
                setFilter(e.target.value);
                setLimit(50);
              }}
            >
              <option value="all">{t("الكل", "All", "سب")}</option>
              {keys.map((key) => (
                <option key={key} value={key}>
                  {fields[key]}
                </option>
              ))}
              <option value="pending">
                {t("غير مكتمل", "Incomplete", "نامکمل")}
              </option>
            </select>
          </div>
          {(pending > 0 || data.source !== "ready") && (
            <p className="text-sm text-amber-800" role="status">
              {t(
                "القراءة غير مكتملة. تستبعد الإجماليات الأوقات غير المؤكدة، وتظهر قرارات الاعتماد المسجلة بشكل مستقل.",
                "Incomplete evidence is excluded from totals. Recorded approvals are shown independently.",
                "غیر مکمل اوقات مجموعے میں شامل نہیں۔ منظور شدہ وقت الگ ہے۔",
              )}{" "}
              ({pending})
            </p>
          )}
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {(["late", "extra", "approved","closure"] as const).map((key) => {
              const available = rows.filter((r) => r[key] != null);
              const total = available.reduce(
                (sum, r) => sum + (r[key] ?? 0),
                0,
              );
              return (
                <div className="rounded-2xl border p-3" key={key}>
                  <p className="text-sm">{fields[key]}</p>
                  <strong className="text-xl">
                    {time(available.length ? total : null)}
                  </strong>
                  {!!available.length && (
                    <small className="ms-2">
                      {Number(total.toFixed(2))} {t("دقيقة", "min", "منٹ")}
                    </small>
                  )}
                </div>
              );
            })}
          </div>
          {!!settlement.length && <section className="rounded-xl border p-3">
            <h3 className="font-bold">{t("تسوية الإغلاق المبكر للشهر","Monthly closure settlement","ماہانہ بندش کا حساب")}</h3>
            <p className="text-xs text-muted-foreground">{t("حسب السجلات المتاحة للشهر كاملًا قبل تصفية الأيام. تتحدّث التسوية عند اكتمال البصمات والاعتمادات.","Based on available monthly records before day filters. Updated as attendance and approvals arrive.","دستیاب ماہانہ ریکارڈ کے مطابق، دنوں کی چھانٹی سے پہلے۔")}</p>
            <div className="overflow-x-auto"><table className="w-full whitespace-nowrap text-sm">
              <thead><tr>{[t("العامل","Worker","کارکن"),fields.approved,fields.closure,t("المخصوم من الإضافي","Offset","کٹوتی"),t("صافي الإضافي","Net OT","خالص اضافی"),t("إغلاق مدفوع","Paid closure","بااجرت بندش")].map(h=><th key={h} className="text-start p-2">{h}</th>)}</tr></thead>
              <tbody>{settlement.map(r=><tr key={r.workerId} className="border-t">
                <td className="p-2">{r.name} · {r.employeeId} {r.pending && t("(مبدئي)","(provisional)","(عارضی)")}</td>
                {[r.approved,r.closure,r.offset,r.net,r.paid].map((v,i)=><td key={i} className="p-2">{time(v)}</td>)}
              </tr>)}</tbody>
            </table></div>
          </section>}
          <p className="text-xs text-muted-foreground">
            {t(
              "المدد بالساعات والدقائق، وتظهر الثواني عند وجودها. الزيادة المرصودة بعد استبعاد تعويض التأخير، وقد تختلف عن المعتمد بسبب التسوية الأسبوعية أو قرارات المراجعة.",
              "Durations show hours and minutes, plus seconds when present. Observed extra excludes lateness offsets. Weekly settlement and review decisions can change approved time.",
              "مدت گھنٹوں اور منٹوں میں، ضرورت پر سیکنڈ بھی۔ اضافی وقت میں تاخیر کا ازالہ شامل نہیں۔ ہفتہ وار تصفیہ الگ ہے۔",
            )}
          </p>
          <div className="overflow-x-auto">
            <table className="w-full whitespace-nowrap text-sm">
              <thead>
                <tr className="bg-muted/50">
                  {[
                    t("العامل", "Worker", "ملازم"),
                    t("التاريخ", "Date", "تاریخ"),
                    t("أول دخول", "First in", "پہلی آمد"),
                    t("آخر خروج", "Last out", "آخری روانگی"),
                    ...Object.values(fields),
                  ].map((h) => (
                    <th key={h} className="text-start p-3">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.slice(0, limit).map((r) => (
                  <tr key={r.date + "/" + r.workerId} className="border-b">
                    <td className="p-3">
                      {r.name}
                      <small className="block">
                        {r.employeeId} · {r.department}
                      </small>
                    </td>
                    <td className="p-3">
                      {r.date}
                      {r.pending && (
                        <small className="block text-amber-800">
                          {t("غير مكتمل", "Incomplete", "نامکمل")}
                        </small>
                      )}
                    </td>
                    <td className="p-3">
                      {r.first ? riyadhTime(r.first) : "—"}
                    </td>
                    <td className="p-3">{r.last ? riyadhTime(r.last) : "—"}</td>
                    {keys.map((key) => (
                      <td key={key} className="p-3">
                        {key==="extra" && r.weekly ? t("أسبوعي","Weekly","ہفتہ وار") : time(r[key])}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {!rows.length && (
            <p>
              {t(
                "لا توجد سجلات مطابقة",
                "No matching records",
                "کوئی ریکارڈ نہیں",
              )}
            </p>
          )}
          {rows.length > limit && (
            <Button variant="outline" onClick={() => setLimit(limit + 50)}>
              {t("عرض المزيد", "Show more", "مزید")}
            </Button>
          )}
        </>
      )}
    </section>
  );
}
