import { RestEvidenceNotice } from "./RestEvidenceNotice";
import { useState } from "react";
import { useAuth } from "@/_core/hooks/useAuth";
import { trpc } from "@/lib/trpc";
import { useLanguage } from "@/lib/i18n";
import { permits } from "@shared/access-control";
import { operationalDate } from "@shared/operational-day";
import {
  addCalendarDays,
  isCalendarDate,
  sundayOf,
} from "@shared/weekly-schedule";
import { formatDateTime, normalizeDigits } from "@shared/display-format";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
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
import { toast } from "sonner";

export function WorkerRestMoves({ workerId, initialDate }: { workerId: number; initialDate?:string }) {
  const { user } = useAuth();
  const { language } = useLanguage();
  const text = (ar: string, en: string, ur: string) =>
    pickCopy(language, [ar, en, ur]);
  const allowed =
    user?.role === "admin" ||
    (["hr_admin", "supervisor", "modifier"].includes(user?.role ?? "") &&
      [
        "schedule:read",
        "settings:read",
        "attendance:read",
        "attendance:approve",
      ].some((permission) => permits(user?.permissions ?? [], permission)));
  const today = operationalDate();
  const weekEnd = addCalendarDays(sundayOf(today), 6);
  const [historyStart, setHistoryStart] = useState(() =>
    addCalendarDays(today, -90),
  );
  const historyEnd =
    historyStart < addCalendarDays(weekEnd, -366) ? historyStart : weekEnd;
  const [open, setOpen] = useState(false);
  const [originalDate, setOriginalDate] = useState(today);
  const [replacementDate, setReplacementDate] = useState(() =>
    addCalendarDays(today, 1),
  );
  const [reason, setReason] = useState("");
  const query = trpc.policies.rest.list.useQuery(
    { workerId, fromDate: historyStart, toDate: historyEnd },
    { enabled: allowed && workerId > 0, retry: false },
  );
  const utils = trpc.useUtils();
  const request = trpc.policies.rest.request.useMutation({
    onSuccess: async (result, input) => {
      setOpen(false);
      setHistoryStart(
        input.originalDate < addCalendarDays(today, -90)
          ? input.originalDate
          : addCalendarDays(today, -90),
      );
      await Promise.all([
        utils.policies.rest.invalidate(),
        utils.schedules.invalidate(),
        utils.shifts.invalidate(),
        utils.operations.invalidate(),
        utils.workers.invalidate(),
      ]);
      toast.success(
        result.duplicate
          ? text(
              "يوجد طلب مطابق قيد المراجعة. راجع سجل الراحة.",
              "This request is already pending. Check the rest history.",
              "درخواست پہلے سے زیر جائزہ ہے۔ آرام کا ریکارڈ دیکھیں۔",
            )
          : result.status === "approved"
            ? text(
                "نُقل يوم الراحة وحُفظ سجل التغيير",
                "Rest day moved and recorded",
                "آرام کا دن منتقل اور ریکارڈ محفوظ ہو گیا",
              )
            : result.stage === "supervisor"
              ? text(
                  "أُرسل الطلب لموافقة المشرف",
                  "Sent for supervisor approval",
                  "نگران کی منظوری کے لیے بھیج دیا گیا",
                )
              : text(
                  "سُجلت موافقتك وأُرسل الطلب للشؤون الإدارية",
                  "Your approval was recorded and sent to administration",
                  "آپ کی منظوری درج کر کے درخواست انتظامیہ کو بھیج دی گئی",
                ),
      );
    },
    onError: (error) => toast.error(normalizeDigits(error.message)),
  });
  const importWindow = query.data?.importWindow;
  const importMove = Boolean(
    importWindow &&
    replacementDate < today &&
    originalDate >= importWindow.from &&
    originalDate <= importWindow.to &&
    replacementDate >= importWindow.from &&
    replacementDate <= importWindow.to,
  );
  const verifyAttendance =
    !importMove &&
    isCalendarDate(originalDate) &&
    originalDate >= "1000-01-01" &&
    originalDate <= today;
  const pendingApproval =
    !importMove && (verifyAttendance || replacementDate > weekEnd);
  const approveAsSupervisor = pendingApproval && user?.role === "supervisor";
  const evidence = trpc.policies.rest.evidence.useQuery(
    { workerId, originalDate },
    {
      enabled: open && verifyAttendance && Boolean(query.data?.canRequest),
      retry: false,
      refetchOnWindowFocus: false,
      refetchOnMount: "always",
    },
  );
  const valid = Boolean(
    isCalendarDate(originalDate) &&
    isCalendarDate(replacementDate) &&
    (importMove ||
      (originalDate >= "1000-01-01" &&
        originalDate <= weekEnd &&
        replacementDate >= today)) &&
    originalDate !== replacementDate &&
    reason.trim().length >= 3,
  );
  if (!allowed) return null;

  return (
    <Card dir={language === "en" ? "ltr" : "rtl"}>
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <CardTitle className="text-lg">
            {text(
              "نقل الراحة الأسبوعية",
              "Move weekly rest",
              "ہفتہ وار آرام منتقل کریں",
            )}
          </CardTitle>
          {query.data?.canRequest && (
            <Button
              disabled={!query.data.ready}
              onClick={() => {
                setOriginalDate(initialDate ?? today);
                setReplacementDate(addCalendarDays(initialDate ?? today, 1));
                setReason("");
                setOpen(true);
              }}
            >
              {text("نقل يوم الراحة", "Move rest day", "آرام کا دن منتقل کریں")}
            </Button>
          )}
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {query.isLoading && (
          <p role="status" className="text-sm text-muted-foreground">
            {text(
              "جارٍ تحميل سجل الراحة…",
              "Loading rest history…",
              "آرام کی تاریخ لوڈ ہو رہی ہے…",
            )}
          </p>
        )}
        {query.isError && (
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
        {query.data?.ready === false && (
          <p role="status" className="text-sm text-muted-foreground">
            {text(
              "نقل الراحة ينتظر تجهيز جداول مركز السياسات.",
              "Rest moves await policy-center database setup.",
              "آرام کی منتقلی کے لیے پالیسی مرکز کا ڈیٹا بیس تیار ہونا ضروری ہے۔",
            )}
          </p>
        )}
        {query.data?.ready && query.data.items.length === 0 && (
          <p className="rounded-lg border border-dashed p-5 text-sm text-muted-foreground">
            {text(
              "لا توجد عمليات نقل راحة مسجلة في الفترة الحالية.",
              "No rest moves are recorded in the current range.",
              "موجودہ مدت میں آرام کی کوئی منتقلی درج نہیں۔",
            )}
          </p>
        )}
        {query.data?.items.slice(0, 5).map((row) => (
          <div className="space-y-2 rounded-lg border p-3 text-sm" key={row.id}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p>
                <bdi>{row.originalDate}</bdi> {text("إلى", "to", "سے")}{" "}
                <bdi>{row.replacementDate}</bdi>
              </p>
              <Badge
                variant={row.status === "approved" ? "secondary" : "outline"}
              >
                {restMoveLabel(row.stage ?? row.status, language)}
              </Badge>
            </div>
            <RestEvidenceNotice evidence={row.evidence} />
            <p className="whitespace-pre-wrap leading-6">
              {normalizeDigits(row.reason)}
            </p>
            {row.decisionNote && (
              <p className="text-muted-foreground">
                {text("القرار:", "Decision:", "فیصلہ:")}{" "}
                {normalizeDigits(row.decisionNote)}
              </p>
            )}
            <p className="text-xs text-muted-foreground">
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
          </div>
        ))}
        {query.data?.ready && (
          <Button variant="outline" size="sm" asChild>
            <a
              href={`/policy-reviews?tab=rest&workerId=${workerId}&fromDate=${historyStart}&toDate=${historyEnd}`}
            >
              {text(
                "فتح سجل الراحة والمراجعات",
                "Open rest history and reviews",
                "آرام کی تاریخ اور جائزے کھولیں",
              )}
            </a>
          </Button>
        )}
      </CardContent>
      <Dialog
        open={open}
        onOpenChange={(value) => {
          if (!request.isPending) setOpen(value);
        }}
      >
        <DialogContent
          className="max-h-[90dvh] overflow-y-auto"
          dir={language === "en" ? "ltr" : "rtl"}
        >
          <DialogHeader>
            <DialogTitle>
              {text("نقل يوم الراحة", "Move rest day", "آرام کا دن منتقل کریں")}
            </DialogTitle>
            <DialogDescription>
              {text(
                "اختر يوم الراحة الأصلي واليوم البديل. عند تعويض عمل سابق يُحفظ سجل اليوم الأصلي.",
                "Choose the original rest day and its replacement. Compensatory rest preserves the original work record.",
                "اصل اور متبادل دن منتخب کریں۔ متبادل آرام کی صورت میں کام کا سابقہ ریکارڈ برقرار رہے گا۔",
              )}
            </DialogDescription>
          </DialogHeader>
          <form
            className="space-y-4"
            onSubmit={(event) => {
              event.preventDefault();
              if (valid)
                request.mutate({
                  workerId,
                  originalDate,
                  replacementDate,
                  reason: reason.trim(),
                  approveAsSupervisor,
                });
            }}
          >
            <div className="space-y-2">
              <Label htmlFor={`rest-original-${workerId}`}>
                {text(
                  "يوم الراحة الأصلي",
                  "Original rest day",
                  "اصل آرام کا دن",
                )}
              </Label>
              <Input
                id={`rest-original-${workerId}`}
                type="date"
                required
                min="1000-01-01"
                max={weekEnd}
                value={originalDate}
                onChange={(e) => setOriginalDate(e.target.value)}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor={`rest-replacement-${workerId}`}>
                {text(
                  "يوم الراحة البديل",
                  "Replacement rest day",
                  "متبادل آرام کا دن",
                )}
              </Label>
              <Input
                id={`rest-replacement-${workerId}`}
                type="date"
                required
                min={importWindow?.from ?? today}
                value={replacementDate}
                onChange={(e) => setReplacementDate(e.target.value)}
              />
            </div>
            {verifyAttendance && (
              <RestEvidenceNotice
                evidence={evidence.data}
                busy={evidence.isFetching}
                onRefresh={() => void evidence.refetch()}
              />
            )}
            <p
              role="status"
              className="rounded-lg bg-muted/50 p-3 text-sm leading-6"
            >
              {importMove && importWindow
                ? text(
                    `استثناء للأدمن من ${importWindow.from} إلى ${importWindow.to} ينتهي بنهاية اليوم الأخير بتوقيت الرياض. يُسجّل النقل وسببه، ويُمنع إذا وُجد حضور أو دوام مسجل في اليوم البديل.`,
                    `Admin import from ${importWindow.from} to ${importWindow.to}, expiring at the end of the last day in Riyadh. The move and reason are recorded. Existing attendance or shifts on the new rest day block the move.`,
                    `${importWindow.from} سے ${importWindow.to} تک ایڈمن کی اجازت آخری دن کے اختتام پر ریاض وقت کے مطابق ختم ہوگی۔ تبدیلی اور وجہ محفوظ ہوں گی۔ متبادل دن میں حاضری یا شفٹ ہونے پر تبدیلی ممکن نہیں۔`,
                  )
                : verifyAttendance
                  ? text(
                      "طلب التعويض يمر بموافقة المشرف ثم الشؤون الإدارية. لا تتغير الراحة قبل الاعتماد النهائي.",
                      "Compensatory rest requires supervisor and administration approval. The schedule stays unchanged until then.",
                      "متبادل آرام کے لیے پہلے نگران پھر انتظامیہ کی منظوری ضروری ہے۔",
                    )
                  : approveAsSupervisor
                    ? text(
                        "بموافقتك تؤكد أن العامل لم يأخذ الراحة. يبقى الجدول كما هو حتى تعتمد الشؤون الإدارية النقل.",
                        "By approving you confirm the worker has not taken this rest day. The schedule stays unchanged until administration approves.",
                        "منظوری دے کر آپ تصدیق کرتے ہیں کہ کارکن نے آرام نہیں لیا۔ انتظامیہ کی منظوری تک شیڈول برقرار رہے گا۔",
                      )
                    : pendingApproval
                      ? text(
                          "النقل لأي أسبوع لاحق يحتاج موافقة المشرف ثم الشؤون الإدارية. يبقى الجدول كما هو حتى الاعتماد النهائي.",
                          "Moving rest to any later week needs supervisor approval followed by administration approval. The schedule stays unchanged until final approval.",
                          "آئندہ کسی بھی ہفتے میں منتقلی کے لیے پہلے نگران پھر انتظامیہ کی منظوری ضروری ہے۔ حتمی منظوری تک شیڈول برقرار رہے گا۔",
                        )
                      : text(
                          "النقل داخل الأسبوع الحالي يُنفذ مباشرة بعد الحفظ، مع إشعار الشؤون الإدارية.",
                          "A move within the current week takes effect on saving and notifies administration.",
                          "موجودہ ہفتے میں منتقلی محفوظ کرتے ہی نافذ ہوگی اور انتظامیہ مطلع ہوگی۔",
                        )}
            </p>
            <div className="space-y-2">
              <Label htmlFor={`rest-reason-${workerId}`}>
                {text(
                  "سبب النقل",
                  "Reason for moving rest",
                  "آرام منتقل کرنے کی وجہ",
                )}
              </Label>
              <Textarea
                id={`rest-reason-${workerId}`}
                required
                minLength={3}
                maxLength={2000}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />
            </div>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={request.isPending}
                onClick={() => setOpen(false)}
              >
                {text("رجوع", "Back", "واپس")}
              </Button>
              <Button
                disabled={
                  !valid ||
                  request.isPending ||
                  !query.data?.ready ||
                  (verifyAttendance && evidence.isFetching)
                }
              >
                {request.isPending
                  ? text("جارٍ الحفظ…", "Saving…", "محفوظ ہو رہا ہے…")
                  : approveAsSupervisor
                    ? approveAndForwardLabel(language)
                    : pendingApproval
                      ? text(
                          "إرسال للمشرف",
                          "Send to supervisor",
                          "نگران کو بھیجیں",
                        )
                      : text(
                          "تنفيذ النقل",
                          "Move rest day",
                          "آرام کا دن منتقل کریں",
                        )}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
