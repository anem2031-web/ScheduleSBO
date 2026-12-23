import { supervisorMessage } from "@/lib/supervisor-message";
import { localizedWorkerName } from "@/lib/localized-data";
import { policyNote } from "@/lib/policy-note";
import { useMemo, useState } from "react";
import { trpc } from "@/lib/trpc";
import { useLanguage } from "@/lib/i18n";
import { normalizeDigits } from "@shared/display-format";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { departureLabel, pickCopy } from "./policy-ui";
import { departureChoices } from "@shared/departure-authorization";
import type { PolicyReviewContext } from "./policy-review-model";

const selectClass =
  "h-10 w-full rounded-md border border-input bg-background px-3 text-sm";
export function PolicyDepartures({
  workerId,
  fromDate: initialFromDate,
  toDate: initialToDate,
}: PolicyReviewContext) {
  const { language } = useLanguage();
  const text = (ar: string, en: string, ur: string) =>
    pickCopy(language, [ar, en, ur]);
  const [fromDate, setFromDate] = useState(initialFromDate);
  const [toDate, setToDate] = useState(initialToDate);
  const [search, setSearch] = useState("");
  const [authorization, setAuthorization] = useState("all");
  const [evidence, setEvidence] = useState("all");
  const [page, setPage] = useState(1);
  const validRange = Boolean(fromDate && toDate && fromDate <= toDate);
  const query = trpc.policies.departures.useQuery(
    { fromDate, toDate, workerId },
    { enabled: validRange, retry: false },
  );
  const items = useMemo(() => {
    const value = normalizeDigits(search).trim().toLocaleLowerCase();
    return (validRange ? (query.data?.items ?? []) : []).filter(
      (row) =>
        (authorization === "all" || row.authorization === authorization) &&
        (evidence === "all" || row.evidence === evidence) &&
        (!value ||
          [row.name, row.nameEn, row.nameUr, row.employeeId].some((field) =>
            normalizeDigits(field ?? "").toLocaleLowerCase().includes(value),
          )),
    );
  }, [query.data?.items, authorization, evidence, search, validRange]);
  const pageCount = Math.max(1, Math.ceil(items.length / 20));
  const currentPage = Math.min(page, pageCount);
  const rows = items.slice((currentPage - 1) * 20, currentPage * 20);
  const observedMinutes = items
    .filter((row) => row.evidence === "observed")
    .reduce((sum, row) => sum + row.minutes, 0);
  const permissionOnlyCount = items.filter(
    (row) => row.evidence === "permission_only",
  ).length;
  const authorizationLabel = (value: string) => departureLabel(value, language);

  return (
    <div className="space-y-5">
      <Card>
        <CardContent className="grid gap-4 pt-5 sm:grid-cols-2 lg:grid-cols-4">
          <div className="space-y-2">
            <Label htmlFor="departures-from">{text("من", "From", "سے")}</Label>
            <Input
              id="departures-from"
              type="date"
              value={fromDate}
              onChange={(e) => {
                setFromDate(e.target.value);
                setPage(1);
              }}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="departures-to">{text("إلى", "To", "تک")}</Label>
            <Input
              id="departures-to"
              type="date"
              min={fromDate}
              value={toDate}
              onChange={(e) => {
                setToDate(e.target.value);
                setPage(1);
              }}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="departures-authorization">
              {text("الإذن", "Authorization", "اجازت")}
            </Label>
            <select
              id="departures-authorization"
              className={selectClass}
              value={authorization}
              onChange={(e) => {
                setAuthorization(e.target.value);
                setPage(1);
              }}
            >
              <option value="all">{text("الكل", "All", "سب")}</option>
              {[...departureChoices, "unclassified"].map((value) => (
                <option key={value} value={value}>
                  {authorizationLabel(value)}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-2">
            <Label htmlFor="departures-evidence">
              {text("إثبات الخروج", "Departure evidence", "روانگی کا ثبوت")}
            </Label>
            <select
              id="departures-evidence"
              className={selectClass}
              value={evidence}
              onChange={(e) => {
                setEvidence(e.target.value);
                setPage(1);
              }}
            >
              <option value="all">{text("الكل", "All", "سب")}</option>
              <option value="observed">
                {text(
                  "مثبت ببصمة أو تصحيح",
                  "Recorded punch or correction",
                  "اندراج یا درستگی سے ثابت",
                )}
              </option>
              <option value="permission_only">
                {text("إذن فقط", "Permission only", "صرف اجازت")}
              </option>
            </select>
          </div>
          <div className="space-y-2 sm:col-span-2 lg:col-span-3">
            <Label htmlFor="departures-search">
              {text(
                "بحث بالاسم أو الرقم الوظيفي",
                "Search by name or employee number",
                "نام یا ملازم نمبر سے تلاش",
              )}
            </Label>
            <Input
              id="departures-search"
              type="search"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
            />
          </div>
          <div className="flex items-end">
            <Button
              className="w-full"
              variant="outline"
              disabled={!validRange || query.isFetching}
              onClick={() => void query.refetch()}
            >
              {text("تحديث", "Refresh", "تازہ کریں")}
            </Button>
          </div>
        </CardContent>
      </Card>
      {!validRange && (
        <p
          role="alert"
          className="rounded-lg border border-destructive/30 p-4 text-sm"
        >
          {text(
            "اختر فترة صحيحة.",
            "Choose a valid date range.",
            "درست تاریخ کی مدت منتخب کریں۔",
          )}
        </p>
      )}
      {query.isLoading && validRange && (
        <p role="status" className="rounded-xl border p-6">
          {text(
            "جارٍ تحميل تقرير الخروج…",
            "Loading departure report…",
            "روانگی کی رپورٹ لوڈ ہو رہی ہے…",
          )}
        </p>
      )}
      {query.isError && validRange && (
        <p
          role="alert"
          className="rounded-lg border border-destructive/30 p-4 text-sm"
        >
          {normalizeDigits(supervisorMessage(query.error.message, language))}
        </p>
      )}
      {query.data?.ready === false && (
        <p
          role="status"
          className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-4 text-sm"
        >
          {text(
            "تقرير الخروج ينتظر تجهيز جداول مركز السياسات.",
            "The departure report awaits policy-center database setup.",
            "روانگی کی رپورٹ کے لیے پالیسی مرکز کا ڈیٹا بیس تیار ہونا ضروری ہے۔",
          )}
        </p>
      )}
      {query.data?.ready && validRange && !query.isError && (
        <>
          {query.data.truncated && (
            <p
              role="status"
              className="rounded-lg border border-amber-500/30 p-4 text-sm"
            >
              {text(
                "النتائج محدودة. ضيّق الفترة لاستعراض بقية السجلات.",
                "Results are limited. Narrow the date range to view other records.",
                "نتائج محدود ہیں۔ دیگر ریکارڈ کے لیے تاریخ کی مدت کم کریں۔",
              )}
            </p>
          )}
          <dl className="grid gap-3 sm:grid-cols-3">
            <div className="rounded-xl border bg-card p-4">
              <dt className="text-sm text-muted-foreground">
                {text("السجلات المعروضة", "Matching records", "مطابق ریکارڈ")}
              </dt>
              <dd className="mt-2 text-xl font-semibold">{items.length}</dd>
            </div>
            <div className="rounded-xl border bg-card p-4">
              <dt className="text-sm text-muted-foreground">
                {text(
                  "مدة الخروج المثبتة",
                  "Observed departure time",
                  "ثابت شدہ روانگی کی مدت",
                )}
              </dt>
              <dd className="mt-2 text-xl font-semibold">
                {Number(observedMinutes.toFixed(2))}{" "}
                {text("دقيقة", "min", "منٹ")}
              </dd>
            </div>
            <div className="rounded-xl border bg-card p-4">
              <dt className="text-sm text-muted-foreground">
                {text(
                  "أذونات تنتظر إثبات الخروج",
                  "Permissions awaiting departure evidence",
                  "روانگی کے ثبوت کی منتظر اجازتیں",
                )}
              </dt>
              <dd className="mt-2 text-xl font-semibold">
                {permissionOnlyCount}
              </dd>
            </div>
          </dl>
          {!items.length ? (
            <p className="rounded-xl border border-dashed p-10 text-center text-muted-foreground">
              {text(
                "لا توجد سجلات تطابق الفلاتر.",
                "No records match these filters.",
                "ان فلٹرز کے مطابق کوئی ریکارڈ نہیں ہے۔",
              )}
            </p>
          ) : (
            <div className="grid gap-4 lg:grid-cols-2">
              {rows.map((row) => (
                <Card key={`${row.source}-${row.id}`}>
                  <CardContent className="space-y-3 pt-5">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div>
                        <a
                          href={`/workers/${row.workerId}`}
                          className="font-semibold hover:underline"
                        >
                          {normalizeDigits(localizedWorkerName(row, language))}
                        </a>
                        <p className="mt-1 text-sm text-muted-foreground">
                          {normalizeDigits(row.employeeId)} ·{" "}
                          <bdi>{row.workDate}</bdi>
                        </p>
                      </div>
                      <Badge
                        variant={
                          row.authorization === "unauthorized"
                            ? "destructive"
                            : "outline"
                        }
                      >
                        {authorizationLabel(row.authorization)}
                      </Badge>
                    </div>
                    <div className="grid gap-3 rounded-lg bg-muted/40 p-3 sm:grid-cols-2">
                      <div>
                        <p className="text-xs text-muted-foreground">
                          {text("الفترة", "Interval", "دورانیہ")}
                        </p>
                        <p className="mt-1">
                          <bdi>
                            {row.startTime?.slice(0, 5) ?? "—"} —{" "}
                            {row.endTime?.slice(0, 5) ?? "—"}
                          </bdi>
                        </p>
                      </div>
                      <div>
                        <p className="text-xs text-muted-foreground">
                          {row.evidence === "observed"
                            ? text(
                                "مدة الخروج المثبتة",
                                "Observed duration",
                                "ثابت شدہ مدت",
                              )
                            : text(
                                "مدة الإذن",
                                "Permission duration",
                                "اجازت کی مدت",
                              )}
                        </p>
                        <p className="mt-1">
                          {Number(row.minutes.toFixed(2))}{" "}
                          {text("دقيقة", "min", "منٹ")}
                        </p>
                      </div>
                    </div>
                    <p className="text-sm font-medium">
                      {row.evidence === "observed"
                        ? text(
                            "الخروج مثبت ببصمة أو تصحيح إداري",
                            "Departure established by a punch or administrative correction",
                            "روانگی اندراج یا انتظامی درستگی سے ثابت ہے",
                          )
                        : text(
                            "إذن فقط — بانتظار إثبات الخروج",
                            "Permission only — awaiting departure evidence",
                            "صرف اجازت — روانگی کے ثبوت کا انتظار",
                          )}
                    </p>
                    <p className="whitespace-pre-wrap text-sm leading-6 text-muted-foreground">
                      {normalizeDigits(row.systemNote ? policyNote(row.reason, language) : row.reason)}
                    </p>
                  </CardContent>
                </Card>
              ))}
            </div>
          )}
          {pageCount > 1 && (
            <nav
              aria-label={text(
                "صفحات تقرير الخروج",
                "Departure report pages",
                "روانگی کی رپورٹ کے صفحات",
              )}
              className="flex items-center justify-center gap-3"
            >
              <Button
                variant="outline"
                disabled={currentPage === 1}
                onClick={() => setPage(currentPage - 1)}
              >
                {text("السابق", "Previous", "پچھلا")}
              </Button>
              <span className="text-sm">
                {currentPage} / {pageCount}
              </span>
              <Button
                variant="outline"
                disabled={currentPage === pageCount}
                onClick={() => setPage(currentPage + 1)}
              >
                {text("التالي", "Next", "اگلا")}
              </Button>
            </nav>
          )}
        </>
      )}
    </div>
  );
}
