import { useMemo, useState } from "react";
import { useAuth } from "@/_core/hooks/useAuth";
import { trpc } from "@/lib/trpc";
import { useLanguage } from "@/lib/i18n";
import { permits } from "@shared/access-control";
import { operationalDate } from "@shared/operational-day";
import { addCalendarDays, isCalendarDate } from "@shared/weekly-schedule";
import { formatDateTime, normalizeDigits } from "@shared/display-format";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { pickCopy } from "./policy-ui";
import { WorkerDutySummary } from "@/components/workers/WorkerDutySummary";
import type { WorkerHistoryValue } from "../../../../server/modules/policies/policy-worker-history";

const selectClass =
  "h-10 w-full rounded-md border border-input bg-background px-3 text-sm";
type Props = { workerId: number; fromDate?: string; toDate?: string };

export function WorkerPolicyHistory({
  workerId,
  fromDate: initialFrom,
  toDate: initialTo,
}: Props) {
  const { user } = useAuth();
  const { language } = useLanguage();
  const text = (ar: string, en: string, ur: string) =>
    pickCopy(language, [ar, en, ur]);
  const allowed =
    user?.role === "admin" ||
    (["hr_admin", "supervisor", "modifier"].includes(user?.role ?? "") &&
      permits(user?.permissions ?? [], "workers:read") &&
      permits(user?.permissions ?? [], "schedule:read"));
  const [fromDate, setFromDate] = useState(
    () => initialFrom ?? addCalendarDays(operationalDate(), -90),
  );
  const [toDate, setToDate] = useState(() => initialTo ?? operationalDate());
  const [kind, setKind] = useState("all");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const validRange =
    isCalendarDate(fromDate) &&
    isCalendarDate(toDate) &&
    toDate >= fromDate &&
    toDate <= addCalendarDays(fromDate, 366);
  const query = trpc.policies.workerHistory.useQuery(
    { workerId, fromDate, toDate },
    { enabled: allowed && workerId > 0 && validRange, retry: false },
  );
  const items = useMemo(() => {
    const term = normalizeDigits(search).trim().toLocaleLowerCase();
    return (validRange ? (query.data?.items ?? []) : []).filter(
      (row) =>
        (kind === "all" || row.kind === kind) &&
        (!term ||
          [row.reason, row.actor.name, row.date].some((value) =>
            normalizeDigits(value ?? "")
              .toLocaleLowerCase()
              .includes(term),
          )),
    );
  }, [query.data?.items, kind, search, validRange]);
  const pages = Math.max(1, Math.ceil(items.length / 10)),
    currentPage = Math.min(page, pages);
  const kinds = {
    hours: text("ساعات العمل", "Required hours", "مطلوبہ اوقات"),
    rest_day: text("الراحة المعتادة", "Usual rest day", "معمول کا آرام"),
    schedule: text("فترات الجدول", "Scheduled periods", "شیڈول کے ادوار"),
  };
  const weekday = (day: number | null | undefined) =>
    day === null || day === undefined
      ? text("بدون يوم ثابت", "No fixed day", "کوئی مقررہ دن نہیں")
      : ([
          text("الأحد", "Sunday", "اتوار"),
          text("الاثنين", "Monday", "پیر"),
          text("الثلاثاء", "Tuesday", "منگل"),
          text("الأربعاء", "Wednesday", "بدھ"),
          text("الخميس", "Thursday", "جمعرات"),
          text("الجمعة", "Friday", "جمعہ"),
          text("السبت", "Saturday", "ہفتہ"),
        ][day] ?? "—");
  const duration = (minutes: number) =>
    `${Math.floor(minutes / 60)} ${text("س", "h", "گھنٹے")} ${minutes % 60} ${text("د", "min", "منٹ")}`;
  const status = (value: string) =>
    ({
      planned: text("مخطط", "Planned", "منصوبہ بند"),
      confirmed: text("مؤكد", "Confirmed", "تصدیق شدہ"),
      completed: text("مكتمل", "Completed", "مکمل"),
      cancelled: text("ملغى", "Cancelled", "منسوخ"),
      transferred: text("منقول", "Transferred", "منتقل"),
    })[value] ?? text("تغيير حالة", "Status change", "حیثیت کی تبدیلی");
  const valueView = (value: WorkerHistoryValue | null) => {
    if (!value)
      return (
        <p className="text-muted-foreground">
          {text(
            "غير محفوظ في السجل",
            "Not recorded in history",
            "تاریخ میں محفوظ نہیں",
          )}
        </p>
      );
    if (value.periods)
      return value.periods.length === 0 ? (
        <p className="text-muted-foreground">
          {text("لا توجد فترات", "No periods", "کوئی دورانیہ نہیں")}
        </p>
      ) : (
        <div className="space-y-3">
          {value.periods.map((period, index) => {
            const destinations = [
              period.costCenterName,
              period.locationName,
              period.departmentName,
              period.jobTitleName,
            ].filter(Boolean);
            const hasDetail =
              period.startTime ||
              period.endTime ||
              period.status ||
              period.shiftCode ||
              period.plannedMinutes !== null ||
              period.breakMinutes !== null ||
              destinations.length ||
              period.supervisorName;
            return (
              <div
                key={index}
                className="space-y-1 border-s-2 border-border ps-3"
              >
                {(period.startTime || period.endTime) && (
                  <p className="font-medium">
                    <bdi>
                      {period.startTime ?? "—"} – {period.endTime ?? "—"}
                    </bdi>
                  </p>
                )}
                {period.status && <p>{status(period.status)}</p>}
                {period.shiftCode && (
                  <p>
                    {text("الفترة:", "Period:", "دورانیہ:")}{" "}
                    <bdi>{period.shiftCode}</bdi>
                  </p>
                )}
                {period.plannedMinutes !== null && (
                  <p>
                    {text("عمل:", "Work:", "کام:")}{" "}
                    {duration(period.plannedMinutes)}
                  </p>
                )}
                {period.breakMinutes !== null && (
                  <p>
                    {text("استراحة:", "Break:", "وقفہ:")} {period.breakMinutes}{" "}
                    {text("دقيقة", "min", "منٹ")}
                  </p>
                )}
                {destinations.length > 0 && (
                  <p className="text-muted-foreground">
                    {destinations.join(" · ")}
                  </p>
                )}
                {period.supervisorName && (
                  <p className="text-muted-foreground">
                    {text("المشرف:", "Supervisor:", "نگران:")}{" "}
                    {period.supervisorName}
                  </p>
                )}
                {!hasDetail && (
                  <p className="text-muted-foreground">
                    {text(
                      "لم تُحفظ تفاصيل الفترة في هذا السجل",
                      "Period details were not recorded in this entry",
                      "اس اندراج میں دورانیے کی تفصیل محفوظ نہیں",
                    )}
                  </p>
                )}
              </div>
            );
          })}
        </div>
      );
    return (
      <div className="space-y-1">
        {value.requiredMinutes !== undefined && (
          <WorkerDutySummary
            requiredMinutes={value.requiredMinutes}
            hoursIncludeBreak={value.hoursIncludeBreak}
            breakMinutes={value.breakMinutes}
            showUnknown
          />
        )}
        {Object.hasOwn(value, "weeklyRestDay") && (
          <p>
            {text("الراحة:", "Rest:", "آرام:")} {weekday(value.weeklyRestDay)}
          </p>
        )}
      </div>
    );
  };
  if (!allowed) return null;
  return (
    <Card dir={language === "en" ? "ltr" : "rtl"}>
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <CardTitle className="text-lg">
            {text(
              "سجل تغييرات الدوام",
              "Work schedule change history",
              "کام کے شیڈول کی تبدیلیوں کی تاریخ",
            )}
          </CardTitle>
          <Button
            variant="outline"
            size="sm"
            disabled={!validRange || query.isFetching}
            onClick={() => void query.refetch()}
          >
            {text("تحديث", "Refresh", "تازہ کریں")}
          </Button>
        </div>
      </CardHeader>
      <CardContent className="space-y-5">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="space-y-2">
            <Label htmlFor={`history-from-${workerId}`}>
              {text(
                "من يوم العمل / السريان",
                "From work / effective date",
                "کام / نفاذ کی تاریخ سے",
              )}
            </Label>
            <Input
              id={`history-from-${workerId}`}
              type="date"
              value={fromDate}
              onChange={(event) => {
                setFromDate(event.target.value);
                setPage(1);
              }}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor={`history-to-${workerId}`}>
              {text("إلى", "To", "تک")}
            </Label>
            <Input
              id={`history-to-${workerId}`}
              type="date"
              min={fromDate}
              value={toDate}
              onChange={(event) => {
                setToDate(event.target.value);
                setPage(1);
              }}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor={`history-kind-${workerId}`}>
              {text("نوع التغيير", "Change type", "تبدیلی کی قسم")}
            </Label>
            <select
              id={`history-kind-${workerId}`}
              className={selectClass}
              value={kind}
              onChange={(event) => {
                setKind(event.target.value);
                setPage(1);
              }}
            >
              <option value="all">{text("الكل", "All", "سب")}</option>
              {Object.entries(kinds).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-2">
            <Label htmlFor={`history-search-${workerId}`}>
              {text(
                "السبب أو منفّذ التغيير",
                "Reason or changed by",
                "وجہ یا تبدیل کرنے والا",
              )}
            </Label>
            <Input
              id={`history-search-${workerId}`}
              value={search}
              onChange={(event) => {
                setSearch(event.target.value);
                setPage(1);
              }}
            />
          </div>
        </div>
        {!validRange && (
          <p role="alert" className="text-sm text-destructive">
            {text(
              "اختر فترة صحيحة لا تزيد على سنة",
              "Choose a valid range of up to one year",
              "ایک سال تک کی درست مدت منتخب کریں",
            )}
          </p>
        )}
        {query.isLoading && validRange && (
          <p role="status" className="text-sm text-muted-foreground">
            {text(
              "جارٍ تحميل السجل…",
              "Loading history…",
              "تاریخ لوڈ ہو رہی ہے…",
            )}
          </p>
        )}
        {query.isError && validRange && (
          <div role="alert" className="space-y-2">
            <p className="text-sm text-destructive">
              {normalizeDigits(query.error.message)}
            </p>
            <Button
              size="sm"
              variant="outline"
              onClick={() => void query.refetch()}
            >
              {text("إعادة المحاولة", "Retry", "دوبارہ کوشش کریں")}
            </Button>
          </div>
        )}
        {query.data?.ready === false && validRange && (
          <p role="status" className="text-sm text-muted-foreground">
            {text(
              "السجل ينتظر تجهيز جداول مركز السياسات",
              "History awaits policy-center database setup",
              "تاریخ کے لیے پالیسی مرکز کا ڈیٹا بیس تیار ہونا ضروری ہے",
            )}
          </p>
        )}
        {validRange && query.data?.ready && (
          <>
            {query.data.baseline && (
              <div className="rounded-lg bg-muted/50 p-3 text-sm">
                <p className="mb-2 font-medium">
                  {text(
                    "الإعداد قبل بداية الفترة",
                    "Settings before the range",
                    "مدت سے پہلے کی ترتیب",
                  )}
                </p>
                {valueView(query.data.baseline)}
              </div>
            )}
            {query.data.truncated && (
              <p
                role="status"
                className="rounded-lg border border-amber-400/40 bg-amber-500/5 p-3 text-sm"
              >
                {text(
                  "السجل محدود بأحدث 200 تغيير. اختر فترة أقصر لاستعراض بقية التغييرات.",
                  "History is limited to the latest 200 changes. Narrow the date range to review more.",
                  "تاریخ تازہ ترین 200 تبدیلیوں تک محدود ہے۔ مزید کے لیے مدت مختصر کریں۔",
                )}
              </p>
            )}
            {items.length === 0 && (
              <p className="rounded-lg border border-dashed p-5 text-sm text-muted-foreground">
                {text(
                  "لا توجد تغييرات مطابقة للفترة والفلاتر",
                  "No changes match this range and filters",
                  "اس مدت اور فلٹر سے کوئی تبدیلی نہیں ملی",
                )}
              </p>
            )}
            {items
              .slice((currentPage - 1) * 10, currentPage * 10)
              .map((row) => (
                <article
                  key={row.id}
                  className="space-y-3 rounded-xl border p-4 text-sm"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="space-y-1">
                      <Badge variant="secondary">{kinds[row.kind]}</Badge>
                      <p className="pt-1 font-medium">
                        {text(
                          "يوم العمل / السريان:",
                          "Work / effective date:",
                          "کام / نفاذ کی تاریخ:",
                        )}{" "}
                        <bdi>{row.date}</bdi>
                      </p>
                      <p className="text-xs text-muted-foreground">
                        {text("وقت التغيير:", "Changed at:", "تبدیلی کا وقت:")}{" "}
                        {formatDateTime(
                          row.changedAt,
                          {
                            timeZone: "Asia/Riyadh",
                            dateStyle: "medium",
                            timeStyle: "short",
                          },
                          language === "en"
                            ? "en-GB"
                            : language === "ur"
                              ? "ur-PK"
                              : "ar-SA",
                        )}
                      </p>
                    </div>
                    <p>
                      {text("بواسطة:", "By:", "بذریعہ:")}{" "}
                      {row.actor.id === 0
                        ? text("النظام", "System", "نظام")
                        : (row.actor.name ??
                          text(
                            "حساب غير متاح",
                            "Account unavailable",
                            "اکاؤنٹ دستیاب نہیں",
                          ))}
                    </p>
                  </div>
                  {row.reason && (
                    <p className="whitespace-pre-wrap leading-6">
                      {normalizeDigits(row.reason)}
                    </p>
                  )}
                  <div className="grid gap-3 md:grid-cols-2">
                    <section className="space-y-2 rounded-lg bg-muted/35 p-3">
                      <h4 className="font-medium text-muted-foreground">
                        {text("قبل", "Before", "پہلے")}
                      </h4>
                      {valueView(row.before)}
                    </section>
                    <section className="space-y-2 rounded-lg border border-primary/15 bg-primary/5 p-3">
                      <h4 className="font-medium">
                        {text("بعد", "After", "بعد")}
                      </h4>
                      {valueView(row.after)}
                    </section>
                  </div>
                </article>
              ))}
            {items.length > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
                <p>
                  {items.length} {text("تغيير", "changes", "تبدیلیاں")} ·{" "}
                  {currentPage} / {pages}
                </p>
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={currentPage <= 1}
                    onClick={() => setPage(currentPage - 1)}
                  >
                    {text("السابق", "Previous", "پچھلا")}
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={currentPage >= pages}
                    onClick={() => setPage(currentPage + 1)}
                  >
                    {text("التالي", "Next", "اگلا")}
                  </Button>
                </div>
              </div>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}

export default WorkerPolicyHistory;
