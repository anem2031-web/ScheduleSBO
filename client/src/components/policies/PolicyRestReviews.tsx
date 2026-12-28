import { RestEvidenceNotice } from "./RestEvidenceNotice";
import { localizedWorkerName } from "@/lib/localized-data";
import { requiresAttendanceReview } from "@shared/rest-attendance";
import { useMemo, useState } from "react";
import { trpc } from "@/lib/trpc";
import { useLanguage } from "@/lib/i18n";
import { normalizeDigits, formatDateTime } from "@shared/display-format";
import { operationalDate } from "@shared/operational-day";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { approveAndForwardLabel, pickCopy, restMoveLabel } from "./policy-ui";
import type { PolicyReviewContext } from "./policy-review-model";
import { toast } from "sonner";

export function PolicyRestReviews({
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
  const [status, setStatus] = useState("all");
  const [page, setPage] = useState(1);
  const [decision, setDecision] = useState<{
    id: string;
    approved: boolean;
    stage: "supervisor" | "administration";
    workerId: number;
    name: string;
    nameEn?: string | null;
    nameUr?: string | null;
    originalDate: string;
    replacementDate: string;
    restCorrection?: boolean;
  } | null>(null);
  const [reason, setReason] = useState("");
  const today = operationalDate();
  const evidenceDate = decision?.restCorrection ? decision.replacementDate : decision?.originalDate;
  const verifyAttendance = Boolean(decision?.approved && evidenceDate && evidenceDate <= today);
  const evidence = trpc.policies.rest.evidence.useQuery(
    {
      workerId: decision?.workerId ?? 0,
      originalDate: evidenceDate ?? today,
    },
    {
      enabled: verifyAttendance,
      retry: false,
      refetchOnWindowFocus: false,
      refetchOnMount: "always",
    },
  );
  const blocked =
    verifyAttendance &&
    (evidence.isFetching ||
      evidence.isError ||
      !evidence.data ||
      (decision?.stage === "administration" &&
        (decision.restCorrection ? ["partial", "unavailable", "unlinked"].includes(evidence.data.state)
          : requiresAttendanceReview(evidence.data.state))));
  const validRange = Boolean(fromDate && toDate && fromDate <= toDate);
  const query = trpc.policies.rest.list.useQuery(
    { fromDate, toDate, workerId },
    { enabled: validRange, retry: false },
  );
  const utils = trpc.useUtils();
  const decide = trpc.policies.rest.decide.useMutation({
    onSuccess: async (result) => {
      setDecision(null);
      await Promise.all([
        utils.policies.rest.invalidate(),
        utils.schedules.invalidate(),
        utils.shifts.invalidate(),
        utils.operations.invalidate(),
        utils.overtime.invalidate(),
      ]);
      toast.success(
        result.stage === "administration"
          ? text(
              "سُجلت موافقتك وأُرسل الطلب للشؤون الإدارية",
              "Your approval was recorded and sent to administration",
              "منظوری درج کر کے درخواست انتظامیہ کو بھیج دی گئی",
            )
          : text(
              "حُفظ قرار نقل الراحة",
              "Rest-move decision saved",
              "آرام کی منتقلی کا فیصلہ محفوظ ہو گیا",
            ),
      );
    },
    onError: (error) => {
      toast.error(normalizeDigits(error.message));
      if (verifyAttendance) void evidence.refetch();
    },
  });
  const items = useMemo(() => {
    const value = normalizeDigits(search).trim().toLocaleLowerCase();
    return (validRange ? (query.data?.items ?? []) : []).filter(
      (row) =>
        (status === "all" ||
          (row.stage ?? row.status) === status ||
          (status === "attendance" &&
            row.stage &&
            (row.restCorrection ? row.replacementDate : row.originalDate) <= today &&
            (!row.evidence ||
              row.evidence.state === "future" ||
              (row.restCorrection ? row.evidence.state !== "no_punches" : requiresAttendanceReview(row.evidence.state))))) &&
        (!value ||
          [row.name, row.nameEn, row.nameUr, row.employeeId].some((field) =>
            normalizeDigits(field ?? "").toLocaleLowerCase().includes(value),
          )),
    );
  }, [query.data?.items, search, status, validRange, today]);
  const pageCount = Math.max(1, Math.ceil(items.length / 20));
  const currentPage = Math.min(page, pageCount);
  const rows = items.slice((currentPage - 1) * 20, currentPage * 20);
  return (
    <div className="space-y-5">
      <Card>
        <CardContent className="grid gap-4 pt-5 sm:grid-cols-2 lg:grid-cols-4">
          <div className="space-y-2">
            <Label htmlFor="rest-reviews-from">
              {text("من", "From", "سے")}
            </Label>
            <Input
              id="rest-reviews-from"
              type="date"
              value={fromDate}
              onChange={(e) => {
                setFromDate(e.target.value);
                setPage(1);
              }}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="rest-reviews-to">{text("إلى", "To", "تک")}</Label>
            <Input
              id="rest-reviews-to"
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
            <Label htmlFor="rest-reviews-status">
              {text("الحالة", "Status", "حیثیت")}
            </Label>
            <select
              id="rest-reviews-status"
              className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
              value={status}
              onChange={(e) => {
                setStatus(e.target.value);
                setPage(1);
              }}
            >
              <option value="all">
                {text("كل الحالات", "All statuses", "تمام حیثیتیں")}
              </option>
              <option value="attendance">
                {text(
                  "تحتاج مراجعة البصمات",
                  "Attendance review needed",
                  "حاضری کا جائزہ درکار ہے",
                )}
              </option>
              {["supervisor", "administration", "approved", "rejected"].map(
                (value) => (
                  <option key={value} value={value}>
                    {restMoveLabel(value, language)}
                  </option>
                ),
              )}
            </select>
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
          <div className="space-y-2 sm:col-span-2 lg:col-span-4">
            <Label htmlFor="rest-reviews-search">
              {text(
                "بحث بالاسم أو الرقم الوظيفي",
                "Search by name or employee number",
                "نام یا ملازم نمبر سے تلاش",
              )}
            </Label>
            <Input
              id="rest-reviews-search"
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
            "اختر فترة صحيحة.",
            "Choose a valid date range.",
            "درست تاریخ کی مدت منتخب کریں۔",
          )}
        </p>
      )}
      {query.isLoading && validRange && (
        <p role="status" className="rounded-xl border p-6">
          {text(
            "جارٍ تحميل طلبات نقل الراحة…",
            "Loading rest-move requests…",
            "آرام کی منتقلی کی درخواستیں لوڈ ہو رہی ہیں…",
          )}
        </p>
      )}
      {query.isError && validRange && (
        <p
          role="alert"
          className="rounded-lg border border-destructive/30 p-4 text-sm"
        >
          {normalizeDigits(query.error.message)}
        </p>
      )}
      {query.data?.ready === false && (
        <p
          role="status"
          className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-4 text-sm"
        >
          {text(
            "طلبات نقل الراحة تنتظر تجهيز قاعدة بيانات مركز السياسات.",
            "Rest-move requests await policy-center database setup.",
            "آرام کی منتقلی کی درخواستوں کے لیے پالیسی مرکز کا ڈیٹا بیس تیار ہونا ضروری ہے۔",
          )}
        </p>
      )}
      {query.data?.truncated && validRange && (
        <p
          role="status"
          className="rounded-lg border border-amber-500/30 p-3 text-sm"
        >
          {text(
            "المعروض أحدث 500 طلب. ضيّق الفترة لاستعراض بقية السجلات.",
            "Showing the latest 500 requests. Narrow the date range to view other records.",
            "تازہ ترین 500 درخواستیں دکھائی گئی ہیں۔ دیگر ریکارڈ کے لیے تاریخ کی مدت کم کریں۔",
          )}
        </p>
      )}
      {query.data?.ready && validRange && !query.isError && (
        <>
          <p className="text-sm text-muted-foreground">
            {items.length} {text("طلب", "requests", "درخواستیں")}
          </p>
          {!items.length ? (
            <p className="rounded-xl border border-dashed p-10 text-center text-muted-foreground">
              {text(
                "لا توجد طلبات تطابق الفلاتر.",
                "No requests match these filters.",
                "ان فلٹرز کے مطابق کوئی درخواست نہیں۔",
              )}
            </p>
          ) : (
            <div className="grid gap-4 lg:grid-cols-2">
              {rows.map((row) => (
                <Card key={row.id}>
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
                          {normalizeDigits(row.employeeId)}
                        </p>
                      </div>
                      <Badge
                        variant={
                          row.status === "approved" ? "secondary" : "outline"
                        }
                      >
                        {restMoveLabel(row.stage ?? row.status, language)}
                      </Badge>
                    </div>
                    <dl className="grid grid-cols-2 gap-3 rounded-lg bg-muted/40 p-3">
                      <div>
                        <dt className="text-xs text-muted-foreground">
                          {text(
                            "الراحة الأصلية",
                            "Original rest date",
                            "اصل آرام کی تاریخ",
                          )}
                        </dt>
                        <dd className="mt-1">
                          <bdi>{row.originalDate}</bdi>
                        </dd>
                      </div>
                      <div>
                        <dt className="text-xs text-muted-foreground">
                          {text(
                            "الراحة البديلة",
                            "Replacement rest date",
                            "متبادل آرام کی تاریخ",
                          )}
                        </dt>
                        <dd className="mt-1">
                          <bdi>{row.replacementDate}</bdi>
                        </dd>
                      </div>
                    </dl>
                    <p className="whitespace-pre-wrap text-sm leading-6">
                      {normalizeDigits(row.reason)}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {text("تاريخ الطلب", "Requested", "درخواست کی تاریخ")}{" "}
                      {formatDateTime(
                        row.requestedAt,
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
                    {row.decisionNote && (
                      <p className="rounded-lg border p-3 text-sm">
                        {text("القرار", "Decision", "فیصلہ")}{" "}
                        {normalizeDigits(row.decisionNote)}
                      </p>
                    )}
                    {row.restCorrection && <strong className="text-sm">
                      {text("تبديل بأثر رجعي · بصمات يوم الراحة البديل", "Retroactive swap · punches on proposed rest day", "گزشتہ تبدیلی · مجوزہ آرام کے دن کی حاضری")}
                      {" "}<bdi>{row.replacementDate}</bdi>
                    </strong>}
                    <RestEvidenceNotice evidence={row.evidence} restCorrection={row.restCorrection} />
                    {row.restCorrection ? null : row.stage && row.replacementDate < today ? (
                      <p className="text-sm text-amber-700">
                        {text(
                          "مضى اليوم البديل. اختر تاريخًا جديدًا.",
                          "The replacement date has passed. Choose another date.",
                          "متبادل تاریخ گزر گئی۔ نئی تاریخ منتخب کریں۔",
                        )}
                      </p>
                    ) : (
                      row.stage === "administration" && (
                        <p className="text-sm text-muted-foreground">
                          {text(
                            "وافق المشرف. ينتظر الطلب الاعتماد النهائي.",
                            "Supervisor approved. Final approval is pending.",
                            "نگران نے منظوری دے دی۔ حتمی منظوری کا انتظار ہے۔",
                          )}
                        </p>
                      )
                    )}
                    {row.stage && row.canReview && (
                      <div className="flex justify-end gap-2">
                        <Button
                          variant="outline"
                          onClick={() => {
                            setReason("");
                            setDecision({
                              id: row.id,
                              stage: row.stage!,
                              workerId: row.workerId,
                              name: row.name,
                              nameEn: row.nameEn,
                              nameUr: row.nameUr,
                              originalDate: row.originalDate,
                              replacementDate: row.replacementDate,
                              approved: false,
                            });
                          }}
                        >
                          {text(
                            "رفض النقل",
                            "Reject move",
                            "منتقلی مسترد کریں",
                          )}
                        </Button>
                        <Button
                          disabled={!row.restCorrection && row.replacementDate < today}
                          onClick={() => {
                            setReason("");
                            setDecision({
                              id: row.id,
                              stage: row.stage!,
                              workerId: row.workerId,
                              name: row.name,
                              nameEn: row.nameEn,
                              nameUr: row.nameUr,
                              originalDate: row.originalDate,
                              replacementDate: row.replacementDate,
                              restCorrection: row.restCorrection,
                              approved: true,
                            });
                          }}
                        >
                          {row.stage === "supervisor"
                            ? text(
                                "مراجعة للموافقة",
                                "Review for approval",
                                "منظوری کے لیے جائزہ",
                              )
                            : text(
                                "اعتماد النقل",
                                "Approve move",
                                "منتقلی منظور کریں",
                              )}
                        </Button>
                      </div>
                    )}
                  </CardContent>
                </Card>
              ))}
            </div>
          )}
          {pageCount > 1 && (
            <nav
              aria-label={text(
                "صفحات نقل الراحة",
                "Rest-move pages",
                "آرام کی منتقلی کے صفحات",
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
      <Dialog
        open={decision !== null}
        onOpenChange={(open) => {
          if (!open && !decide.isPending) setDecision(null);
        }}
      >
        <DialogContent
          className="max-h-[90dvh] overflow-y-auto"
          dir={language === "en" ? "ltr" : "rtl"}
        >
          <DialogHeader>
            <DialogTitle>
              {decision?.approved
                ? decision.stage === "supervisor"
                  ? text(
                      "موافقة المشرف",
                      "Supervisor approval",
                      "نگران کی منظوری",
                    )
                  : text(
                      "اعتماد نقل الراحة",
                      "Approve rest move",
                      "آرام کی منتقلی منظور کریں",
                    )
                : text(
                    "رفض نقل الراحة",
                    "Reject rest move",
                    "آرام کی منتقلی مسترد کریں",
                  )}
            </DialogTitle>
            <DialogDescription>
              {decision && (
                <>
                  {normalizeDigits(localizedWorkerName(decision, language))} ·{" "}
                  <bdi>
                    {decision.originalDate} ← {decision.replacementDate}
                  </bdi>
                  {decision.approved && decision.restCorrection && (
                    <span className="mt-2 block">
                      {text("ستنقل جميع الفترات إلى", "Move all shifts to", "تمام شفٹیں منتقل کریں")} <bdi>{decision.originalDate}</bdi>.
                      {" "}{text("راجع بصمات يوم الراحة المقترح قبل الاعتماد. ستبقى البصمات محفوظة.",
                        "Check punches on the proposed rest day before approval. Original punches will be retained.",
                        "منظوری سے پہلے مجوزہ آرام کی حاضری چیک کریں۔ اصل پنچ محفوظ رہیں گے۔")} <bdi>{decision.replacementDate}</bdi>
                    </span>
                  )}
                  {decision.approved &&
                    decision.stage === "supervisor" &&
                    !verifyAttendance && (
                      <span className="mt-2 block">
                        {text(
                          "بموافقتك تؤكد أن العامل لم يأخذ الراحة. لن يتغير الجدول حتى اعتماد الشؤون الإدارية.",
                          "By approving you confirm that the worker has not taken this rest day. The schedule changes only after administration approval.",
                          "آپ تصدیق کرتے ہیں کہ کارکن نے آرام نہیں لیا۔ حتمی منظوری تک شیڈول برقرار رہے گا۔",
                        )}
                      </span>
                    )}
                </>
              )}
            </DialogDescription>
          </DialogHeader>
          {verifyAttendance && (
            <RestEvidenceNotice
              restCorrection={decision?.restCorrection}
              evidence={evidence.isError ? null : evidence.data}
              busy={evidence.isFetching}
              onRefresh={() => void evidence.refetch()}
            />
          )}
          <div className="space-y-2">
            <Label htmlFor="rest-review-reason">
              {text("سبب القرار", "Reason for decision", "فیصلے کی وجہ")}
            </Label>
            <Textarea
              id="rest-review-reason"
              required
              minLength={3}
              maxLength={2000}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              disabled={decide.isPending}
              onClick={() => setDecision(null)}
            >
              {text("رجوع", "Back", "واپس")}
            </Button>
            <Button
              disabled={blocked || decide.isPending || reason.trim().length < 3}
              onClick={() => {
                if (decision)
                  decide.mutate({
                    id: decision.id,
                    stage: decision.stage,
                    reviewedEvidence: verifyAttendance
                      ? evidence.data?.state
                      : undefined,
                    approved: decision.approved,
                    reason: reason.trim(),
                  });
              }}
            >
              {decide.isPending
                ? text("جارٍ الحفظ…", "Saving…", "محفوظ ہو رہا ہے…")
                : decision?.approved && decision.stage === "supervisor"
                  ? approveAndForwardLabel(language)
                  : text("حفظ القرار", "Save decision", "فیصلہ محفوظ کریں")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
