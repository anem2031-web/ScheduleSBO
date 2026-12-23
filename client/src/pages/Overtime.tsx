import { supervisorMessage } from "@/lib/supervisor-message";
import { useEffect, useMemo, useState } from "react";
import { useLocation } from "wouter";
import { ChevronLeft, ChevronRight, Plus, RefreshCw } from "lucide-react";
import { useAuth } from "@/_core/hooks/useAuth";
import { DashboardLayout } from "@/components/DashboardLayout";
import { OvertimeGrid } from "@/components/overtime/OvertimeGrid";
import {
  OvertimeDetails,
  type OvertimeDecision,
} from "@/components/overtime/OvertimeDetails";
import { PlannedOvertimeDialog } from "@/components/overtime/PlannedOvertimeDialog";
import {
  durationLabel,
  monthRange,
  overtimeFilters,
  overtimeRows,
  overtimePage,
  OVERTIME_PAGE_SIZE,
  rowMatchesFilter,
  rowNeedsAction,
  type OvertimeCenter,
  type OvertimeFilter,
  type OvertimeRow,
} from "@/components/overtime/overtime-model";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { trpc } from "@/lib/trpc";
import { riyadhDateKey } from "@/lib/operational-date";
import { isCalendarDate } from "@shared/weekly-schedule";
import { normalizeDigits } from "@shared/display-format";
import { useLanguage } from "@/lib/i18n";
import { localizedName, reportLabels } from "@/lib/localized-data";
import { permits } from "@shared/access-control";
import { toast } from "sonner";

const selectClass =
  "h-10 w-full rounded-md border border-input bg-background px-3 text-sm";
function initialWorkerId() {
  const value = Number(
    new URLSearchParams(window.location.search).get("workerId"),
  );
  return Number.isInteger(value) && value > 0 ? value : undefined;
}

function requestedDates() {
  const query = new URLSearchParams(window.location.search);
  const fromDate = query.get("fromDate") ?? "";
  const toDate = query.get("toDate") ?? "";
  if (isCalendarDate(fromDate) && isCalendarDate(toDate) && fromDate <= toDate &&
    Date.parse(toDate) - Date.parse(fromDate) <= 90 * 86400000)
    return { fromDate, toDate };
  return monthRange(riyadhDateKey());
}

export default function Overtime() {
  return <DashboardLayout><OvertimeWorkspace /></DashboardLayout>;
}

export function OvertimeWorkspace({initial}: {initial?:{workerId:number;fromDate:string;toDate:string}}) {
  const { language } = useLanguage();
  const text = (ar: string, en: string, ur: string) =>
    language === "en" ? en : language === "ur" ? ur : ar;
  const filterNames: Record<OvertimeFilter, [string, string]> = {
    all: ["All statuses", "تمام حیثیتیں"],
    actionable: ["Needs your action", "آپ کی کارروائی درکار"],
    supervisor: ["Awaiting supervisor", "سپروائزر کا انتظار"],
    hr: ["Awaiting administration", "انتظامیہ کا انتظار"],
    approved: ["Finally approved", "حتمی منظور شدہ"],
    rejected: ["Rejected", "مسترد"],
    reopened: [
      "Reopened for administration",
      "انتظامیہ کے لیے دوبارہ کھولا گیا",
    ],
  };
  const { user } = useAuth();
  const [, navigate] = useLocation();
  const canRead = permits(user?.permissions ?? [], "overtime:read");
  const initialRange = initial ?? requestedDates();
  const [workerId, setWorkerId] = useState(() => initial?.workerId ?? initialWorkerId());
  const [fromDate, setFromDate] = useState(initialRange.fromDate);
  const [toDate, setToDate] = useState(initialRange.toDate);
  const [search, setSearch] = useState("");
  const [centerId, setCenterId] = useState("");
  const [status, setStatus] = useState<OvertimeFilter>("all");
  const [page, setPage] = useState(1);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const validRange = Boolean(
    fromDate &&
    toDate &&
    fromDate <= toDate &&
    Date.parse(`${toDate}T00:00:00Z`) - Date.parse(`${fromDate}T00:00:00Z`) <=
      93 * 86_400_000,
  );
  const query = trpc.overtime.list.useQuery(
    { workerId, fromDate, toDate },
    { enabled: canRead && validRange },
  );
  const utils = trpc.useUtils();
  const changed = async () => {
    setSelectedKey(null);
    setCreateOpen(false);
    await Promise.all([
      utils.overtime.invalidate(),
      utils.shifts.invalidate(),
      utils.schedules.invalidate(),
      utils.operations.invalidate(),
      utils.attendance.invalidate(),
    ]);
    toast.success(
      text(
        "تم حفظ إجراء العمل الإضافي",
        "Overtime action saved",
        "اوور ٹائم کارروائی محفوظ کر لی گئی",
      ),
    );
  };
  const error = (failure: { message: string }) =>
    toast.error(normalizeDigits(supervisorMessage(failure.message, language)));
  const create = trpc.overtime.create.useMutation({
    onSuccess: changed,
    onError: error,
  });
  const review = trpc.overtime.review.useMutation({
    onSuccess: changed,
    onError: error,
  });
  const decide = trpc.overtime.decide.useMutation({
    onSuccess: changed,
    onError: error,
  });
  const reopen = trpc.overtime.reopen.useMutation({
    onSuccess: changed,
    onError: error,
  });
  const busy =
    create.isPending ||
    review.isPending ||
    decide.isPending ||
    reopen.isPending;
  const rows = useMemo(
    () => overtimeRows(validRange ? query.data : undefined).map(row => reportLabels(row, language)),
    [query.data, validRange, language],
  );
  const centers = useMemo(() => {
    const result = new Map<number, OvertimeCenter>();
    for (const center of query.data?.centers ?? [])
      result.set(center.id, center);
    for (const row of rows)
      if (!result.has(row.costCenterId ?? -1))
        result.set(row.costCenterId ?? -1, {
          id: row.costCenterId ?? -1,
          nameAr: row.costCenterName ?? "مركز غير محدد",
        });
    return Array.from(result.values());
  }, [query.data?.centers, rows]);
  const matching = useMemo(() => {
    const needle = normalizeDigits(search.trim()).toLocaleLowerCase();
    return rows.filter(
      (row) =>
        (!centerId || String(row.costCenterId ?? -1) === centerId) &&
        rowMatchesFilter(row, status) &&
        (!needle ||
          normalizeDigits(`${row.name} ${row.originalName} ${row.employeeId}`)
            .toLocaleLowerCase()
            .includes(needle)),
    );
  }, [rows, centerId, status, search]);
  const pagination = overtimePage(matching, page);
  const totalPages = pagination.totalPages;
  const activePage = pagination.page;
  const visibleRows = pagination.items;
  const selected = rows.find((row) => row.key === selectedKey) ?? null;
  const actionableCount = rows.filter(rowNeedsAction).length;
  const approvedMinutes = matching.reduce(
    (total, row) =>
      total +
      (row.status === "approved" && row.kind === "actual" ? row.minutes : 0),
    0,
  );
  useEffect(() => {
    setPage(1);
    setSelectedKey(null);
  }, [fromDate, toDate, workerId, centerId, status, search]);
  const handleDecision = (row: OvertimeRow, decision: OvertimeDecision) => {
    if (decision.kind === "reopen" && row.id !== null)
      reopen.mutate({ id: row.id, reason: decision.note });
    else if (
      decision.kind === "submit" &&
      row.assignmentId &&
      (row.attendanceId || row.settlementPart)
    )
      create.mutate({
        assignmentId: row.assignmentId,
        attendanceId: row.attendanceId ?? undefined,
        settlementPart: row.settlementPart,
        allocation: decision.allocation,
        overtimeKind: "actual",
        reason: decision.note,
      });
    else if (
      decision.kind === "review" &&
      row.id === null &&
      row.assignmentId &&
      (row.attendanceId || row.settlementPart)
    )
      create.mutate({
        assignmentId: row.assignmentId,
        attendanceId: row.attendanceId ?? undefined,
        settlementPart: row.settlementPart,
        overtimeKind: "actual",
        reason: decision.note,
        initialDecision: decision.approved,
        allocation: decision.allocation,
        confirmedBreakWork: decision.confirmedBreakWork,
      });
    else if (decision.kind === "review" && row.id !== null)
      review.mutate({
        id: row.id,
        confirmedBreakWork: decision.confirmedBreakWork,
        approved: decision.approved,
        note: decision.note,
      });
    else if (decision.kind === "final" && row.id !== null)
      decide.mutate({
        id: row.id,
        approved: decision.approved,
        note: decision.note || undefined,
      });
  };
  return (
      <div dir={language === "en" ? "ltr" : "rtl"} className="space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold">
              {text("العمل الإضافي", "Overtime", "اوور ٹائم")}
            </h1>
            <p className="mt-2 text-sm text-muted-foreground">
              {text(
                "مراجعة الزيادات المخططة والفعلية واعتمادها حسب العامل والفترة ومركز التكلفة.",
                "Review and approve planned and actual overtime by worker, shift and cost center.",
                "ملازم، شفٹ اور لاگت مرکز کے لحاظ سے منصوبہ بند اور حقیقی اوور ٹائم کا جائزہ اور منظوری۔",
              )}
            </p>
          </div>
          {canRead && (
            <div className="flex flex-wrap gap-2">
              <Button
                variant="outline"
                disabled={query.isFetching || busy || !validRange}
                onClick={() => void query.refetch()}
              >
                <RefreshCw
                  className={`ml-2 h-4 w-4 ${query.isFetching ? "animate-spin" : ""}`}
                />
                {text("تحديث", "Refresh", "تازہ کریں")}
              </Button>
              {query.data?.canCreate && (
                <Button disabled={busy} onClick={() => setCreateOpen(true)}>
                  <Plus className="ml-2 h-4 w-4" />
                  {text(
                    "طلب زيادة مخططة",
                    "Request planned overtime",
                    "منصوبہ بند اوور ٹائم کی درخواست",
                  )}
                </Button>
              )}
            </div>
          )}
        </div>
        {!canRead ? (
          <p className="rounded-xl border p-6 text-sm">
            {text(
              "هذه الصفحة غير متاحة لصلاحيات حسابك.",
              "Your account cannot access this page.",
              "آپ کے اکاؤنٹ کو اس صفحے تک رسائی حاصل نہیں۔",
            )}
          </p>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                variant={status === "all" ? "default" : "outline"}
                onClick={() => setStatus("all")}
              >
                {text("جميع الطلبات", "All requests", "تمام درخواستیں")}{" "}
                <span className="mr-2 tabular-nums">{rows.length}</span>
              </Button>
              <Button
                size="sm"
                variant={status === "actionable" ? "default" : "outline"}
                onClick={() => setStatus("actionable")}
              >
                {text(
                  "تحتاج إجراء منك",
                  "Needs your action",
                  "آپ کی کارروائی درکار",
                )}{" "}
                <span className="mr-2 tabular-nums">{actionableCount}</span>
              </Button>
              {workerId && !initial && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setWorkerId(undefined);
                    navigate("/overtime");
                  }}
                >
                  {text(
                    "عرض جميع العمال",
                    "Show all workers",
                    "تمام ملازمین دکھائیں",
                  )}
                </Button>
              )}
            </div>
            <div className="grid gap-3 rounded-xl border bg-card p-4 sm:grid-cols-2 xl:grid-cols-5">
              <div className="space-y-2">
                <Label htmlFor="overtime-from">
                  {text("من تاريخ", "From date", "تاریخ سے")}
                </Label>
                <Input
                  id="overtime-from"
                  type="date"
                  value={fromDate}
                  onChange={(event) => setFromDate(event.target.value)}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="overtime-to">
                  {text("إلى تاريخ", "To date", "تاریخ تک")}
                </Label>
                <Input
                  id="overtime-to"
                  type="date"
                  value={toDate}
                  onChange={(event) => setToDate(event.target.value)}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="overtime-search">
                  {text("العامل", "Worker", "ملازم")}
                </Label>
                <Input
                  id="overtime-search"
                  type="search"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  placeholder={text(
                    "اسم العامل أو رقمه",
                    "Worker name or number",
                    "ملازم کا نام یا نمبر",
                  )}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="overtime-center">
                  {text("مركز التكلفة", "Cost center", "لاگت مرکز")}
                </Label>
                <select
                  id="overtime-center"
                  className={selectClass}
                  value={centerId}
                  onChange={(event) => setCenterId(event.target.value)}
                >
                  <option value="">
                    {text("جميع المراكز", "All centers", "تمام مراکز")}
                  </option>
                  {centers.map((center) => (
                    <option key={center.id} value={center.id}>
                      {normalizeDigits(localizedName(center, language))}
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-2">
                <Label htmlFor="overtime-status">
                  {text("الحالة", "Status", "حیثیت")}
                </Label>
                <select
                  id="overtime-status"
                  className={selectClass}
                  value={status}
                  onChange={(event) =>
                    setStatus(event.target.value as OvertimeFilter)
                  }
                >
                  {overtimeFilters.map((filter) => (
                    <option key={filter.value} value={filter.value}>
                      {text(filter.label, ...filterNames[filter.value])}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            {!validRange && (
              <p role="alert" className="text-sm text-destructive">
                {text(
                  "اختر تاريخ بداية ونهاية صحيحين، لمدة لا تتجاوز 93 يومًا.",
                  "Choose valid start and end dates within 93 days.",
                  "93 دن کے اندر درست آغاز اور اختتامی تاریخ منتخب کریں۔",
                )}
              </p>
            )}
            {query.isError && (
              <p
                role="alert"
                className="rounded-lg border border-destructive/50 p-4 text-sm text-destructive"
              >
                {normalizeDigits(supervisorMessage(query.error.message, language))}
              </p>
            )}
            {query.data &&
              "weeklyRows" in query.data &&
              !!query.data.weeklyRows?.length && (
                <details open className="rounded-xl border bg-card p-4">
                  <summary className="cursor-pointer font-bold">
                    {text(
                      "تسوية الإضافي الأسبوعي",
                      "Weekly overtime settlement",
                      "ہفتہ وار اوور ٹائم",
                    )}
                  </summary>
                  <p className="py-2 text-sm">
                    {text(
                      "اختر من القائمة أدناه فترة الزيادة وحدد دقائقها. الفترات تشترك في رصيد أسبوعي واحد.",
                      "Choose a shift below and allocate minutes from the shared weekly balance.",
                      "نیچے شفٹ منتخب کریں اور ہفتہ وار بیلنس سے منٹ درج کریں۔",
                    )}
                  </p>
                  <div className="max-h-80 overflow-auto">
                    <table className="w-full whitespace-nowrap text-start text-sm">
                      <thead>
                        <tr>
                          {[
                            text("العامل", "Worker", "ملازم"),
                            text("الأحد", "Sunday", "اتوار"),
                            text("المطلوب", "Target", "مطلوبہ"),
                            text("الحضور", "Attendance", "حاضری"),
                            text("الإجازة", "Leave", "چھٹی"),
                            text("تعويض", "Comp.", "معاوضہ"),
                            text(
                              "إضافي يومي مستبعد",
                              "Daily OT excluded",
                              "یومیہ اضافی",
                            ),
                            text("المحتسب", "Total", "کل"),
                            text("العجز", "Deficit", "کمی"),
                            text("الإضافي", "Overtime", "اضافی"),
                            text("متاح للتبرير", "Available", "دستیاب"),
                          ].map((h) => (
                            <th key={h} className="p-2 text-start">
                              {h}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {query.data.weeklyRows
                          .map(row => reportLabels(row, language))
                          .filter(
                            (w) =>
                              (!centerId ||
                                String(w.costCenterId) === centerId) &&
                              [w.name, w.originalName].join(" ")
                                .toLowerCase()
                                .includes(search.trim().toLowerCase()),
                          )
                          .map((w) => (
                            <tr
                              className="border-t"
                              key={w.workerId + "-" + w.start}
                            >
                              <td className="p-2">{w.name}</td>
                              <td>{w.start}</td>
                              {[
                                w.target,
                                w.attendance,
                                w.leave,
                                w.compensation,
                                w.daily,
                                w.total,
                                ...(w.closed && !w.blocked
                                  ? [w.deficit, w.extra, w.remaining]
                                  : []),
                              ].map((v, i) => (
                                <td
                                  key={i}
                                  className="p-2 text-start"
                                  dir="ltr"
                                >
                                  {Math.floor(v / 60)}:
                                  {String(v % 60).padStart(2, "0")}
                                </td>
                              ))}
                              {(!w.closed || w.blocked) && (
                                <td colSpan={3}>
                                  {!w.closed
                                    ? text(
                                        "الأسبوع جارٍ",
                                        "In progress",
                                        "جاری",
                                      )
                                    : text(
                                        "مراجعة الحضور أو الإضافي اليومي",
                                        "Review attendance or daily overtime",
                                        "حاضری کا جائزہ",
                                      )}
                                </td>
                              )}
                            </tr>
                          ))}
                      </tbody>
                    </table>
                  </div>
                </details>
              )}
            <OvertimeGrid
              rows={visibleRows}
              centers={centers}
              loading={query.isLoading && validRange}
              onOpen={(row) => setSelectedKey(row.key)}
            />
            <div className="flex flex-wrap items-center justify-between gap-3 text-xs text-muted-foreground">
              <p>
                {text(
                  "كل صف لزيادة واحدة في فترة ومركز محددين · (+1) اليوم التالي · ساعة 1 ودقيقة 30 = مدة 01:30.",
                  "Each row is one overtime request for a shift and center · (+1) means the next day · 1 hour 30 minutes = 01:30.",
                  "ہر قطار ایک شفٹ اور مرکز کے اضافی وقت کی ہے · (+1) اگلا دن · 1 گھنٹہ 30 منٹ = 01:30۔",
                )}
              </p>
              <p>
                {text(
                  "إجمالي المعتمد ضمن الفلاتر:",
                  "Approved total for selected filters:",
                  "منتخب فلٹرز میں منظور شدہ کل:",
                )}{" "}
                <span className="font-semibold text-foreground">
                  {durationLabel(approvedMinutes, language)}
                </span>
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-sm text-muted-foreground">
                {text("عرض", "Showing", "دکھائے جا رہے ہیں")}{" "}
                {matching.length
                  ? (activePage - 1) * OVERTIME_PAGE_SIZE + 1
                  : 0}
                –{Math.min(activePage * OVERTIME_PAGE_SIZE, matching.length)}{" "}
                {text("من", "of", "از")} {matching.length} ·{" "}
                {OVERTIME_PAGE_SIZE}{" "}
                {text("صفًا لكل صفحة", "rows per page", "قطاریں فی صفحہ")}
              </p>
              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={activePage <= 1}
                  onClick={() => setPage(activePage - 1)}
                >
                  <ChevronRight className="ml-1 h-4 w-4" />
                  {text("السابق", "Previous", "پچھلا")}
                </Button>
                <span className="px-2 text-sm tabular-nums">
                  {activePage} / {totalPages}
                </span>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={activePage >= totalPages}
                  onClick={() => setPage(activePage + 1)}
                >
                  {text("التالي", "Next", "اگلا")}
                  <ChevronLeft className="mr-1 h-4 w-4" />
                </Button>
              </div>
            </div>
          </>
        )}
        <OvertimeDetails
          row={selected}
          busy={busy}
          onClose={() => setSelectedKey(null)}
          onDecide={handleDecision}
        />
        <PlannedOvertimeDialog
          open={createOpen}
          initialWorkerId={workerId}
          busy={busy}
          onClose={() => setCreateOpen(false)}
          onSubmit={(input) =>
            create.mutate({ ...input, overtimeKind: "planned" })
          }
        />
      </div>
  );
}
