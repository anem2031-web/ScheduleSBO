import { supervisorMessage } from "@/lib/supervisor-message";
import { localizedWorkerName } from "@/lib/localized-data";
import { policyNote } from "@/lib/policy-note";
import { useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useSearch } from "wouter";
import type { inferRouterOutputs } from "@trpc/server";
import type { AppRouter } from "../../../server/routers";
import { useAuth } from "@/_core/hooks/useAuth";
import { DashboardLayout } from "@/components/DashboardLayout";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { PolicyDepartures } from "@/components/policies/PolicyDepartures";
import { PolicyRestReviews } from "@/components/policies/PolicyRestReviews";
import { PolicySnapshotChanges } from "@/components/policies/PolicySnapshotChanges";
import {
  POLICY_REPORT_KINDS,
  policyReviewEntry,
  policyReviewSummary,
  type PolicyReportKind,
  type PolicyReviewTab,
} from "@/components/policies/policy-review-model";
import {
  departureLabel,
  pickCopy,
  reviewKindLabel,
  reviewKinds,
  reviewStatusLabel,
  reviewStatuses,
  type ReviewKind,
  type ReviewStatus,
} from "@/components/policies/policy-ui";
import { departureChoices, type DepartureChoice } from "@shared/departure-authorization";
import { useLanguage } from "@/lib/i18n";
import { operationalDate } from "@shared/operational-day";
import { addCalendarDays, sundayOf } from "@shared/weekly-schedule";
import { trpc } from "@/lib/trpc";
import { permits } from "@shared/access-control";
import { normalizeDigits, formatDateTime } from "@shared/display-format";
import { toast } from "sonner";
import { ShiftCorrectionAction } from "@/features/shifts/ShiftCorrectionAction";
import { shiftTimeLabel } from "@/features/shifts/shifts-format";

type ReviewItem =
  inferRouterOutputs<AppRouter>["policies"]["reviews"]["items"][number];
type Decision = "confirmed" | "excused" | "unauthorized_absence" | "corrected" | "refer_overtime" | "refer_salary";
const isBreakCase = (kind: string) => ["break_excess","break_second","break_unplanned"].includes(kind);
const selectClass =
  "h-10 w-full rounded-md border border-input bg-background px-3 text-sm";
const PAGE_SIZE = 20;

export default function PolicyReviews() {
  const { language } = useLanguage();
  const text = (ar: string, en: string, ur: string) =>
    pickCopy(language, [ar, en, ur]);
  const { user } = useAuth();
  const permissions = user?.permissions ?? [];
  const routeSearch = useSearch();
  const [, navigate] = useLocation();
  const entry = useMemo(
    () => policyReviewEntry(routeSearch, operationalDate()),
    [routeSearch],
  );
  const allowed =
    user?.role === "admin" ||
    (["hr_admin", "supervisor", "modifier"].includes(user?.role ?? "") &&
      [
        "schedule:read",
        "settings:read",
        "attendance:read",
        "attendance:approve",
      ].some((code) => permits(permissions, code)));
  const [fromDate, setFromDate] = useState(entry.fromDate);
  const [toDate, setToDate] = useState(entry.toDate);
  const [kind, setKind] = useState<ReviewKind | "all">(entry.kind);
  const [reportKind, setReportKind] = useState<PolicyReportKind>(
    entry.reportKind,
  );
  const [workerId, setWorkerId] = useState<number | undefined>(entry.workerId);
  const [status, setStatus] = useState<ReviewStatus | "all">("all");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [tab, setTab] = useState<PolicyReviewTab>(entry.tab);
  const [selectedId, setSelectedId] = useState<string | null>(entry.caseId);
  const initializedCase = useRef<string | null>(null);
  const [reason, setReason] = useState("");
  const [claim, setClaim] = useState<"present" | "absent" | "">("");
  const [departureAuthorization, setDepartureAuthorization] = useState<
    DepartureChoice | ""
  >("");
  const [decision, setDecision] = useState<Decision | "">("");
  const [checkInTime, setCheckInTime] = useState("");
  const [checkOutTime, setCheckOutTime] = useState("");
  useEffect(() => {
    setTab(entry.tab);
    setKind(entry.kind);
    setReportKind(entry.reportKind);
    setFromDate(entry.fromDate);
    setToDate(entry.toDate);
    setWorkerId(entry.workerId);
    setSelectedId(entry.caseId);
    setPage(1);
    initializedCase.current = null;
  }, [entry]);
  const validRange = Boolean(fromDate && toDate && fromDate <= toDate);
  const activeKind = tab === "breaks" ? "all" : tab === "reports" ? reportKind : kind;
  const reportLabel = (value: PolicyReportKind) =>
    value === "break_issue"
      ? text("مشكلات الاستراحة", "Break issues", "وقفے کے مسائل")
      : value === "missing_punch"
        ? text("البصمات الناقصة", "Missing punches", "نامکمل حاضری اندراجات")
        : reviewKindLabel(value, language);
  const query = trpc.policies.reviews.useQuery(
    {
      fromDate,
      toDate,
      kind: activeKind === "all" ? undefined : activeKind,
      status: tab === "breaks" ? "awaiting_settlement" : status === "all" ? undefined : status,
      workerId,
    },
    {
      enabled: allowed && (tab === "cases" || tab === "reports" || tab === "breaks") && validRange,
      retry: false,
    },
  );
  const history = trpc.policies.history.useQuery(
    { id: selectedId ?? "" },
    { enabled: allowed && selectedId !== null, retry: false },
  );
  const utils = trpc.useUtils();
  const saved = async () => {
    setSelectedId(null);
    await Promise.all([
      utils.policies.reviews.invalidate(),
      utils.policies.breakReport.invalidate(),
      utils.shifts.board.invalidate(),
      utils.shifts.invalidate(),
      utils.attendance.invalidate(),
      utils.schedules.invalidate(),
      utils.operations.invalidate(),
    ]);
    toast.success(
      text(
        "حُفظ الإجراء في سجل الحالة",
        "Action saved in the case history",
        "کارروائی کیس کی تاریخ میں محفوظ ہو گئی",
      ),
    );
  };
  const onError = (error: { message: string }) =>
    toast.error(normalizeDigits(supervisorMessage(error.message, language)));
  const explain = trpc.policies.explain.useMutation({
    onSuccess: saved,
    onError,
  });
  const resolve = trpc.policies.resolve.useMutation({
    onSuccess: saved,
    onError,
  });
  const busy = explain.isPending || resolve.isPending;
  const items = useMemo(() => {
    const value = normalizeDigits(search).trim().toLocaleLowerCase();
    return (validRange ? (query.data?.items ?? []) : []).filter(
      (row) =>
        !value ||
        [row.name, row.nameEn, row.nameUr, row.employeeId, String(row.workerId)].some((field) =>
          normalizeDigits(field ?? "")
            .toLocaleLowerCase()
            .includes(value),
        ),
    );
  }, [query.data?.items, search, validRange]);
  const summary = useMemo(() => policyReviewSummary(items), [items]);
  const summaryCards = [
    { label: text("الحالات", "Cases", "کیس"), value: summary.count },
    { label: text("العمال", "Workers", "کارکن"), value: summary.workers },
    ...(activeKind !== "all"
      ? [
          {
            label: text(
              "دقائق الفوارق المسجلة",
              "Recorded variance minutes",
              "درج شدہ فرق کے منٹ",
            ),
            value: Number((summary.minutesByKind[activeKind] ?? 0).toFixed(2)),
          },
          {
            label: text(
              "تنتظر المعالجة",
              "Awaiting action",
              "کارروائی کا انتظار",
            ),
            value: summary.awaitingExplanation + summary.awaitingHr,
          },
        ]
      : [
          {
            label: text(
              "تنتظر تفسير المشرف",
              "Awaiting supervisor",
              "سپروائزر کا انتظار",
            ),
            value: summary.awaitingExplanation,
          },
          {
            label: text(
              "تنتظر الشؤون الإدارية",
              "Awaiting administration",
              "انتظامیہ کا انتظار",
            ),
            value: summary.awaitingHr,
          },
        ]),
  ];
  const pageCount = Math.max(1, Math.ceil(items.length / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount);
  const rows = items.slice(
    (currentPage - 1) * PAGE_SIZE,
    currentPage * PAGE_SIZE,
  );
  const selected = query.data?.items.find((row) => row.id === selectedId);
  const caseTitle = (row: ReviewItem) => row.makeup
    ? text("محاولة تعويض تأخير", "Late arrival makeup attempt", "تاخیر پوری کرنے کی کوشش")
    : reviewKindLabel(row.kind, language);
  const makeupActions = Boolean(selected?.makeup && selected.status === "awaiting_explanation" &&
    query.data?.canExplain && permits(permissions, "schedule:update"));
  useEffect(() => {
    if (!selected || initializedCase.current === selected.id) return;
    initializedCase.current = selected.id;
    setReason("");
    setClaim("");
    setDepartureAuthorization("");
    setCheckInTime("");
    setCheckOutTime("");
    setDecision(
      selected.kind === "missing_punch"
        ? "corrected"
        : selected.kind === "possible_absence" || isBreakCase(selected.kind)
          ? ""
          : "confirmed",
    );
  }, [selected]);
  const actionable = selected?.status === "awaiting_hr" || selected?.status === "awaiting_settlement";
  const canExplain = Boolean(
    !makeupActions && query.data?.canExplain && selected?.status === "awaiting_explanation",
  );
  const canResolve = Boolean(query.data?.canResolve && actionable);
  const decisionLabel = (value: string) =>
    (
      ({
        refer_salary: text("إحالة لمراجعة الخصم من الراتب","Refer for payroll review","تنخواہ کی کٹوتی کے جائزے کے لیے بھیجیں"),
        refer_overtime: text("إحالة لتسوية رصيد الإضافي","Refer to overtime balance review","اضافی وقت کے تصفیے کے لیے بھیجیں"),
        confirmed: selected && isBreakCase(selected.kind)
          ? text("رفض وإحالة لتسوية الاستراحات","Reject and refer for settlement","مسترد کریں اور تصفیے کے لیے بھیجیں")
          : text(
          "تأكيد الحالة",
          "Confirm the finding",
          "نتیجے کی تصدیق",
        ),
        excused: selected && isBreakCase(selected.kind)
          ? text("اعتماد المدة مدفوعة", "Approve as paid time", "بااجرت منظوری")
          : text("قبول المبرر", "Accept justification", "جواز قبول کریں"),
        unauthorized_absence: text(
          "غياب بدون إذن",
          "Unauthorized absence",
          "بلا اجازت غیر حاضری",
        ),
        corrected: text(
          "تصحيح الحضور",
          "Correct attendance",
          "حاضری درست کریں",
        ),
      }) as Record<string, string>
    )[value] ?? value;
  const openCase = (row: ReviewItem) => {
    initializedCase.current = row.id;
    setSelectedId(row.id);
    setReason("");
    setClaim("");
    setDepartureAuthorization("");
    setCheckInTime("");
    setCheckOutTime("");
    setDecision(
      row.kind === "missing_punch"
        ? "corrected"
        : row.kind === "possible_absence" || isBreakCase(row.kind)
          ? ""
          : "confirmed",
    );
  };
  const decisionOptions: Decision[] =
    selected?.status === "awaiting_settlement"
      ? ["excused","refer_overtime","refer_salary"]
      : selected?.kind === "missing_punch"
      ? ["corrected"]
      : selected?.kind === "possible_absence"
        ? ["unauthorized_absence", "corrected", "excused"]
        : ["confirmed", "excused"];
  const closure = canExplain && !canResolve && selected?.kind === "early" &&
    departureAuthorization === "early_closure";
  const validAction =
    (closure || reason.trim().length >= 3) &&
    (canResolve
      ? decision !== "" &&
        (decision !== "corrected" || Boolean(checkInTime && checkOutTime))
      : canExplain &&
        (selected?.kind !== "possible_absence" || claim !== "") &&
        (selected?.kind !== "early" || departureAuthorization !== ""));
  const submit = () => {
    if (!selected || !validAction) return;
    if (canResolve) {
      if (!decision) return;
      try {
        resolve.mutate({
          id: selected.id,
          issueHash: selected.issueHash,
          decision,
          reason: reason.trim(),
          ...(decision === "corrected"
            ? {
                checkInTime: new Date(`${checkInTime}:00+03:00`).toISOString(),
                checkOutTime: new Date(
                  `${checkOutTime}:00+03:00`,
                ).toISOString(),
              }
            : {}),
        });
      } catch {
        toast.error(
          text(
            "راجع التاريخ والوقت الفعليين بتوقيت الرياض",
            "Check the actual Riyadh dates and times",
            "ریاض کے اصل اوقات اور تاریخ چیک کریں",
          ),
        );
      }
    } else if (canExplain)
      explain.mutate({
        id: selected.id,
        reason: closure ? undefined : reason.trim(),
        ...(selected.kind === "possible_absence" && claim
          ? { attendanceClaim: claim }
          : {}),
        ...(selected.kind === "early" && departureAuthorization
          ? { departureAuthorization }
          : {}),
      });
  };

  const reviewContent = (
    <>
      <Card>
        <CardContent className="grid gap-4 pt-5 sm:grid-cols-2 lg:grid-cols-4">
          <div className="space-y-2">
            <Label htmlFor="review-from">{text("من", "From", "سے")}</Label>
            <Input
              id="review-from"
              type="date"
              value={fromDate}
              onChange={(e) => {
                setFromDate(e.target.value);
                setPage(1);
              }}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="review-to">{text("إلى", "To", "تک")}</Label>
            <Input
              id="review-to"
              type="date"
              min={fromDate}
              value={toDate}
              onChange={(e) => {
                setToDate(e.target.value);
                setPage(1);
              }}
            />
          </div>
          {tab !== "reports" && tab !== "breaks" && (
            <div className="space-y-2">
              <Label htmlFor="review-kind">
                {text("نوع الحالة", "Case type", "کیس کی قسم")}
              </Label>
              <select
                id="review-kind"
                className={selectClass}
                value={kind}
                onChange={(e) => {
                  setKind(e.target.value as ReviewKind | "all");
                  setPage(1);
                }}
              >
                <option value="all">
                  {text("كل الأنواع", "All types", "تمام اقسام")}
                </option>
                {reviewKinds.map((value) => (
                  <option key={value} value={value}>
                    {reviewKindLabel(value, language)}
                  </option>
                ))}
              </select>
            </div>
          )}
          {tab !== "breaks" && <div className="space-y-2">
            <Label htmlFor="review-status">
              {text("الحالة", "Status", "حیثیت")}
            </Label>
            <select
              id="review-status"
              className={selectClass}
              value={status}
              onChange={(e) => {
                setStatus(e.target.value as ReviewStatus | "all");
                setPage(1);
              }}
            >
              <option value="all">
                {text("كل الحالات", "All statuses", "تمام حیثیتیں")}
              </option>
              {reviewStatuses.map((value) => (
                <option key={value} value={value}>
                  {reviewStatusLabel(value, language)}
                </option>
              ))}
            </select>
          </div>}
          <div className="space-y-2 sm:col-span-2 lg:col-span-4">
            <Label htmlFor="review-search">
              {text(
                "بحث بالاسم أو الرقم الوظيفي",
                "Search by name or employee number",
                "نام یا ملازم نمبر سے تلاش",
              )}
            </Label>
            <Input
              id="review-search"
              type="search"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
            />
          </div>
        </CardContent>
      </Card>
      {!validRange && (
        <p
          role="alert"
          className="rounded-lg border border-destructive/30 p-4 text-sm"
        >
          {text(
            "اختر فترة صحيحة؛ تاريخ النهاية يجب ألا يسبق البداية.",
            "Choose a valid range; the end must not precede the start.",
            "درست مدت منتخب کریں؛ اختتام آغاز سے پہلے نہیں ہو سکتا۔",
          )}
        </p>
      )}
      {query.data?.ready === false && (
        <p
          role="status"
          className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-sm"
        >
          {text(
            "قائمة التفسيرات تنتظر تجهيز جداول مركز السياسات في قاعدة البيانات.",
            "The review queue awaits policy-center database setup.",
            "جائزے کی فہرست کے لیے پالیسی مرکز کا ڈیٹا بیس تیار ہونا ضروری ہے۔",
          )}
        </p>
      )}
      {query.data?.truncated && validRange && (
        <p
          role="status"
          className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-sm"
        >
          {text(
            "المعروض أحدث 500 حالة فقط، والإجماليات تخص هذه النتائج. ضيّق الفترة أو اختر نوعًا أو حالة لاستعراض بقية النتائج.",
            "Only the latest 500 cases are shown; totals cover these results. Narrow the date range or select a type or status to view other results.",
            "صرف تازہ ترین 500 کیس دکھائے گئے ہیں؛ مجموعے انہی نتائج کے ہیں۔ دیگر نتائج کے لیے مدت کم کریں یا قسم یا حیثیت منتخب کریں۔",
          )}
        </p>
      )}
      {query.isLoading && validRange && (
        <p role="status" className="rounded-xl border p-6">
          {text("جارٍ تحميل الحالات…", "Loading cases…", "کیس لوڈ ہو رہے ہیں…")}
        </p>
      )}
      {query.isError && validRange && (
        <div
          role="alert"
          className="rounded-xl border border-destructive/30 bg-destructive/5 p-4"
        >
          <p>{normalizeDigits(supervisorMessage(query.error.message, language))}</p>
          <Button
            variant="outline"
            className="mt-3"
            onClick={() => void query.refetch()}
          >
            {text("إعادة المحاولة", "Retry", "دوبارہ کوشش کریں")}
          </Button>
        </div>
      )}
      {query.data?.ready && validRange && !query.isError && (
        <>
          <section
            aria-label={text(
              "إجماليات نتائج البحث الحالية",
              "Totals for current search results",
              "موجودہ تلاش کے نتائج کے مجموعے",
            )}
            className="space-y-2"
          >
            <p className="text-sm font-medium">
              {text(
                "إجماليات نتائج البحث الحالية",
                "Totals for current search results",
                "موجودہ تلاش کے نتائج کے مجموعے",
              )}
            </p>
            <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              {summaryCards.map((card) => (
                <div key={card.label} className="rounded-xl border bg-card p-4">
                  <dt className="text-xs leading-5 text-muted-foreground">
                    {card.label}
                  </dt>
                  <dd className="mt-2 text-2xl font-semibold tabular-nums">
                    {card.value}
                  </dd>
                </div>
              ))}
            </dl>
            {summary.withdrawn > 0 && (
              <p className="text-xs text-muted-foreground">
                {text(
                  "الحالات المسحوبة لا تدخل في إجمالي الدقائق.",
                  "Withdrawn cases are excluded from duration totals.",
                  "واپس لیے گئے کیس دورانیے کے مجموعے میں شامل نہیں ہیں۔",
                )}
              </p>
            )}
          </section>
          {!items.length ? (
            <p className="rounded-xl border border-dashed p-10 text-center text-muted-foreground">
              {text(
                "لا توجد حالات تطابق الفلاتر.",
                "No cases match these filters.",
                "ان فلٹرز کے مطابق کوئی کیس نہیں ہے۔",
              )}
            </p>
          ) : (
            <div className="grid gap-4 lg:grid-cols-2">
              {rows.map((row) => (
                <Card key={row.id}>
                  <CardContent className="space-y-4 pt-5">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div>
                        {user?.role === "supervisor" ? (
                          <strong>{normalizeDigits(localizedWorkerName(row, language))}</strong>
                        ) : <a
                          className="font-semibold hover:underline focus-visible:underline"
                          href={`/workers/${row.workerId}`}
                        >
                          {normalizeDigits(localizedWorkerName(row, language))}
                        </a>}
                        <p className="mt-1 text-sm text-muted-foreground">
                          {text("الرقم الوظيفي", "Employee no.", "ملازم نمبر")}{" "}
                          {normalizeDigits(
                            row.employeeId ?? String(row.workerId),
                          )}{" "}
                          · <bdi>{row.workDate}</bdi>
                        </p>
                      </div>
                      <Badge
                        variant={
                          row.status === "resolved" ? "secondary" : "outline"
                        }
                      >
                        {reviewStatusLabel(row.status, language)}
                      </Badge>
                    </div>
                    <div className="flex items-center justify-between gap-3">
                      <p className="font-medium">
                        {caseTitle(row)}
                      </p>
                      {row.minutes > 0 && (
                        <p className="shrink-0 text-sm">
                          {Number(row.minutes.toFixed(2))}{" "}
                          {text("دقيقة", "min", "منٹ")}
                        </p>
                      )}
                    </div>
                    <p className="text-sm leading-6 text-muted-foreground">
                      {row.makeup
                        ? <>{text("مستبعد من الإضافي", "Excluded from overtime", "اوور ٹائم سے خارج")} · {Number(row.makeup.excludedMinutes.toFixed(2))} {text("دقيقة", "min", "منٹ")}</>
                        : normalizeDigits(policyNote(row.note, language))}
                    </p>
                    {row.departureAuthorization === "early_closure" && (
                      <p>{departureLabel(row.departureAuthorization, language)}</p>
                    )}
                    {row.explanation && (
                      <div className="rounded-lg bg-muted/50 p-3 text-sm">
                        <p className="mb-1 font-medium">
                          {text(
                            "إفادة المشرف",
                            "Supervisor explanation",
                            "سپروائزر کی وضاحت",
                          )}
                          {row.attendanceClaim && (
                            <>
                              {" "}
                              ·{" "}
                              {row.attendanceClaim === "present"
                                ? text("حاضر", "Present", "حاضر")
                                : text(
                                    "غائب — لم يحضر",
                                    "Absent — did not attend",
                                    "غائب — حاضر نہیں ہوا",
                                  )}
                            </>
                          )}
                        </p>
                        <p className="whitespace-pre-wrap leading-6">
                          {normalizeDigits(row.explanation)}
                        </p>
                      </div>
                    )}
                    <div className="flex justify-end">
                      <Button
                        variant={
                          row.status === "resolved" ||
                          row.status === "withdrawn"
                            ? "outline"
                            : "default"
                        }
                        onClick={() => openCase(row)}
                      >
                        {query.data?.canResolve && (row.status === "awaiting_hr" || row.status === "awaiting_settlement")
                          ? text("مراجعة الحالة", "Review case", "کیس کا جائزہ")
                          : query.data?.canExplain &&
                              row.status === "awaiting_explanation"
                            ? row.makeup ? text("مراجعة التأخير", "Review lateness", "تاخیر کا جائزہ") : text(
                                "كتابة التفسير",
                                "Add explanation",
                                "وضاحت درج کریں",
                              )
                            : text(
                                "عرض التفاصيل",
                                "View details",
                                "تفصیلات دیکھیں",
                              )}
                      </Button>
                    </div>
                  </CardContent>
                </Card>
              ))}
            </div>
          )}
          {pageCount > 1 && (
            <nav
              aria-label={text("صفحات الحالات", "Case pages", "کیس کے صفحات")}
              className="flex items-center justify-center gap-3"
            >
              <Button
                variant="outline"
                disabled={currentPage <= 1}
                onClick={() => setPage(currentPage - 1)}
              >
                {text("السابق", "Previous", "پچھلا")}
              </Button>
              <span className="text-sm">
                {currentPage} / {pageCount}
              </span>
              <Button
                variant="outline"
                disabled={currentPage >= pageCount}
                onClick={() => setPage(currentPage + 1)}
              >
                {text("التالي", "Next", "اگلا")}
              </Button>
            </nav>
          )}
        </>
      )}
    </>
  );

  return (
    <DashboardLayout>
      <div
        dir={language === "en" ? "ltr" : "rtl"}
        className="mx-auto max-w-6xl space-y-5"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-2xl font-bold">
            {text(
              "تحتاج إلى تفسيرك",
              "Needs your explanation",
              "آپ کی وضاحت درکار ہے",
            )}
          </h1>
          {allowed && (tab === "cases" || tab === "reports" || tab === "breaks") && (
            <Button
              variant="outline"
              disabled={query.isFetching || !validRange}
              onClick={() => void query.refetch()}
            >
              {text("تحديث", "Refresh", "تازہ کریں")}
            </Button>
          )}
        </div>
        {!allowed ? (
          <p role="alert" className="rounded-xl border p-6">
            {text(
              "هذه الصفحة غير متاحة لصلاحيات حسابك.",
              "You do not have access to this page.",
              "آپ کو اس صفحے تک رسائی کی اجازت نہیں ہے۔",
            )}
          </p>
        ) : (
          <>
            {workerId !== undefined && (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-muted/30 px-4 py-3 text-sm">
                <p>
                  {text(
                    "العرض مقيد بالعامل",
                    "Filtered to worker",
                    "کارکن کے مطابق محدود",
                  )}
                  :{" "}
                  <strong>
                    {normalizeDigits(
                      localizedWorkerName(
                        query.data?.items.find((row) => row.workerId === workerId),
                        language,
                      ) || String(workerId),
                    )}
                  </strong>
                </p>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    const params = new URLSearchParams(routeSearch);
                    params.delete("workerId");
                    params.delete("caseId");
                    params.set("tab", tab);
                    params.set("fromDate", fromDate);
                    params.set("toDate", toDate);
                    if (activeKind !== "all") params.set("kind", activeKind);
                    else params.delete("kind");
                    navigate(`/policy-reviews?${params.toString()}`);
                  }}
                >
                  {text(
                    "إزالة قيد العامل",
                    "Clear worker filter",
                    "کارکن کا فلٹر ہٹائیں",
                  )}
                </Button>
              </div>
            )}
            <Tabs
              value={tab}
              onValueChange={(value) => {
                if (
                  value === "cases" ||
                  value === "reports" ||
                  value === "departures" ||
                  value === "breaks" ||
                  value === "rest"
                ) {
                  setTab(value);
                  setPage(1);
                }
              }}
              dir={language === "en" ? "ltr" : "rtl"}
              className="gap-5"
            >
              <TabsList className="grid h-auto w-full grid-cols-2 rounded-xl p-1 sm:grid-cols-5">
                <TabsTrigger className="min-h-11 whitespace-normal px-2 text-center" value="breaks">
                  {text("تسوية الاستراحات","Break settlements","وقفوں کا تصفیہ")}
                </TabsTrigger>
                <TabsTrigger
                  className="min-h-11 whitespace-normal px-2 text-center"
                  value="cases"
                >
                  {text(
                    "الحالات والتفسيرات",
                    "Cases and explanations",
                    "کیس اور وضاحتیں",
                  )}
                </TabsTrigger>
                <TabsTrigger
                  className="min-h-11 whitespace-normal px-2 text-center"
                  value="departures"
                >
                  {text("تقرير الخروج", "Departure report", "روانگی کی رپورٹ")}
                </TabsTrigger>
                <TabsTrigger
                  className="min-h-11 whitespace-normal px-2 text-center"
                  value="rest"
                >
                  {text("نقل الراحة", "Rest moves", "آرام کی منتقلی")}
                </TabsTrigger>
                <TabsTrigger
                  className="min-h-11 whitespace-normal px-2 text-center"
                  value="reports"
                >
                  {text("التقارير", "Reports", "رپورٹیں")}
                </TabsTrigger>
              </TabsList>
              <TabsContent value="breaks" className="space-y-5">
                <p className="text-sm text-muted-foreground">{text(
                  "المدد المرفوضة بانتظار التسوية. الإحالة تسجّل القرار للمراجعة ولا تخصم تلقائيًا من الراتب أو الإضافي.",
                  "Rejected breaks awaiting settlement. Referrals record a decision for review without automatic deductions.",
                  "مسترد وقفے تصفیے کے منتظر ہیں۔ حوالہ دینے سے خودکار کٹوتی نہیں ہوتی۔")}</p>
                {reviewContent}
              </TabsContent>
              <TabsContent value="cases" className="space-y-5">
                {reviewContent}
              </TabsContent>
              <TabsContent value="reports" className="space-y-5">
                <div
                  role="group"
                  aria-label={text(
                    "أنواع التقارير",
                    "Report types",
                    "رپورٹ کی اقسام",
                  )}
                  className="grid gap-2 sm:grid-cols-2 lg:grid-cols-5"
                >
                  {POLICY_REPORT_KINDS.map((value) => (
                    <Button
                      key={value}
                      variant={reportKind === value ? "default" : "outline"}
                      aria-pressed={reportKind === value}
                      className="h-auto min-h-12 whitespace-normal px-3 py-3 text-center"
                      onClick={() => {
                        setReportKind(value);
                        setPage(1);
                      }}
                    >
                      {reportLabel(value)}
                    </Button>
                  ))}
                </div>
                {reviewContent}
              </TabsContent>
              <TabsContent value="departures">
                <PolicyDepartures
                  key={`${workerId ?? "all"}:${fromDate}:${toDate}`}
                  workerId={workerId}
                  fromDate={fromDate}
                  toDate={toDate}
                />
              </TabsContent>
              <TabsContent value="rest">
                <PolicyRestReviews
                  key={`${workerId ?? "all"}:${fromDate}:${toDate}`}
                  workerId={workerId}
                  fromDate={fromDate}
                  toDate={toDate === operationalDate() && !new URLSearchParams(routeSearch).has("toDate")
                    ? addCalendarDays(sundayOf(toDate), 6)
                    : toDate}
                />
              </TabsContent>
            </Tabs>
            <Dialog
              open={selectedId !== null}
              onOpenChange={(open) => {
                if (!open && !busy) setSelectedId(null);
              }}
            >
              <DialogContent
                className="max-h-[90dvh] overflow-y-auto sm:max-w-xl"
                dir={language === "en" ? "ltr" : "rtl"}
              >
                <DialogHeader>
                  <DialogTitle>
                    {selected
                      ? caseTitle(selected)
                      : text("تفاصيل الحالة", "Case details", "کیس کی تفصیلات")}
                  </DialogTitle>
                  <DialogDescription>
                    {selected && (
                      <>
                        {normalizeDigits(localizedWorkerName(selected, language))} ·{" "}
                        {normalizeDigits(
                          selected.employeeId ?? String(selected.workerId),
                        )}{" "}
                        · <bdi>{selected.workDate}</bdi>
                      </>
                    )}
                  </DialogDescription>
                </DialogHeader>
                {selected ? (
                  <div className="space-y-4">
                    <Badge variant="outline">
                      {reviewStatusLabel(selected.status, language)}
                    </Badge>
                    <p className="text-sm leading-6">
                      {normalizeDigits(policyNote(selected.note, language))}
                    </p>
                    {selected.makeup && (
                      <div className="space-y-2 rounded-lg border bg-muted/40 p-3 text-sm">
                        <p>{text("الجدول المعتمد", "Scheduled", "مقررہ وقت")} · <bdi dir="ltr">{selected.makeup.startTime} – {selected.makeup.endTime}</bdi></p>
                        <p>{text("الحضور والانصراف", "Recorded", "درج وقت")} · <bdi dir="ltr">{shiftTimeLabel(selected.makeup.checkInUtc, language)} – {shiftTimeLabel(selected.makeup.checkOutUtc, language)}</bdi></p>
                        <p>{text("التأخير", "Late", "تاخیر")} {Number(selected.minutes.toFixed(2))} {text("دقيقة", "min", "منٹ")} · {text("مستبعد من الإضافي", "Excluded from overtime", "اوور ٹائم سے خارج")} {Number(selected.makeup.excludedMinutes.toFixed(2))} {text("دقيقة", "min", "منٹ")}</p>
                        {makeupActions && (
                          <ShiftCorrectionAction
                            key={selected.issueHash}
                            workerId={selected.workerId}
                            period={selected.makeup}
                            language={language}
                            makeup={{ id: selected.id, issueHash: selected.issueHash }}
                          />
                        )}
                      </div>
                    )}
                    {selected.explanation && (
                      <div className="rounded-lg bg-muted/50 p-3 text-sm">
                        <p className="mb-1 font-medium">
                          {text(
                            "إفادة المشرف",
                            "Supervisor explanation",
                            "سپروائزر کی وضاحت",
                          )}
                        </p>
                        {selected.attendanceClaim && (
                          <p className="mb-1">
                            {selected.attendanceClaim === "present"
                              ? text("حاضر", "Present", "حاضر")
                              : text(
                                  "غائب — لم يحضر",
                                  "Absent — did not attend",
                                  "غائب — حاضر نہیں ہوا",
                                )}
                          </p>
                        )}
                        <p className="whitespace-pre-wrap leading-6">
                          {normalizeDigits(selected.explanation)}
                        </p>
                      </div>
                    )}
                    {selected.resolution && (
                      <div className="rounded-lg border p-3 text-sm">
                        <p className="font-medium">
                          {decisionLabel(selected.resolution)}
                        </p>
                        <p className="mt-1 whitespace-pre-wrap leading-6">
                          {normalizeDigits(selected.resolutionNote ?? "")}
                        </p>
                      </div>
                    )}
                    {selected.departureAuthorization && (
                      <p className="rounded-lg border p-3 text-sm">
                        {text(
                          "تصنيف الخروج:",
                          "Departure classification:",
                          "روانگی کی درجہ بندی:",
                        )}{" "}
                        {departureLabel(selected.departureAuthorization, language)}
                      </p>
                    )}
                    {history.isLoading && (
                      <p
                        role="status"
                        className="text-sm text-muted-foreground"
                      >
                        {text(
                          "جارٍ تحميل سجل الحالة…",
                          "Loading case history…",
                          "کیس کی تاریخ لوڈ ہو رہی ہے…",
                        )}
                      </p>
                    )}
                    {history.isError && (
                      <p role="alert" className="text-sm text-destructive">
                        {normalizeDigits(supervisorMessage(history.error.message, language))}
                      </p>
                    )}
                    {history.data && history.data.length > 0 && (
                      <details className="rounded-lg border p-3">
                        <summary className="cursor-pointer text-sm font-medium">
                          {text("سجل الحالة", "Case history", "کیس کی تاریخ")}
                        </summary>
                        <ol className="mt-3 space-y-3">
                          {history.data.map((event) => (
                            <li
                              key={event.id}
                              className="border-b pb-3 text-sm last:border-0 last:pb-0"
                            >
                              <p className="font-medium">
                                {(
                                  {
                                    created: text(
                                      "إنشاء الحالة",
                                      "Case created",
                                      "کیس بنایا گیا",
                                    ),
                                    evidence_changed: text(
                                      "تحديث الأدلة",
                                      "Evidence updated",
                                      "شواہد تازہ ہوئے",
                                    ),
                                    explained: text(
                                      "إفادة المشرف",
                                      "Supervisor explanation",
                                      "سپروائزر کی وضاحت",
                                    ),
                                    awaiting_settlement: text("إحالة لتسوية الاستراحة","Referred for settlement","تصفیے کے لیے بھیجا گیا"),
                                    resolved: text(
                                      "قرار الشؤون الإدارية",
                                      "Administration decision",
                                      "انتظامی فیصلہ",
                                    ),
                                    withdrawn: text(
                                      "زالت الحالة بعد التحديث",
                                      "Cleared after update",
                                      "تازہ کاری کے بعد ختم",
                                    ),
                                  } as Record<string, string>
                                )[event.action] ?? event.action}
                              </p>
                              <p className="mt-1 text-xs text-muted-foreground">
                                {formatDateTime(
                                  event.createdAt,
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
                                {event.actorId !== null && (
                                  <>
                                    {" "}
                                    · {text("المستخدم", "User", "صارف")}{" "}
                                    {event.actorId}
                                  </>
                                )}
                              </p>
                              <p className="mt-1 whitespace-pre-wrap leading-6 text-muted-foreground">
                                {normalizeDigits(
                                  event.action === "created" || event.action === "evidence_changed"
                                    ? policyNote(event.reason, language)
                                    : event.reason ?? "",
                                )}
                              </p>
                              <PolicySnapshotChanges
                                before={event.beforeSnapshot}
                                after={event.afterSnapshot}
                                language={language}
                              />
                            </li>
                          ))}
                        </ol>
                      </details>
                    )}
                    {canResolve ? (
                      <>
                        <div className="space-y-2">
                          <Label htmlFor="review-decision">
                            {text(
                              "إجراء الشؤون الإدارية",
                              "Administration action",
                              "انتظامی کارروائی",
                            )}
                          </Label>
                          <select
                            id="review-decision"
                            className={selectClass}
                            value={decision}
                            onChange={(e) =>
                              setDecision(e.target.value as Decision | "")
                            }
                          >
                            {(selected.kind === "possible_absence" || isBreakCase(selected.kind)) && (
                              <option value="">
                                {text(
                                  "اختر الإجراء بعد التحقق",
                                  "Choose an action after verification",
                                  "تصدیق کے بعد کارروائی منتخب کریں",
                                )}
                              </option>
                            )}
                            {decisionOptions.map((value) => (
                              <option key={value} value={value}>
                                {decisionLabel(value)}
                              </option>
                            ))}
                          </select>
                          {decision === "excused" &&
                            selected.kind === "possible_absence" && (
                              <p className="text-xs leading-6 text-muted-foreground">
                                {text(
                                  "يُسجّل طلب الإجازة ويُعتمد في بطاقة العامل أولًا، ثم يُحسم تفسير الحالة هنا.",
                                  "First record and approve the leave in the worker card, then resolve this case here.",
                                  "پہلے کارکن کے کارڈ میں چھٹی درج اور منظور کریں، پھر یہاں کیس کا فیصلہ کریں۔",
                                )}
                              </p>
                            )}
                        </div>
                        {decision === "corrected" && (
                          <fieldset className="space-y-3 rounded-lg border p-3">
                            <legend className="px-2 text-sm">
                              {text(
                                "الأوقات الفعلية — بتوقيت الرياض",
                                "Actual times — Riyadh time",
                                "اصل اوقات — ریاض کا وقت",
                              )}
                            </legend>
                            <div className="space-y-2">
                              <Label htmlFor="review-checkin">
                                {text(
                                  "الدخول الفعلي",
                                  "Actual check-in",
                                  "اصل آمد",
                                )}
                              </Label>
                              <Input
                                id="review-checkin"
                                type="datetime-local"
                                required
                                value={checkInTime}
                                onChange={(e) => setCheckInTime(e.target.value)}
                              />
                            </div>
                            <div className="space-y-2">
                              <Label htmlFor="review-checkout">
                                {text(
                                  "الخروج الفعلي",
                                  "Actual check-out",
                                  "اصل روانگی",
                                )}
                              </Label>
                              <Input
                                id="review-checkout"
                                type="datetime-local"
                                required
                                value={checkOutTime}
                                onChange={(e) =>
                                  setCheckOutTime(e.target.value)
                                }
                              />
                            </div>
                          </fieldset>
                        )}
                      </>
                    ) : (
                      canExplain &&
                      selected.kind === "possible_absence" && (
                        <div className="space-y-2">
                          <Label htmlFor="review-claim">
                            {text(
                              "إفادة الحضور",
                              "Attendance statement",
                              "حاضری کا بیان",
                            )}
                          </Label>
                          <select
                            id="review-claim"
                            className={selectClass}
                            value={claim}
                            onChange={(e) =>
                              setClaim(e.target.value as typeof claim)
                            }
                          >
                            <option value="">
                              {text(
                                "اختر الحالة",
                                "Choose a statement",
                                "حیثیت منتخب کریں",
                              )}
                            </option>
                            <option value="present">
                              {text("حاضر", "Present", "حاضر")}
                            </option>
                            <option value="absent">
                              {text(
                                "غائب — لم يحضر",
                                "Absent — did not attend",
                                "غائب — حاضر نہیں ہوا",
                              )}
                            </option>
                          </select>
                        </div>
                      )
                    )}
                    {canExplain && selected.kind === "early" && (
                      <div className="space-y-2">
                        <Label htmlFor="review-departure-authorization">
                          {text(
                            "هل الخروج بإذن؟",
                            "Was the departure authorized?",
                            "کیا روانگی کی اجازت تھی؟",
                          )}
                        </Label>
                        <select
                          id="review-departure-authorization"
                          className={selectClass}
                          value={departureAuthorization}
                          onChange={(e) =>
                            setDepartureAuthorization(
                              e.target.value as typeof departureAuthorization,
                            )
                          }
                        >
                          <option value="">
                            {text(
                              "اختر التصنيف",
                              "Choose a classification",
                              "درجہ بندی منتخب کریں",
                            )}
                          </option>
                          {departureChoices.map(value => (
                            <option key={value} value={value}>
                              {departureLabel(value, language)}
                            </option>
                          ))}
                        </select>
                      </div>
                    )}
                    {(canExplain || canResolve) && !closure && (
                      <div className="space-y-2">
                        <Label htmlFor="review-reason">
                          {canResolve
                            ? text(
                                "سبب الإجراء",
                                "Reason for action",
                                "کارروائی کی وجہ",
                              )
                            : text(
                                "تفسير المشرف",
                                "Supervisor explanation",
                                "سپروائزر کی وضاحت",
                              )}
                        </Label>
                        <Textarea
                          id="review-reason"
                          required
                          minLength={3}
                          maxLength={2000}
                          value={reason}
                          onChange={(e) => setReason(e.target.value)}
                        />
                      </div>
                    )}
                    <DialogFooter>
                      <Button
                        variant="outline"
                        disabled={busy}
                        onClick={() => setSelectedId(null)}
                      >
                        {text("إغلاق", "Close", "بند کریں")}
                      </Button>
                      {(canExplain || canResolve) && (
                        <Button
                          disabled={busy || !validAction}
                          onClick={submit}
                        >
                          {busy
                            ? text("جارٍ الحفظ…", "Saving…", "محفوظ ہو رہا ہے…")
                            : canResolve
                              ? text(
                                  "حفظ الإجراء",
                                  "Save action",
                                  "کارروائی محفوظ کریں",
                                )
                              : text(
                                  "إرسال للشؤون الإدارية",
                                  "Send to administration",
                                  "انتظامیہ کو بھیجیں",
                                )}
                        </Button>
                      )}
                    </DialogFooter>
                  </div>
                ) : (
                  <p role="status" className="text-sm text-muted-foreground">
                    {query.isLoading
                      ? text(
                          "جارٍ تحميل الحالة…",
                          "Loading case…",
                          "کیس لوڈ ہو رہا ہے…",
                        )
                      : query.isError
                        ? normalizeDigits(supervisorMessage(query.error.message, language))
                        : text(
                            "الحالة لم تعد ضمن النتائج الحالية. حدّث القائمة.",
                            "This case is no longer in the current results. Refresh the list.",
                            "یہ کیس موجودہ نتائج میں نہیں رہا۔ فہرست تازہ کریں۔",
                          )}
                  </p>
                )}
              </DialogContent>
            </Dialog>
          </>
        )}
      </div>
    </DashboardLayout>
  );
}
