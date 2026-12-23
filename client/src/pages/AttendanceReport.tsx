import { useState } from "react";
import { trpc } from "@/lib/trpc";
import { reportLabels } from "@/lib/localized-data";
import { useLanguage } from "@/lib/i18n";
import { riyadhTime } from "@/lib/operational-date";
import { operationalDate } from "@shared/operational-day";
import { addCalendarDays, isCalendarDate } from "@shared/weekly-schedule";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

export default function AttendanceReport({
  period,
  date,
  setDate,
}: {
  period: "today" | "week" | "month";
  date: string;
  setDate: (date: string) => void;
}) {
  const { language } = useLanguage();
  const t = (ar: string, en: string, ur: string) => ({ ar, en, ur })[language];
  const [term, setTerm] = useState(""),
    [filter, setFilter] = useState("all"),
    [limit, setLimit] = useState(50);
  const q = trpc.operations.attendanceReport.useQuery(
    { date, period },
    { staleTime: 60000, retry: false, refetchOnWindowFocus: false,
      refetchInterval: query=>query.state.status==="error"?false:query.state.data?.source==="partial"?2500:false },
  );
  const labels: Record<string, string> = {
    all: t("الكل", "All", "سب"),
    present: t("حضور", "Present", "حاضر"),
    absent: t("غياب معتمد", "Confirmed absence", "تصدیق شدہ غیر حاضری"),
    late: t("تأخير", "Late", "تاخیر"),
    review: t("للمراجعة", "Review", "جائزہ"),
    conflict: t("تعارض غياب", "Absence conflict", "تضاد"),
    rest: t("راحة", "Rest", "آرام"),
    leave: t("إجازة", "Leave", "چھٹی"),
    off: t("دون فترة", "Unscheduled", "بغیر شفٹ"),
    waiting: t("دون تسجيل", "No check-in", "اندراج نہیں"),
    unknown: t("غير متاح", "Unavailable", "دستیاب نہیں"),
  };
  const rows = (q.data?.rows ?? []).map(row => reportLabels(row, language)).filter((x) =>
    [x.name, x.originalName, x.employeeId, x.department, x.originalDepartment]
      .join(" ")
      .toLowerCase()
      .includes(term.trim().toLowerCase()),
  );
  function matches(x: (typeof rows)[number], key: string) {
    return (
      key === "all" ||
      x.status === key ||
      (key === "late" && x.displayLate > 0) ||
      (key === "review" && x.review)
    );
  }
  const count = (k: string) => rows.filter((x) => matches(x, k)).length;
  const visible = rows.filter((x) => matches(x, filter));
  const total = count("present") + count("absent");
  const move = (step: number) => {
    setDate(
      period === "month"
        ? new Date(Date.UTC(+date.slice(0, 4), +date.slice(5, 7) - 1 + step, 1))
            .toISOString()
            .slice(0, 10)
        : addCalendarDays(date, step * (period === "week" ? 7 : 1)),
    );
    setLimit(50);
  };
  const duration = (m: number | null) =>
    m === null
      ? "—"
      : Math.floor(Math.round(m) / 60) + ":" + String(Math.round(m) % 60).padStart(2, "0");
  return (
    <section className="my-5 min-w-0 space-y-4 rounded-3xl bg-card p-4 shadow-sm">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="me-auto text-lg font-bold">
          {t("كشف الحضور", "Attendance report", "حاضری رپورٹ")}{" "}
          <bdi className="text-sm">
            {q.data?.from}
            {q.data && period !== "today" && " — " + q.data.to}
          </bdi>
        </h2>
        <Button variant="outline" onClick={() => move(-1)}>
          {t("السابق", "Previous", "پچھلا")}
        </Button>
        <Input
          className="w-40"
          type="date"
          aria-label={t("تاريخ التقرير", "Report date", "تاریخ")}
          value={date}
          onChange={(e) => {
            if (isCalendarDate(e.target.value)) setDate(e.target.value);
          }}
        />
        <Button variant="outline" onClick={() => move(1)}>
          {t("التالي", "Next", "اگلا")}
        </Button>
        <Button variant="outline" onClick={() => setDate(operationalDate())}>
          {t("اليوم", "Today", "آج")}
        </Button>
        <Button disabled={q.isFetching} onClick={() => void q.refetch()}>
          {q.isFetching ? "…" : t("تحديث", "Refresh", "تازہ کریں")}
        </Button>
      </div>
      {q.isLoading && (
        <p role="status">
          {t("جارٍ تحميل الحضور…", "Loading attendance…", "لوڈ ہو رہا ہے")}
        </p>
      )}
      {q.isError && (
        <p role="alert">
          {t(
            "تعذر تحميل الكشف. اضغط تحديث لإعادة المحاولة.",
            "Could not load report. Refresh to retry.",
            "دوبارہ کوشش کریں",
          )}
        </p>
      )}
      {q.data?.source==="partial" && <p role="status">{t("لم تكتمل قراءة البصمات. إذا توقف التحديث اضغط تحديث للمتابعة.","Incomplete punch scan. Refresh to continue if paused.","بائیومیٹرک ریکارڈ نامکمل ہے۔ جاری رکھنے کے لیے تازہ کریں۔")}</p>}
      {q.data && q.data.source!=="partial" && (
        <>
          {q.data.source!=="ready"&&<p role="alert">{t("مصدر البصمة غير متاح. النتائج من سجلات وردية فقط.","Biometric source unavailable. Wardia records only.","بائیومیٹرک ذریعہ دستیاب نہیں۔ صرف وردیہ ریکارڈ۔")}</p>}
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {["present", "absent", "late", "all"].map((k) => (
              <button
                key={k}
                className="rounded-2xl bg-muted p-4 text-start aria-pressed:bg-primary aria-pressed:text-primary-foreground"
                aria-pressed={filter === k}
                onClick={() => {
                  setFilter(filter === k ? "all" : k);
                  setLimit(50);
                }}
              >
                {k === "all"
                  ? t("معدل الحضور", "Attendance rate", "شرح حاضری")
                  : labels[k]}
                <strong className="block text-2xl">
                  {k === "all"
                    ? total
                      ? ((100 * count("present")) / total).toFixed(1) + "%"
                      : "—"
                    : count(k)}
                </strong>
              </button>
            ))}
          </div>
          <p className="text-xs text-muted-foreground">
            {t(
              "كل سجل يمثل عاملًا في يوم واحد. المعدل يحسب الحضور من مجموع أيام الحضور والغياب المعتمد فقط. المدد بالساعات والدقائق.",
              "One row per worker-day. Rate uses present and confirmed absent days only. Durations in hours and minutes.",
              "ہر اندراج ایک کارکن کا ایک دن ہے۔ شرح صرف حاضری اور تصدیق شدہ غیر حاضری سے ہے۔ دورانیہ گھنٹے اور منٹ۔",
            )}
          </p>
          {rows.some(x => (x.excludedMakeup ?? 0) > 0) && (
            <p className="text-xs text-amber-800">
              {t(
                "البقاء بعد الدوام بقدر التأخير مستبعد من العمل والإضافي. مدة التأخير مسجلة ولا تُخصم ثانية من الساعات المعروضة.",
                "Time stayed late to cover a late arrival is excluded from work and overtime. Do not deduct it again.",
                "تاخیر پوری کرنے کے لیے اضافی قیام کام اور اوور ٹائم میں شامل نہیں۔ اسے دوبارہ منہا نہ کریں۔",
              )}
            </p>
          )}
          {rows.some((x) => x.incomplete) && (
            <p className="text-sm text-amber-800">
              {t(
                "بيانات البصمة غير مكتملة لبعض العمال. راجع الربط ومصدر البصمات.",
                "Some biometric records are incomplete. Check links and source.",
                "کچھ بایومیٹرک ریکارڈ نامکمل ہیں۔",
              )}
            </p>
          )}
          <div className="flex flex-wrap gap-3 items-center">
            <Input
              className="max-w-sm"
              placeholder={t(
                "الاسم أو الرقم الوظيفي أو القسم",
                "Name, ID or department",
                "نام، نمبر یا شعبہ",
              )}
              value={term}
              onChange={(e) => {
                setTerm(e.target.value);
                setLimit(50);
              }}
            />
            <select
              className="rounded-xl border p-2"
              aria-label={t("الحالة", "Status", "حالت")}
              value={filter}
              onChange={(e) => {
                setFilter(e.target.value);
                setLimit(50);
              }}
            >
              {Object.entries(labels).map(([k, v]) => (
                <option key={k} value={k}>
                  {v} ({count(k)})
                </option>
              ))}
            </select>
          </div>
          <div className="overflow-auto max-h-[65vh]">
            <table className="w-full whitespace-nowrap text-sm text-start">
              <thead className="sticky top-0 bg-muted">
                <tr>
                  {[
                    t("العامل", "Worker", "کارکن"),
                    t("التاريخ", "Date", "تاریخ"),
                    t("الحالة", "Status", "حالت"),
                    t("أول دخول", "First in", "آمد"),
                    t("آخر خروج", "Last out", "روانگی"),
                    t("صافي العمل", "Net work", "خالص کام"),
                    t("مع الاستراحة المدفوعة", "With paid breaks", "تنخواہ سمیت وقفے کے ساتھ"),
                    labels.late,
                    t("بقاء مستبعد بعد الدوام", "Excluded after shift", "شفٹ کے بعد غیر شمار شدہ وقت"),
                    t("خروج مبكر", "Early exit", "جلد روانگی"),
                    t("إغلاق مبكر", "Early closure", "جلد بندش"),
                    t("الاستراحة المرصودة", "Observed break", "وقفہ"),
                    t("إضافي محسوب", "Calculated OT", "اضافی"),
                  ].map((h) => (
                    <th key={h} className="p-3 text-start">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {visible.slice(0, limit).map((x) => (
                  <tr className="border-b" key={x.date + "-" + x.id}>
                    <td className="p-3">
                      {x.name}
                      <small className="block">
                        {x.employeeId} · {x.department}
                      </small>
                    </td>
                    <td className="p-3">{x.date}</td>
                    <td className="p-3">
                      {labels[x.status]}
                      {x.review && x.status !== "review" && (
                        <small className="block text-amber-800">
                          {labels.review}
                        </small>
                      )}
                    </td>
                    <td className="p-3">
                      {x.first ? riyadhTime(x.first) : "—"}
                    </td>
                    <td className="p-3">{x.last ? riyadhTime(x.last) : "—"}</td>
                    {[x.minutes, x.includingPaidBreaks, x.displayLate, x.excludedMakeup, x.early, x.pendingEvidence?null:x.closure, x.breaks, x.extra].map(
                      (m, i) => (
                        <td className="p-3 text-start" key={i}>
                          <bdi>{i===7 && x.weekly ? t("أسبوعي","Weekly","ہفتہ وار") : duration(m)}</bdi>
                          {i === 2 && x.provisionalLate && <small className="block">{t("مبدئي", "Provisional", "ابتدائی")}</small>}
                        </td>
                      ),
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {!visible.length && (
            <p>{t("لا توجد سجلات مطابقة", "No matches", "کوئی نتیجہ نہیں")}</p>
          )}
          {visible.length > limit && (
            <Button variant="outline" onClick={() => setLimit(limit + 50)}>
              {t("عرض المزيد", "Show more", "مزید")}
            </Button>
          )}
        </>
      )}
    </section>
  );
}
