import { useState } from "react";
import { useAuth } from "@/_core/hooks/useAuth";
import { trpc } from "@/lib/trpc";
import { riyadhDateKey } from "@/lib/operational-date";
import { operationalDate } from "@shared/operational-day";
import { normalizeDigits } from "@shared/display-format";
import { permits } from "@shared/access-control";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { toast } from "sonner";
import { useLanguage } from "@/lib/i18n";

const selectStyle =
  "h-10 w-full rounded-md border border-input bg-background px-3 text-sm";
type LeaveKind = "sick" | "annual" | "emergency" | "permission";
type LeaveScope = "day" | "period" | "interval";
type Form = {
  requestId?: number;
  leaveKind: LeaveKind;
  leaveScope: LeaveScope;
  assignmentId: string;
  policyManaged: boolean;
  startDate: string;
  endDate: string;
  startTime: string;
  endTime: string;
  reason: string;
};
const initialForm = (policyManaged: boolean): Form => ({
  leaveKind: "sick",
  leaveScope: "day",
  assignmentId: "",
  policyManaged,
  startDate: policyManaged ? operationalDate() : riyadhDateKey(),
  endDate: policyManaged ? operationalDate() : riyadhDateKey(),
  startTime: "08:00",
  endTime: "09:00",
  reason: "",
});
type Decision = {
  id: number;
  action: "approve" | "reject" | "cancel";
  kind: string;
  policyManaged: boolean;
  scope: LeaveScope | null;
};

export function WorkerAbsences({ workerId, initialDate }: { workerId?: number; initialDate?:string }) {
  const { user } = useAuth();
  const { language } = useLanguage();
  const text = (ar: string, en: string, ur: string) =>
    language === "en" ? en : language === "ur" ? ur : ar;
  const kinds: Record<LeaveKind, string> = {
    sick: text("إجازة مرضية", "Sick leave", "بیماری کی چھٹی"),
    annual: text("إجازة سنوية", "Annual leave", "سالانہ چھٹی"),
    emergency: text("إجازة طارئة", "Emergency leave", "ہنگامی چھٹی"),
    permission: text("استئذان", "Time-off permission", "عارضی اجازت"),
  };
  const statuses = {
    pending: text("بانتظار الاعتماد", "Awaiting approval", "منظوری کا انتظار"),
    approved: text("معتمد", "Approved", "منظور شدہ"),
    rejected: text("مرفوض", "Rejected", "مسترد"),
    cancelled: text("ملغى", "Cancelled", "منسوخ"),
  };
  const scopeLabel = (scope: string | null | undefined) =>
    scope === "period"
      ? text("وردية محددة", "One shift", "مخصوص شفٹ")
      : scope === "interval"
        ? text(
            "خروج خلال الدوام",
            "Time away during a shift",
            "شفٹ کے دوران روانگی",
          )
        : text("يوم كامل", "Full day", "پورا دن");
  const permissions = user?.permissions;
  const canRead =
    user?.role === "admin" ||
    (permissions
      ? permits(permissions, "leave:read")
      : ["hr_admin", "supervisor", "modifier"].includes(user?.role ?? ""));
  const canReadSchedule =
    user?.role === "admin" || permits(permissions ?? [], "schedule:read");
  const [fromDate, setFromDate] = useState(
    () => `${riyadhDateKey().slice(0, 7)}-01`,
  );
  const [toDate, setToDate] = useState(() => {
    const d = new Date(`${riyadhDateKey()}T00:00:00Z`);
    d.setUTCMonth(d.getUTCMonth() + 3);
    return d.toISOString().slice(0, 10);
  });
  const [form, setForm] = useState<Form | null>(null);
  const [decision, setDecision] = useState<Decision | null>(null);
  const [note, setNote] = useState("");
  const [permissionMode, setPermissionMode] = useState<"excused" | "make_up">(
    "excused",
  );
  const utils = trpc.useUtils();
  const validRange = Boolean(fromDate && toDate && toDate >= fromDate);
  const query = trpc.leaves.list.useQuery(
    { workerId, fromDate, toDate },
    { enabled: canRead && validRange },
  );
  const policyActive = query.data?.policyActive ?? false;
  const assignmentQuery = trpc.schedules.listAssignments.useQuery(
    { workerId, workDate: form?.startDate, includeCancelled: false },
    {
      enabled: Boolean(
        canReadSchedule &&
        workerId &&
        form?.policyManaged &&
        form.leaveScope === "period" &&
        form.startDate,
      ),
    },
  );
  const invalidate = async () => {
    await Promise.all([
      utils.leaves.invalidate(),
      utils.schedules.invalidate(),
      utils.operations.invalidate(),
      utils.shifts.invalidate(),
      utils.policies.invalidate(),
    ]);
  };
  const onError = (error: { message: string }) =>
    toast.error(normalizeDigits(error.message));
  const saved = async () => {
    setForm(null);
    toast.success(
      text(
        "تم حفظ الطلب وبانتظار اعتماد صاحب الصلاحية",
        "Request saved and awaiting approval",
        "درخواست محفوظ، منظوری کا انتظار",
      ),
    );
    await invalidate();
  };
  const create = trpc.leaves.create.useMutation({ onSuccess: saved, onError });
  const update = trpc.leaves.update.useMutation({ onSuccess: saved, onError });
  const decide = trpc.leaves.decide.useMutation({
    onSuccess: async () => {
      setDecision(null);
      toast.success(
        text(
          "تم تسجيل قرار المراجعة",
          "Review decision recorded",
          "جائزے کا فیصلہ محفوظ",
        ),
      );
      await invalidate();
    },
    onError,
  });
  const cancel = trpc.leaves.cancel.useMutation({
    onSuccess: async () => {
      setDecision(null);
      toast.success(
        text(
          "تم إلغاء الطلب؛ راجع جدول العامل عند الحاجة لإعادة جدولة فتراته",
          "Request cancelled; review the schedule if rescheduling is needed",
          "درخواست منسوخ؛ ضرورت ہو تو شیڈول کا جائزہ لیں",
        ),
      );
      await invalidate();
    },
    onError,
  });
  const saving = create.isPending || update.isPending;
  const needsTimes =
    form &&
    (form.policyManaged
      ? form.leaveScope === "interval"
      : form.leaveKind === "permission");
  const needsOneDate =
    form &&
    (form.policyManaged
      ? form.leaveScope !== "day"
      : form.leaveKind === "permission");
  const selectedAssignment = assignmentQuery.data?.find(
    (row) => row.id === Number(form?.assignmentId),
  );
  const validPeriod =
    !form?.policyManaged ||
    form.leaveScope !== "period" ||
    Boolean(selectedAssignment);
  const legacyPermissionDecision =
    decision?.kind === "permission" && !decision.policyManaged;
  if (!canRead) return null;

  return (
    <Card dir={language === "en" ? "ltr" : "rtl"}>
      <CardHeader className="gap-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <CardTitle>
            {text(
              "الإجازات والاستئذان",
              "Leave and time-off permission",
              "چھٹیاں اور عارضی اجازت",
            )}
          </CardTitle>
          {workerId && query.data?.canCreate && (
            <Button onClick={() => setForm({ ...initialForm(policyActive), ...(initialDate && { startDate:initialDate, endDate:initialDate }) })}>
              {text(
                "طلب إجازة أو استئذان",
                "Request leave or time off",
                "چھٹی یا اجازت کی درخواست",
              )}
            </Button>
          )}
        </div>
        <CardDescription>
          {policyActive
            ? text(
                "اليوم الكامل يشمل جميع وردياته، وإذن الوردية يشملها وحدها. الخروج أثناء الدوام يُسجّل بإذن مع بقاء ساعات الدوام المطلوبة كاملة.",
                "Full-day leave covers all shifts; shift permission covers only the selected shift. Time away during a shift is recorded as authorized departure without reducing required hours.",
                "پورے دن کی چھٹی تمام شفٹوں پر اور ایک شفٹ کی اجازت صرف اسی پر ہے۔ دورانِ شفٹ روانگی اجازت کے ساتھ درج ہوتی ہے اور مطلوبہ اوقات برقرار رہتے ہیں۔",
              )
            : text(
                "المرضية والسنوية تُستبعدان من الساعات المطلوبة بعد الاعتماد. الاستئذان يُعتمد مع تحديد الإعفاء أو التعويض. البصمات الأصلية محفوظة.",
                "Approved sick and annual leave are excluded from required hours. Time off is excused or made up. Original punches remain intact.",
                "منظور شدہ بیماری اور سالانہ چھٹی مطلوبہ اوقات سے خارج ہیں۔ اجازت میں چھوٹ یا تلافی منتخب ہوتی ہے۔ اصل اندراج محفوظ ہیں۔",
              )}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-2">
            <Label htmlFor="absence-from">
              {text(
                "عرض الطلبات من",
                "Show requests from",
                "درخواستیں اس تاریخ سے",
              )}
            </Label>
            <Input
              id="absence-from"
              type="date"
              value={fromDate}
              onChange={(e) => setFromDate(e.target.value)}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="absence-to">{text("إلى", "To", "تک")}</Label>
            <Input
              id="absence-to"
              type="date"
              min={fromDate}
              value={toDate}
              onChange={(e) => setToDate(e.target.value)}
            />
          </div>
        </div>
        {!workerId && (
          <p className="text-sm text-muted-foreground">
            {text(
              "لتقديم طلب جديد افتح بطاقة العامل ثم قسم الإجازات والاستئذان.",
              "To submit a request, open the worker card and leave section.",
              "نئی درخواست کے لیے کارکن کا کارڈ اور چھٹیوں کا حصہ کھولیں۔",
            )}
          </p>
        )}
        {!validRange && (
          <p role="alert" className="text-sm text-destructive">
            {text(
              "اختر فترة صحيحة.",
              "Choose a valid date range.",
              "درست تاریخ کی مدت منتخب کریں۔",
            )}
          </p>
        )}
        {query.isError && (
          <p role="alert" className="text-sm text-destructive">
            {normalizeDigits(query.error.message)}
          </p>
        )}
        {query.isLoading ? (
          <p role="status" className="text-sm">
            {text(
              "جارٍ تحميل الطلبات…",
              "Loading requests…",
              "درخواستیں لوڈ ہو رہی ہیں…",
            )}
          </p>
        ) : query.data?.items.length === 0 ? (
          <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">
            {text(
              "لا توجد طلبات في المدة المختارة.",
              "No requests in the selected period.",
              "منتخب مدت میں کوئی درخواست نہیں۔",
            )}
          </p>
        ) : (
          <div className="space-y-3">
            {query.data?.items.map((row) => {
              const rowPolicyManaged = row.policyManaged;
              const rowScope =
                row.leaveScope ??
                (row.leaveKind === "permission" ? "interval" : "day");
              const openDecision = (action: Decision["action"]) => {
                setNote("");
                setPermissionMode("excused");
                setDecision({
                  id: row.id,
                  action,
                  kind: row.leaveKind!,
                  policyManaged: rowPolicyManaged,
                  scope: rowScope,
                });
              };
              return (
                <div
                  key={row.id}
                  className="space-y-3 rounded-lg border p-4"
                  data-testid={`absence-request-${row.id}`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <p className="font-semibold">
                        {normalizeDigits(row.name)} ·{" "}
                        {normalizeDigits(row.employeeId)}
                      </p>
                      <p className="mt-1 text-sm">
                        {kinds[row.leaveKind as LeaveKind]} ·{" "}
                        <bdi>
                          {row.startDate} — {row.endDate}
                        </bdi>
                        {row.startTime && row.endTime && (
                          <>
                            {" "}
                            ·{" "}
                            <bdi>
                              {row.startTime} — {row.endTime}
                            </bdi>
                          </>
                        )}
                      </p>
                      {rowPolicyManaged && (
                        <p className="mt-1 text-xs text-muted-foreground">
                          {scopeLabel(rowScope)}
                        </p>
                      )}
                    </div>
                    <Badge variant="outline">{statuses[row.status]}</Badge>
                  </div>
                  <p className="whitespace-pre-wrap break-words text-sm text-muted-foreground">
                    {normalizeDigits(row.reason)}
                  </p>
                  {row.permissionMode && (
                    <p className="text-sm">
                      {row.permissionMode === "departure" ? (
                        text(
                          "خروج بإذن — تبقى ساعات الدوام المطلوبة كاملة",
                          "Authorized departure — required hours unchanged",
                          "اجازت سے روانگی — مطلوبہ اوقات برقرار",
                        )
                      ) : (
                        <>
                          {text(
                            "قرار الساعات:",
                            "Hours decision:",
                            "اوقات کا فیصلہ:",
                          )}{" "}
                          {row.permissionMode === "excused"
                            ? text(
                                "إعفاء من مدة الاستئذان",
                                "Excused time off",
                                "اجازت کے وقت میں چھوٹ",
                              )
                            : text(
                                "يلزم تعويض مدة الاستئذان",
                                "Time off must be made up",
                                "اجازت کے وقت کی تلافی ضروری ہے",
                              )}
                        </>
                      )}
                    </p>
                  )}
                  {row.decisionNote && (
                    <p className="text-sm text-muted-foreground">
                      {text(
                        "ملاحظة القرار:",
                        "Decision note:",
                        "فیصلے کا نوٹ:",
                      )}{" "}
                      {normalizeDigits(row.decisionNote)}
                    </p>
                  )}
                  <div className="flex flex-wrap gap-2">
                    {workerId &&
                      row.status === "pending" &&
                      query.data.canCreate &&
                      (row.submittedBy === user?.id ||
                        query.data.canApprove) && (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() =>
                            setForm({
                              requestId: row.id,
                              leaveKind: row.leaveKind as LeaveKind,
                              leaveScope: rowScope,
                              assignmentId: row.assignmentId
                                ? String(row.assignmentId)
                                : "",
                              policyManaged: rowPolicyManaged,
                              startDate: row.startDate,
                              endDate: row.endDate,
                              startTime: row.startTime ?? "08:00",
                              endTime: row.endTime ?? "09:00",
                              reason: row.reason,
                            })
                          }
                        >
                          {text(
                            "تعديل الطلب",
                            "Edit request",
                            "درخواست میں ترمیم",
                          )}
                        </Button>
                      )}
                    {row.status === "pending" && query.data.canApprove && (
                      <>
                        <Button
                          size="sm"
                          onClick={() => openDecision("approve")}
                        >
                          {text(
                            "اعتماد الطلب",
                            "Approve request",
                            "درخواست منظور کریں",
                          )}
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => openDecision("reject")}
                        >
                          {text(
                            "رفض الطلب",
                            "Reject request",
                            "درخواست مسترد کریں",
                          )}
                        </Button>
                      </>
                    )}
                    {["pending", "approved"].includes(row.status) &&
                      (query.data.canCancel ||
                        (row.status === "pending" &&
                          row.submittedBy === user?.id &&
                          query.data.canCreate)) && (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => openDecision("cancel")}
                        >
                          {text(
                            "إلغاء الطلب",
                            "Cancel request",
                            "درخواست منسوخ کریں",
                          )}
                        </Button>
                      )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </CardContent>
      <Dialog
        open={!!form}
        onOpenChange={(open) => {
          if (!open && !saving) setForm(null);
        }}
      >
        <DialogContent
          className="max-h-[90dvh] overflow-y-auto"
          dir={language === "en" ? "ltr" : "rtl"}
        >
          <DialogHeader>
            <DialogTitle>
              {form?.requestId
                ? text(
                    "تعديل طلب معلق",
                    "Edit pending request",
                    "زیر التوا درخواست میں ترمیم",
                  )
                : text(
                    "طلب إجازة أو استئذان",
                    "Request leave or time off",
                    "چھٹی یا اجازت کی درخواست",
                  )}
            </DialogTitle>
            <DialogDescription>
              {text(
                "الطلب يؤثر في الجدول بعد اعتماده. أوقات ما بعد منتصف الليل تتبع اليوم الوظيفي المحدد بتوقيت الرياض.",
                "The request affects the schedule after approval. After-midnight times belong to the selected Riyadh operational day.",
                "درخواست منظوری کے بعد شیڈول پر اثر ڈالتی ہے۔ آدھی رات کے بعد کا وقت منتخب ریاض کے کام کے دن سے تعلق رکھتا ہے۔",
              )}
            </DialogDescription>
          </DialogHeader>
          {form && (
            <form
              className="space-y-4"
              onSubmit={(event) => {
                event.preventDefault();
                if (!workerId || !validPeriod) return;
                const values = {
                  workerId,
                  leaveKind: form.leaveKind,
                  startDate: form.startDate,
                  endDate: needsOneDate ? form.startDate : form.endDate,
                  startTime: needsTimes ? form.startTime : null,
                  endTime: needsTimes ? form.endTime : null,
                  reason: form.reason,
                  ...(form.policyManaged
                    ? {
                        leaveScope: form.leaveScope,
                        assignmentId:
                          form.leaveScope === "period"
                            ? Number(form.assignmentId)
                            : undefined,
                      }
                    : {}),
                };
                if (form.requestId)
                  update.mutate({ ...values, requestId: form.requestId });
                else create.mutate(values);
              }}
            >
              <div className="space-y-2">
                <Label htmlFor="absence-kind">
                  {text("نوع الطلب", "Request type", "درخواست کی قسم")}
                </Label>
                <select
                  id="absence-kind"
                  className={selectStyle}
                  value={form.leaveKind}
                  onChange={(e) => {
                    const leaveKind = e.target.value as LeaveKind;
                    setForm({
                      ...form,
                      leaveKind,
                      leaveScope:
                        leaveKind === "permission" ? "interval" : "day",
                      assignmentId: "",
                    });
                  }}
                >
                  {Object.entries(kinds)
                    .filter(
                      ([value]) =>
                        value !== "emergency" ||
                        form.policyManaged ||
                        form.leaveKind === "emergency",
                    )
                    .map(([value, label]) => (
                      <option value={value} key={value}>
                        {label}
                      </option>
                    ))}
                </select>
              </div>
              {form.policyManaged && (
                <div className="space-y-2">
                  <Label htmlFor="absence-scope">
                    {text("نطاق الطلب", "Request scope", "درخواست کا دائرہ")}
                  </Label>
                  <select
                    id="absence-scope"
                    className={selectStyle}
                    value={form.leaveScope}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        leaveScope: e.target.value as LeaveScope,
                        assignmentId: "",
                      })
                    }
                  >
                    {form.leaveKind !== "permission" && (
                      <option value="day">
                        {text(
                          "يوم كامل — جميع الورديات",
                          "Full day — all shifts",
                          "پورا دن — تمام شفٹیں",
                        )}
                      </option>
                    )}
                    <option value="period">
                      {text("وردية واحدة فقط", "One shift only", "صرف ایک شفٹ")}
                    </option>
                    {form.leaveKind==="sick" && <option value="interval">{text("مرضية جزئية بعد الحضور","Partial sick leave after check-in","حاضری کے بعد جزوی بیماری کی چھٹی")}</option>}
                    {form.leaveKind === "permission" && (
                      <option value="interval">
                        {text(
                          "خروج خلال الوردية",
                          "Time away during a shift",
                          "شفٹ کے دوران روانگی",
                        )}
                      </option>
                    )}
                  </select>
                </div>
              )}
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor="absence-start">
                    {needsOneDate
                      ? text("تاريخ يوم العمل", "Work date", "کام کی تاریخ")
                      : text(
                          "أول يوم إجازة",
                          "First day of leave",
                          "چھٹی کا پہلا دن",
                        )}
                  </Label>
                  <Input
                    id="absence-start"
                    required
                    type="date"
                    value={form.startDate}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        startDate: e.target.value,
                        assignmentId: "",
                      })
                    }
                  />
                </div>
                {!needsOneDate && (
                  <div className="space-y-2">
                    <Label htmlFor="absence-end">
                      {text(
                        "آخر يوم إجازة",
                        "Last day of leave",
                        "چھٹی کا آخری دن",
                      )}
                    </Label>
                    <Input
                      id="absence-end"
                      required
                      min={form.startDate}
                      type="date"
                      value={form.endDate}
                      onChange={(e) =>
                        setForm({ ...form, endDate: e.target.value })
                      }
                    />
                  </div>
                )}
              </div>
              {form.policyManaged && form.leaveScope === "period" && (
                <div className="space-y-2">
                  <Label htmlFor="absence-assignment">
                    {text(
                      "الوردية المطلوب استبعادها",
                      "Shift to exclude",
                      "خارج کرنے کی شفٹ",
                    )}
                  </Label>
                  <select
                    id="absence-assignment"
                    className={selectStyle}
                    required
                    disabled={
                      !canReadSchedule ||
                      assignmentQuery.isLoading ||
                      assignmentQuery.isError
                    }
                    value={form.assignmentId}
                    onChange={(e) =>
                      setForm({ ...form, assignmentId: e.target.value })
                    }
                  >
                    <option value="">
                      {assignmentQuery.isLoading
                        ? text(
                            "جارٍ تحميل الورديات…",
                            "Loading shifts…",
                            "شفٹیں لوڈ ہو رہی ہیں…",
                          )
                        : text(
                            "اختر الوردية",
                            "Choose a shift",
                            "شفٹ منتخب کریں",
                          )}
                    </option>
                    {assignmentQuery.data?.map((row) => (
                      <option key={row.id} value={row.id}>
                        {row.startTime.slice(0, 5)} — {row.endTime.slice(0, 5)}
                      </option>
                    ))}
                  </select>
                  {!canReadSchedule && (
                    <p role="alert" className="text-sm text-destructive">
                      {text(
                        "اختيار وردية يحتاج صلاحية عرض الجداول.",
                        "Selecting a shift requires schedule-read permission.",
                        "شفٹ منتخب کرنے کے لیے شیڈول دیکھنے کی اجازت ضروری ہے۔",
                      )}
                    </p>
                  )}
                  {assignmentQuery.isError && (
                    <p role="alert" className="text-sm text-destructive">
                      {normalizeDigits(assignmentQuery.error.message)}
                    </p>
                  )}
                  {assignmentQuery.data?.length === 0 && (
                    <p className="text-sm text-muted-foreground">
                      {text(
                        "لا توجد وردية مسجلة لهذا العامل في اليوم المختار.",
                        "No shift is scheduled for this worker on that date.",
                        "اس تاریخ پر اس کارکن کی کوئی شفٹ مقرر نہیں۔",
                      )}
                    </p>
                  )}
                </div>
              )}
              {needsTimes && (
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-2">
                    <Label htmlFor="permission-start">
                      {text(
                        "بداية الخروج",
                        "Time away starts",
                        "روانگی کا آغاز",
                      )}
                    </Label>
                    <Input
                      id="permission-start"
                      type="time"
                      required
                      value={form.startTime}
                      onChange={(e) =>
                        setForm({ ...form, startTime: e.target.value })
                      }
                    />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="permission-end">
                      {text(
                        "نهاية الخروج",
                        "Time away ends",
                        "روانگی کا اختتام",
                      )}
                    </Label>
                    <Input
                      id="permission-end"
                      type="time"
                      required
                      value={form.endTime}
                      onChange={(e) =>
                        setForm({ ...form, endTime: e.target.value })
                      }
                    />
                  </div>
                  {form.policyManaged && (
                    <p className="col-span-2 text-xs leading-6 text-muted-foreground">
                      {text(
                        "تُسجّل المدة خروجًا بإذن، وتبقى ساعات الدوام المطلوبة كاملة.",
                        "The interval is recorded as authorized departure. Required hours remain unchanged.",
                        "مدت اجازت سے روانگی کے طور پر درج ہوگی۔ مطلوبہ اوقات برقرار رہیں گے۔",
                      )}
                    </p>
                  )}
                </div>
              )}
              <div className="space-y-2">
                <Label htmlFor="absence-reason">
                  {text("سبب الطلب", "Reason", "درخواست کی وجہ")}
                </Label>
                <Textarea
                  id="absence-reason"
                  required
                  minLength={3}
                  maxLength={2000}
                  value={form.reason}
                  onChange={(e) => setForm({ ...form, reason: e.target.value })}
                />
              </div>
              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  disabled={saving}
                  onClick={() => setForm(null)}
                >
                  {text("رجوع", "Back", "واپس")}
                </Button>
                <Button
                  disabled={
                    saving || form.reason.trim().length < 3 || !validPeriod
                  }
                >
                  {saving
                    ? text("جارٍ الحفظ…", "Saving…", "محفوظ ہو رہا ہے…")
                    : text("حفظ الطلب", "Save request", "درخواست محفوظ کریں")}
                </Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>
      <Dialog
        open={!!decision}
        onOpenChange={(open) => {
          if (!open && !decide.isPending && !cancel.isPending)
            setDecision(null);
        }}
      >
        <DialogContent dir={language === "en" ? "ltr" : "rtl"}>
          <DialogHeader>
            <DialogTitle>
              {decision?.action === "approve"
                ? text("اعتماد الطلب", "Approve request", "درخواست منظور کریں")
                : decision?.action === "reject"
                  ? text("رفض الطلب", "Reject request", "درخواست مسترد کریں")
                  : text("إلغاء الطلب", "Cancel request", "درخواست منسوخ کریں")}
            </DialogTitle>
            <DialogDescription>
              {decision?.action === "approve"
                ? decision.policyManaged
                  ? text(
                      "يُطبق نطاق الطلب المحدد، ويُحفظ القرار ويُشعر مشرف الوردية المتأثرة. الخروج خلال الدوام يسجل بإذن مع بقاء المطلوب كاملًا.",
                      "The selected scope is applied and the decision recorded. Affected supervisors are notified. Time away during a shift is recorded without reducing required hours.",
                      "منتخب دائرہ لاگو اور فیصلہ محفوظ ہوگا۔ متاثرہ نگران مطلع ہوں گے۔ شفٹ کے دوران روانگی میں مطلوبہ اوقات برقرار رہیں گے۔",
                    )
                  : text(
                      "اعتماد الإجازة يلغي فترات العمل المخططة خلال أيامها مع حفظ تاريخها وإشعار المشرفين. الاستئذان يعدل رصيد الساعات بحسب القرار.",
                      "Approved leave cancels planned shifts while preserving history and notifying supervisors. Time off adjusts required hours according to its decision.",
                      "منظور شدہ چھٹی منصوبہ بند شفٹیں منسوخ اور ان کا ریکارڈ محفوظ کرتی ہے۔ اجازت میں اوقات فیصلے کے مطابق بدلتے ہیں۔",
                    )
                : text(
                    "يُحفظ القرار وسببه. إلغاء إجازة معتمدة يتطلب مراجعة الجدول عند الحاجة لإعادة توزيع العمل.",
                    "The decision and reason are recorded. Cancelling approved leave requires reviewing the schedule if work must be reassigned.",
                    "فیصلہ اور وجہ محفوظ ہوتے ہیں۔ منظور شدہ چھٹی منسوخ ہونے پر ضرورت کے مطابق کام کی تقسیم کا جائزہ لیں۔",
                  )}
            </DialogDescription>
          </DialogHeader>
          {decision?.action === "approve" && legacyPermissionDecision && (
            <div className="space-y-2">
              <Label htmlFor="permission-mode">
                {text(
                  "أثر الاستئذان على الساعات المطلوبة",
                  "Effect on required hours",
                  "مطلوبہ اوقات پر اجازت کا اثر",
                )}
              </Label>
              <select
                id="permission-mode"
                className={selectStyle}
                value={permissionMode}
                onChange={(e) =>
                  setPermissionMode(e.target.value as typeof permissionMode)
                }
              >
                <option value="excused">
                  {text(
                    "إعفاء من مدة الاستئذان",
                    "Excused time off",
                    "اجازت کے وقت میں چھوٹ",
                  )}
                </option>
                <option value="make_up">
                  {text(
                    "يلزم تعويض مدة الاستئذان",
                    "Time off must be made up",
                    "اجازت کے وقت کی تلافی ضروری ہے",
                  )}
                </option>
              </select>
            </div>
          )}
          <div className="space-y-2">
            <Label htmlFor="absence-decision-note">
              {decision?.action === "approve"
                ? text(
                    "ملاحظة القرار (اختياري)",
                    "Decision note (optional)",
                    "فیصلے کا نوٹ (اختیاری)",
                  )
                : text("سبب القرار", "Reason for decision", "فیصلے کی وجہ")}
            </Label>
            <Textarea
              id="absence-decision-note"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              maxLength={2000}
            />
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              disabled={decide.isPending || cancel.isPending}
              onClick={() => setDecision(null)}
            >
              {text("رجوع", "Back", "واپس")}
            </Button>
            <Button
              disabled={
                decide.isPending ||
                cancel.isPending ||
                (decision?.action !== "approve" && note.trim().length < 3)
              }
              onClick={() => {
                if (!decision) return;
                if (decision.action === "cancel")
                  cancel.mutate({
                    requestId: decision.id,
                    reason: note.trim(),
                  });
                else
                  decide.mutate({
                    requestId: decision.id,
                    approved: decision.action === "approve",
                    decisionNote: note.trim() || undefined,
                    permissionMode:
                      legacyPermissionDecision && decision.action === "approve"
                        ? permissionMode
                        : undefined,
                  });
              }}
            >
              {text("تأكيد القرار", "Confirm decision", "فیصلے کی تصدیق کریں")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
