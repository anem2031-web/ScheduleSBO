import { BreakPolicySettings } from "@/components/policies/BreakPolicySettings";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { useAuth } from "@/_core/hooks/useAuth";
import { DashboardLayout } from "@/components/DashboardLayout";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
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
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import {
  pickCopy,
  policyClockIso,
  reviewKindLabel,
  ruleFields,
} from "@/components/policies/policy-ui";
import { useLanguage } from "@/lib/i18n";
import { policyNote } from "@/lib/policy-note";
import { localizedName, localizedWorkerName } from "@/lib/localized-data";
import { trpc } from "@/lib/trpc";
import { permits } from "@shared/access-control";
import { normalizeDigits, formatDateTime } from "@shared/display-format";
import { addCalendarDays } from "@shared/weekly-schedule";
import { operationalDate, operationalDayBounds } from "@shared/operational-day";
import { DEFAULT_POLICY_RULES, type PolicyRules } from "@shared/work-policy";
import { toast } from "sonner";
import { PolicyActionLog } from "@/components/policies/PolicyActionLog";
import { previousPolicyVersion } from "@/components/policies/policy-action-model";

const selectClass =
  "h-10 w-full rounded-md border border-input bg-background px-3 text-sm";
const punchTypes = [
  "check_in",
  "check_out",
  "break_out",
  "break_in",
  "overtime_in",
  "overtime_out",
] as const;
type PunchType = (typeof punchTypes)[number];
type PunchForm = { key: number; eventType: PunchType; time: string };
type PeriodForm = { startTime: string; endTime: string; regularHours: string };
const punchLabels: Record<PunchType, [string, string, string]> = {
  check_in: ["دخول", "Check-in", "آمد"],
  check_out: ["خروج", "Check-out", "روانگی"],
  break_out: ["خروج للاستراحة", "Break-out", "وقفے کے لیے روانگی"],
  break_in: ["عودة من الاستراحة", "Break-in", "وقفے سے واپسی"],
  overtime_in: ["دخول إضافي", "Overtime-in", "اضافی کام کی آمد"],
  overtime_out: ["خروج إضافي", "Overtime-out", "اضافی کام سے روانگی"],
};
const policyDescriptions: {
  title: [string, string, string];
  body: [string, string, string];
}[] = [
  {
    title: ["ساعات العامل", "Worker hours", "کارکن کے اوقات"],
    body: [
      "الساعات الأساسية في بطاقة العامل، وتعدّلها الشؤون الإدارية للمستقبل. الماضي يحتفظ بإعداداته.",
      "Daily required hours belong to the worker card. Administration changes them prospectively; previous days retain their settings.",
      "بنیادی روزانہ اوقات کارکن کے کارڈ میں ہیں۔ انتظامیہ آئندہ کے لیے انہیں تبدیل کرتی ہے؛ سابقہ دن اپنی ترتیب رکھتے ہیں۔",
    ],
  },
  {
    title: ["الصباح والمساء", "Morning and evening", "صبح اور شام"],
    body: [
      "لكل فترة حصتها. الزيادة في فترة تخضع لاعتماد الإضافي. عند استيفاء الدوام العادي صباحًا تُراجع الحاجة إلى المسائية.",
      "Each period has its allocation. Extra time follows overtime approval. Completing the regular day in the morning triggers an evening-shift review.",
      "ہر دورانیے کا اپنا حصہ ہے۔ اضافی وقت منظوری کا پابند ہے۔ صبح معمول کا دن مکمل ہونے پر شام کی ضرورت کا جائزہ لیا جاتا ہے۔",
    ],
  },
  {
    title: ["الاستراحة والفوارق", "Breaks and differences", "وقفے اور فرق"],
    body: [
      "تتبع الاستراحة المدفوعة الفترة المحددة في الجدول. تحدد الشؤون الإدارية العدد والمدة لكل يوم. أخذ جزء منها يحسب استراحة كاملة، والعمل طوالها يخضع للتبرير واعتماد الإضافي.",
      "Paid breaks belong to their scheduled shift. Administration sets the daily count and duration. A partial break counts in full. Working through it requires overtime approval.",
      "بااجرت وقفہ مقررہ شفٹ کے لیے ہے۔ انتظامیہ روزانہ تعداد اور دورانیہ مقرر کرتی ہے۔ جزوی وقفہ پورا شمار ہوگا اور پورے وقفے میں کام کی منظوری ضروری ہے۔",
    ],
  },
  {
    title: ["الراحة والإجازات", "Rest and leave", "آرام اور چھٹیاں"],
    body: [
      "الإجازة الكاملة تستبعد جميع الورديات، والإذن يخص ورديته فقط. نقل الراحة لأسبوع لاحق أو تعويض يوم بدأ يتطلب موافقة المشرف ثم الشؤون الإدارية. تعويض العمل يستلزم بصمات مكتملة أو تصحيح حضور معتمد.",
      "Full-day leave covers every shift. A permit covers its shift only. Moving rest to a later week or replacing a rest day that has begun requires supervisor then administration approval. Compensatory rest requires complete punches or an approved correction.",
      "پورے دن کی چھٹی تمام شفٹوں کے لیے ہے۔ اجازت صرف متعلقہ شفٹ کے لیے ہے۔ آئندہ ہفتے میں منتقلی یا شروع ہو چکے دن کے متبادل کے لیے پہلے نگران پھر انتظامیہ کی منظوری ضروری ہے۔ متبادل آرام کے لیے مکمل پنچ یا منظور شدہ تصحیح درکار ہے۔",
    ],
  },
  {
    title: ["الخروج والمراجعة", "Departure and review", "روانگی اور جائزہ"],
    body: [
      "الخروج أثناء الدوام يسجل بإذن أو بدون إذن مع بقاء المطلوب كاملًا. الغياب المحتمل ينتظر تفسير المشرف وإجراء الشؤون الإدارية.",
      "Time away during a shift is recorded with or without permission while required hours remain unchanged. Possible absence awaits explanation and administration action.",
      "شفٹ کے دوران رخصتی اجازت کے ساتھ یا بغیر درج ہوتی ہے اور مطلوبہ اوقات برقرار رہتے ہیں۔ ممکنہ غیر حاضری وضاحت اور انتظامی کارروائی کی منتظر ہے۔",
    ],
  },
  {
    title: ["حفظ الأصل", "Preserve original records", "اصل ریکارڈ محفوظ"],
    body: [
      "البصمات الأصلية محفوظة، والتصحيحات والتفسيرات مستقلة عنها. كل نتيجة مرتبطة بالسياسة التي كانت سارية في يومها.",
      "Original punches remain intact. Corrections and explanations are separate, and each result references the policy effective that day.",
      "اصل اندراج محفوظ رہتے ہیں۔ درستگی اور وضاحت الگ ہیں، اور ہر نتیجہ اس دن نافذ پالیسی سے منسلک ہے۔",
    ],
  },
];

export default function PolicyCenter() {
  const { language } = useLanguage();
  const text = (ar: string, en: string, ur: string) =>
    pickCopy(language, [ar, en, ur]);
  const { user } = useAuth();
  const canRead =
    user?.role === "admin" ||
    (["hr_admin", "supervisor", "modifier"].includes(user?.role ?? "") &&
      [
        "schedule:read",
        "settings:read",
        "attendance:read",
        "attendance:approve",
      ].some((code) => permits(user?.permissions ?? [], code)));
  const query = trpc.policies.list.useQuery(undefined, {
    enabled: canRead,
    retry: false,
  });
  const utils = trpc.useUtils();
  const [publishOpen, setPublishOpen] = useState(false);
  const [versionName, setVersionName] = useState("");
  const [effectiveFrom, setEffectiveFrom] = useState(() =>
    addCalendarDays(operationalDate(), 1),
  );
  const [reason, setReason] = useState("");
  const [rules, setRules] = useState<PolicyRules>({ ...DEFAULT_POLICY_RULES });
  const [workDate, setWorkDate] = useState(operationalDate);
  const [simulationMode, setSimulationMode] = useState<"manual" | "worker">(
    "manual",
  );
  const [workerSearch, setWorkerSearch] = useState("");
  const [workerSearchTerm, setWorkerSearchTerm] = useState("");
  const [selectedWorkerId, setSelectedWorkerId] = useState("");
  const canPreviewWorker =
    (user?.role === "admin" ||
      permits(user?.permissions ?? [], "workers:read")) &&
    (user?.role === "admin" ||
      permits(user?.permissions ?? [], "attendance:read"));
  const workerOptions = trpc.workers.list.useQuery(
    { search: workerSearchTerm || undefined, page: 1, pageSize: 50 },
    {
      enabled:
        canRead &&
        canPreviewWorker &&
        simulationMode === "worker" &&
        query.data?.ready === true,
      retry: false,
    },
  );
  useEffect(() => {
    const timer = window.setTimeout(
      () => setWorkerSearchTerm(workerSearch.trim()),
      300,
    );
    return () => window.clearTimeout(timer);
  }, [workerSearch]);
  const [requiredHours, setRequiredHours] = useState("9.5");
  const [split, setSplit] = useState(false);
  const [singlePeriod, setSinglePeriod] = useState<PeriodForm>({
    startTime: "15:00",
    endTime: "01:00",
    regularHours: "9.5",
  });
  const [morning, setMorning] = useState<PeriodForm>({
    startTime: "07:00",
    endTime: "11:00",
    regularHours: "4",
  });
  const [evening, setEvening] = useState<PeriodForm>({
    startTime: "16:00",
    endTime: "21:30",
    regularHours: "5",
  });
  const [restDay, setRestDay] = useState(false);
  const [fullDayLeave, setFullDayLeave] = useState(false);
  const [leavePeriod, setLeavePeriod] = useState("");
  const [punches, setPunches] = useState<PunchForm[]>([
    { key: 1, eventType: "check_in", time: "15:00" },
    { key: 2, eventType: "break_out", time: "20:00" },
    { key: 3, eventType: "break_in", time: "20:30" },
    { key: 4, eventType: "check_out", time: "01:00" },
  ]);
  const [nextKey, setNextKey] = useState(5);
  const [simulationRuleSource, setSimulationRuleSource] = useState("active");
  const [resultCurrent, setResultCurrent] = useState(false);
  const simulationRevision = useRef(0);
  const requestedRevision = useRef(0);
  const workerRequestedRevision = useRef(0);
  const publish = trpc.policies.publish.useMutation({
    onSuccess: async () => {
      setPublishOpen(false);
      await utils.policies.list.invalidate();
      toast.success(
        text(
          "حُفظ إصدار السياسة وتاريخ سريانه",
          "Policy version and effective date saved",
          "پالیسی کا ورژن اور نفاذ کی تاریخ محفوظ ہو گئی",
        ),
      );
    },
    onError: (error) => toast.error(normalizeDigits(error.message)),
  });
  const simulate = trpc.policies.simulate.useMutation({
    onSuccess: () => {
      if (requestedRevision.current === simulationRevision.current)
        setResultCurrent(true);
    },
    onError: (error) => toast.error(normalizeDigits(error.message)),
  });
  const workerPreview = trpc.policies.workerPreview.useMutation({
    onSuccess: () => {
      if (workerRequestedRevision.current === simulationRevision.current)
        setResultCurrent(true);
    },
    onError: (error) => toast.error(normalizeDigits(error.message)),
  });
  const simulationResult =
    simulationMode === "worker"
      ? canPreviewWorker
        ? workerPreview.data?.result
        : undefined
      : simulate.data;
  const simulationError =
    simulationMode === "worker" ? workerPreview.error : simulate.error;
  const activeRules = query.data?.active?.rules ?? DEFAULT_POLICY_RULES;
  const displayedRules = query.data?.active?.rules ?? DEFAULT_POLICY_RULES;
  const markChanged = () => {
    simulationRevision.current++;
    setResultCurrent(false);
  };
  useEffect(() => {
    if (!canPreviewWorker && simulationMode === "worker") {
      setSimulationMode("manual");
      simulationRevision.current++;
      setResultCurrent(false);
    }
  }, [canPreviewWorker, simulationMode]);
  const editableRules =
    simulationRuleSource === "draft"
      ? rules
      : simulationRuleSource.startsWith("version:")
        ? (query.data?.versions.find(
            (version) => version.id === Number(simulationRuleSource.slice(8)),
          )?.rules ?? activeRules)
        : activeRules;
  const rulesSignature = JSON.stringify(editableRules);
  useEffect(() => {
    simulationRevision.current++;
    setResultCurrent(false);
  }, [rulesSignature]);
  const minutes = (value: number | null | undefined) =>
    value == null
      ? "—"
      : `${Number(value.toFixed(2))} ${text("دقيقة", "min", "منٹ")}`;
  const validPublish =
    versionName.trim().length >= 3 &&
    reason.trim().length >= 3 &&
    effectiveFrom > operationalDate() &&
    ruleFields.every(
      ({ key }) => Number.isFinite(rules[key]) && rules[key] >= 0,
    );
  const openPublish = () => {
    setRules({ ...activeRules });
    setVersionName("");
    setReason("");
    setEffectiveFrom(addCalendarDays(operationalDate(), 1));
    setPublishOpen(true);
  };
  const runSimulation = (event: FormEvent) => {
    event.preventDefault();
    setResultCurrent(false);
    requestedRevision.current = simulationRevision.current;
    try {
      const configured = split
        ? [
            { ...morning, id: 1, role: "morning" as const, breakMinutes: 0 },
            {
              ...evening,
              id: 2,
              role: "evening" as const,
              breakMinutes: editableRules.breakMinutes,
            },
          ]
        : [
            {
              ...singlePeriod,
              id: 1,
              breakMinutes: editableRules.breakMinutes,
            },
          ];
      simulate.mutate({
        workDate,
        requiredMinutes: Math.round(Number(requiredHours) * 60),
        periods: configured.map((period) => ({
          id: period.id,
          startTime: period.startTime,
          endTime: period.endTime,
          breakMinutes: period.breakMinutes,
          regularMinutes: Math.round(Number(period.regularHours) * 60),
          ...("role" in period ? { role: period.role } : {}),
        })),
        punches: punches
          .filter((punch) => punch.time)
          .map((punch) => ({
            id: `preview-${punch.key}`,
            eventType: punch.eventType,
            eventTimeUtc: policyClockIso(workDate, punch.time),
          })),
        rules: editableRules,
        restDay,
        fullDayLeave,
        leavePeriodIds:
          split && !fullDayLeave && leavePeriod ? [Number(leavePeriod)] : [],
        now: operationalDayBounds(workDate).endExclusive.getTime(),
      });
    } catch {
      toast.error(
        text(
          "راجع التاريخ وأوقات البصمات",
          "Check the date and punch times",
          "تاریخ اور اندراج کے اوقات چیک کریں",
        ),
      );
    }
  };
  const periodFields = (
    label: string,
    value: PeriodForm,
    setValue: (value: PeriodForm) => void,
    id: string,
  ) => (
    <fieldset className="rounded-xl border p-4">
      <legend className="px-2 text-sm font-medium">{label}</legend>
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="space-y-2">
          <Label htmlFor={`${id}-start`}>
            {text("البداية المخططة", "Planned start", "منصوبہ بند آغاز")}
          </Label>
          <Input
            id={`${id}-start`}
            type="time"
            required
            value={value.startTime}
            onChange={(e) => {
              setValue({ ...value, startTime: e.target.value });
              markChanged();
            }}
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor={`${id}-end`}>
            {text("النهاية المخططة", "Planned end", "منصوبہ بند اختتام")}
          </Label>
          <Input
            id={`${id}-end`}
            type="time"
            required
            value={value.endTime}
            onChange={(e) => {
              setValue({ ...value, endTime: e.target.value });
              markChanged();
            }}
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor={`${id}-hours`}>
            {text(
              "حصة العمل العادي — ساعات",
              "Regular allocation — hours",
              "معمول کا حصہ — گھنٹے",
            )}
          </Label>
          <Input
            id={`${id}-hours`}
            type="number"
            min="0"
            max="24"
            step="0.25"
            required
            value={value.regularHours}
            onChange={(e) => {
              setValue({ ...value, regularHours: e.target.value });
              markChanged();
            }}
          />
        </div>
      </div>
    </fieldset>
  );

  return (
    <DashboardLayout>
      <div
        dir={language === "en" ? "ltr" : "rtl"}
        className="mx-auto max-w-6xl space-y-5"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-2xl font-bold">
            {text("مركز السياسات", "Policy center", "پالیسی مرکز")}
          </h1>
          {canRead && (
            <Button
              variant="outline"
              onClick={() => void query.refetch()}
              disabled={query.isFetching}
            >
              {text("تحديث", "Refresh", "تازہ کریں")}
            </Button>
          )}
        </div>
        {!canRead ? (
          <p role="alert" className="rounded-xl border p-6">
            {text(
              "هذه الصفحة غير متاحة لصلاحيات حسابك.",
              "You do not have access to this page.",
              "آپ کو اس صفحے تک رسائی کی اجازت نہیں ہے۔",
            )}
          </p>
        ) : (
          <>
            {query.data?.canManage && <BreakPolicySettings/>}
            {query.isLoading && (
              <p role="status" className="rounded-xl border p-5">
                {text(
                  "جارٍ تحميل السياسات…",
                  "Loading policies…",
                  "پالیسیاں لوڈ ہو رہی ہیں…",
                )}
              </p>
            )}
            {query.isError && (
              <div
                role="alert"
                className="rounded-xl border border-destructive/30 bg-destructive/5 p-4"
              >
                <p>{normalizeDigits(query.error.message)}</p>
                <Button
                  className="mt-3"
                  variant="outline"
                  onClick={() => void query.refetch()}
                >
                  {text("إعادة المحاولة", "Retry", "دوبارہ کوشش کریں")}
                </Button>
              </div>
            )}
            {query.data?.ready === false && (
              <p
                role="status"
                className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-sm"
              >
                {text(
                  "مركز السياسات ينتظر تجهيز جداول قاعدة البيانات. تجربة الحساب متاحة، وسيصبح حفظ الإصدارات متاحًا بعد التجهيز.",
                  "Policy storage awaits database setup. You can try calculations now; publishing becomes available after setup.",
                  "پالیسی ذخیرہ کرنے کے لیے ڈیٹا بیس کی تیاری درکار ہے۔ حساب آزمایا جا سکتا ہے؛ تیاری کے بعد ورژن محفوظ ہوں گے۔",
                )}
              </p>
            )}
            <Tabs
              defaultValue="policies"
              dir={language === "en" ? "ltr" : "rtl"}
              className="gap-5"
            >
              <TabsList className="grid h-auto w-full grid-cols-2 rounded-xl p-1 sm:grid-cols-4">
                <TabsTrigger
                  className="min-h-11 whitespace-normal px-2 text-center"
                  value="policies"
                >
                  {text("السياسات", "Policies", "پالیسیاں")}
                </TabsTrigger>
                <TabsTrigger
                  className="min-h-11 whitespace-normal px-2 text-center"
                  value="simulation"
                >
                  {text("تجربة الحساب", "Try a calculation", "حساب آزمائیں")}
                </TabsTrigger>
                <TabsTrigger
                  className="min-h-11 whitespace-normal px-2 text-center"
                  value="history"
                >
                  {text(
                    "سجل التغييرات",
                    "Version history",
                    "تبدیلیوں کی تاریخ",
                  )}
                </TabsTrigger>
                <TabsTrigger
                  className="min-h-11 whitespace-normal px-2 text-center"
                  value="actions"
                >
                  {text("سجل الإجراءات", "Action log", "کارروائیوں کی تاریخ")}
                </TabsTrigger>
              </TabsList>
              <TabsContent value="policies" className="space-y-5">
                <Card>
                  <CardHeader className="gap-3">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <CardTitle className="text-lg">
                        {query.data?.active?.name ??
                          text(
                            "السياسات المتفق عليها",
                            "Agreed policies",
                            "متفقہ پالیسیاں",
                          )}
                      </CardTitle>
                      {query.data?.active ? (
                        <Badge variant="secondary">
                          {text("سارية من", "Effective from", "نافذ از")}{" "}
                          {query.data.active.effectiveFrom}
                        </Badge>
                      ) : (
                        <Badge variant="outline">
                          {text(
                            "لم تُفعّل نسخة بعد",
                            "No version activated yet",
                            "ابھی کوئی ورژن فعال نہیں",
                          )}
                        </Badge>
                      )}
                    </div>
                  </CardHeader>
                  <CardContent>
                    <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                      {ruleFields.map(({ key, label }) => (
                        <div key={key} className="rounded-xl bg-muted/50 p-4">
                          <dt className="text-sm text-muted-foreground">
                            {pickCopy(language, label)}
                          </dt>
                          <dd className="mt-2 text-xl font-semibold">
                            {minutes(displayedRules[key])}
                          </dd>
                        </div>
                      ))}
                    </dl>
                    {query.data?.canManage && (
                      <Button
                        className="mt-5"
                        disabled={!query.data.ready}
                        onClick={openPublish}
                      >
                        {text(
                          "إصدار سياسة جديد",
                          "New policy version",
                          "پالیسی کا نیا ورژن",
                        )}
                      </Button>
                    )}
                  </CardContent>
                </Card>
                <div className="grid gap-4 md:grid-cols-2">
                  {policyDescriptions.map((item) => (
                    <Card key={item.title[1]}>
                      <CardHeader className="pb-2">
                        <CardTitle className="text-base">
                          {pickCopy(language, item.title)}
                        </CardTitle>
                      </CardHeader>
                      <CardContent className="text-sm leading-7 text-muted-foreground">
                        {pickCopy(language, item.body)}
                      </CardContent>
                    </Card>
                  ))}
                </div>
              </TabsContent>
              <TabsContent value="simulation" className="space-y-5">
                <Card>
                  <CardHeader>
                    <CardTitle className="text-lg">
                      {simulationMode === "worker"
                        ? text(
                            "معاينة بيانات العامل",
                            "Preview worker data",
                            "کارکن کے ڈیٹا کا پیش منظر",
                          )
                        : text(
                            "معاينة يوم مكتمل",
                            "Preview a completed day",
                            "مکمل دن کا پیش منظر",
                          )}
                    </CardTitle>
                  </CardHeader>
                  <CardContent className="space-y-5">
                    {canPreviewWorker && (
                      <div
                        role="group"
                        aria-label={text(
                          "مصدر التجربة",
                          "Preview source",
                          "پیش منظر کا ماخذ",
                        )}
                        className="grid gap-2 sm:grid-cols-2"
                      >
                        <Button
                          type="button"
                          variant={
                            simulationMode === "manual" ? "default" : "outline"
                          }
                          aria-pressed={simulationMode === "manual"}
                          onClick={() => {
                            setSimulationMode("manual");
                            markChanged();
                          }}
                        >
                          {text(
                            "حالة افتراضية",
                            "Hypothetical case",
                            "فرضی صورت حال",
                          )}
                        </Button>
                        <Button
                          type="button"
                          variant={
                            simulationMode === "worker" ? "default" : "outline"
                          }
                          aria-pressed={simulationMode === "worker"}
                          onClick={() => {
                            setSimulationMode("worker");
                            markChanged();
                          }}
                        >
                          {text(
                            "عامل من البرنامج",
                            "Worker from the system",
                            "نظام میں موجود کارکن",
                          )}
                        </Button>
                      </div>
                    )}
                    {simulationMode === "worker" && canPreviewWorker && (
                      <form
                        className="space-y-4"
                        onSubmit={(event) => {
                          event.preventDefault();
                          if (
                            !selectedWorkerId ||
                            !workDate ||
                            !query.data?.ready
                          )
                            return;
                          setResultCurrent(false);
                          workerRequestedRevision.current =
                            simulationRevision.current;
                          workerPreview.mutate({
                            workerId: Number(selectedWorkerId),
                            workDate,
                            rules: editableRules,
                          });
                        }}
                      >
                        <div className="grid gap-4 sm:grid-cols-2">
                          <div className="space-y-2">
                            <Label htmlFor="preview-worker-search">
                              {text(
                                "بحث عن عامل",
                                "Search for a worker",
                                "کارکن تلاش کریں",
                              )}
                            </Label>
                            <Input
                              id="preview-worker-search"
                              type="search"
                              value={workerSearch}
                              onChange={(event) => {
                                setWorkerSearch(event.target.value);
                                setSelectedWorkerId("");
                                markChanged();
                              }}
                              placeholder={text(
                                "الاسم أو الرقم الوظيفي",
                                "Name or employee number",
                                "نام یا ملازم نمبر",
                              )}
                            />
                          </div>
                          <div className="space-y-2">
                            <Label htmlFor="preview-worker">
                              {text("العامل", "Worker", "کارکن")}
                            </Label>
                            <select
                              id="preview-worker"
                              className={selectClass}
                              required
                              disabled={
                                workerOptions.isFetching || !query.data?.ready
                              }
                              value={selectedWorkerId}
                              onChange={(event) => {
                                setSelectedWorkerId(event.target.value);
                                markChanged();
                              }}
                            >
                              <option value="">
                                {workerOptions.isFetching
                                  ? text(
                                      "جارٍ تحميل العمال…",
                                      "Loading workers…",
                                      "کارکن لوڈ ہو رہے ہیں…",
                                    )
                                  : text(
                                      "اختر العامل",
                                      "Select worker",
                                      "کارکن منتخب کریں",
                                    )}
                              </option>
                              {workerOptions.data?.items.map((worker) => (
                                <option key={worker.id} value={worker.id}>
                                  {localizedName(worker, language)} ·{" "}
                                  {worker.employeeId}
                                </option>
                              ))}
                            </select>
                            {workerOptions.data?.items.length === 0 && (
                              <p className="text-xs text-muted-foreground">
                                {text(
                                  "لا توجد نتائج ضمن صلاحياتك.",
                                  "No matches within your access scope.",
                                  "آپ کے دائرۂ اختیار میں کوئی نتیجہ نہیں۔",
                                )}
                              </p>
                            )}
                          </div>
                          <div className="space-y-2">
                            <Label htmlFor="preview-worker-date">
                              {text("اليوم الوظيفي", "Work date", "کام کا دن")}
                            </Label>
                            <Input
                              id="preview-worker-date"
                              type="date"
                              required
                              value={workDate}
                              onChange={(event) => {
                                setWorkDate(event.target.value);
                                markChanged();
                              }}
                            />
                          </div>
                          <div className="space-y-2">
                            <Label htmlFor="preview-worker-policy">
                              {text(
                                "السياسة المستخدمة",
                                "Policy to try",
                                "آزمائش کی پالیسی",
                              )}
                            </Label>
                            <select
                              id="preview-worker-policy"
                              className={selectClass}
                              value={simulationRuleSource}
                              onChange={(event) => {
                                setSimulationRuleSource(event.target.value);
                                markChanged();
                              }}
                            >
                              <option value="active">
                                {query.data?.active?.name ??
                                  text(
                                    "القيم المتفق عليها",
                                    "Agreed values",
                                    "متفقہ اقدار",
                                  )}
                              </option>
                              {query.data?.versions
                                .filter(
                                  (version) =>
                                    version.id !== query.data?.active?.id,
                                )
                                .map((version) => (
                                  <option
                                    key={version.id}
                                    value={`version:${version.id}`}
                                  >
                                    {version.name} — {version.effectiveFrom}
                                  </option>
                                ))}
                              {query.data?.canManage && (
                                <option value="draft">
                                  {text(
                                    "قيم الإصدار الجديد",
                                    "New-version values",
                                    "نئے ورژن کی اقدار",
                                  )}
                                </option>
                              )}
                            </select>
                          </div>
                        </div>
                        {workerOptions.isError && (
                          <p role="alert" className="text-sm text-destructive">
                            {normalizeDigits(workerOptions.error.message)}
                          </p>
                        )}
                        <div className="flex flex-wrap items-center gap-3">
                          <Button
                            disabled={
                              !selectedWorkerId ||
                              !workDate ||
                              !query.data?.ready ||
                              workerPreview.isPending
                            }
                          >
                            {workerPreview.isPending
                              ? text(
                                  "جارٍ قراءة اليوم وحسابه…",
                                  "Reading and calculating the day…",
                                  "دن کے اعداد پڑھ کر حساب ہو رہا ہے…",
                                )
                              : text(
                                  "قراءة اليوم ومعاينته",
                                  "Read and preview the day",
                                  "دن پڑھ کر پیش منظر دکھائیں",
                                )}
                          </Button>
                          <p className="text-xs text-muted-foreground">
                            {text(
                              "قراءة الجدول والبصمات دون تغييرها أو إرسال إشعارات.",
                              "Reads the schedule and punches without changing them or sending notifications.",
                              "شیڈول اور اندراج پڑھے جائیں گے، انہیں تبدیل یا اطلاع نہیں بھیجی جائے گی۔",
                            )}
                          </p>
                        </div>
                        {workerPreview.data && resultCurrent && (
                          <p className="rounded-lg bg-muted/50 p-3 text-sm">
                            {localizedWorkerName(workerPreview.data.worker, language)} ·{" "}
                            {workerPreview.data.worker.employeeId} ·{" "}
                            <bdi>{workerPreview.data.input.workDate}</bdi>
                          </p>
                        )}
                      </form>
                    )}
                    <form
                      hidden={simulationMode !== "manual"}
                      className="space-y-5"
                      onSubmit={runSimulation}
                    >
                      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                        <div className="space-y-2">
                          <Label htmlFor="simulation-date">
                            {text("اليوم الوظيفي", "Work date", "کام کا دن")}
                          </Label>
                          <Input
                            id="simulation-date"
                            type="date"
                            required
                            value={workDate}
                            onChange={(e) => {
                              setWorkDate(e.target.value);
                              markChanged();
                            }}
                          />
                        </div>
                        <div className="space-y-2">
                          <Label htmlFor="simulation-hours">
                            {text(
                              "العمل اليومي المطلوب — ساعات",
                              "Daily required work — hours",
                              "روزانہ مطلوبہ کام — گھنٹے",
                            )}
                          </Label>
                          <Input
                            id="simulation-hours"
                            type="number"
                            min="0.25"
                            max="24"
                            step="0.25"
                            required
                            value={requiredHours}
                            onChange={(e) => {
                              setRequiredHours(e.target.value);
                              markChanged();
                            }}
                          />
                        </div>
                        <div className="space-y-2">
                          <Label htmlFor="simulation-periods">
                            {text(
                              "فترات الدوام",
                              "Work periods",
                              "ڈیوٹی کے دورانیے",
                            )}
                          </Label>
                          <select
                            id="simulation-periods"
                            className={selectClass}
                            value={split ? "split" : "single"}
                            onChange={(e) => {
                              setSplit(e.target.value === "split");
                              markChanged();
                            }}
                          >
                            <option value="single">
                              {text("وردية واحدة", "One shift", "ایک شفٹ")}
                            </option>
                            <option value="split">
                              {text(
                                "صباحية ومسائية",
                                "Morning and evening",
                                "صبح اور شام",
                              )}
                            </option>
                          </select>
                        </div>
                        <div className="space-y-2">
                          <Label htmlFor="simulation-rules">
                            {text(
                              "السياسة المستخدمة",
                              "Policy to try",
                              "آزمائش کی پالیسی",
                            )}
                          </Label>
                          <select
                            id="simulation-rules"
                            className={selectClass}
                            value={simulationRuleSource}
                            onChange={(e) => {
                              setSimulationRuleSource(e.target.value);
                              markChanged();
                            }}
                          >
                            <option value="active">
                              {query.data?.active?.name ??
                                text(
                                  "القيم المتفق عليها",
                                  "Agreed values",
                                  "متفقہ اقدار",
                                )}
                            </option>
                            {query.data?.versions
                              .filter(
                                (version) =>
                                  version.id !== query.data?.active?.id,
                              )
                              .map((version) => (
                                <option
                                  key={version.id}
                                  value={`version:${version.id}`}
                                >
                                  {version.name} — {version.effectiveFrom}
                                </option>
                              ))}
                            {query.data?.canManage && (
                              <option value="draft">
                                {text(
                                  "قيم الإصدار الجديد",
                                  "New-version values",
                                  "نئے ورژن کی اقدار",
                                )}
                              </option>
                            )}
                          </select>
                        </div>
                      </div>
                      {split ? (
                        <div className="grid gap-4 lg:grid-cols-2">
                          {periodFields(
                            text("الصباحية", "Morning", "صبح"),
                            morning,
                            setMorning,
                            "morning",
                          )}
                          {periodFields(
                            text("المسائية", "Evening", "شام"),
                            evening,
                            setEvening,
                            "evening",
                          )}
                        </div>
                      ) : (
                        periodFields(
                          text("الوردية", "Shift", "شفٹ"),
                          singlePeriod,
                          setSinglePeriod,
                          "single",
                        )
                      )}
                      <div className="flex flex-wrap gap-5">
                        <label className="flex cursor-pointer items-center gap-2">
                          <input
                            type="checkbox"
                            checked={restDay}
                            onChange={(e) => {
                              setRestDay(e.target.checked);
                              markChanged();
                            }}
                          />
                          {text("يوم راحة", "Rest day", "آرام کا دن")}
                        </label>
                        <label className="flex cursor-pointer items-center gap-2">
                          <input
                            type="checkbox"
                            checked={fullDayLeave}
                            onChange={(e) => {
                              setFullDayLeave(e.target.checked);
                              markChanged();
                            }}
                          />
                          {text(
                            "إجازة معتمدة ليوم كامل",
                            "Approved full-day leave",
                            "منظور شدہ پورے دن کی چھٹی",
                          )}
                        </label>
                      </div>
                      {split && !fullDayLeave && (
                        <div className="max-w-sm space-y-2">
                          <Label htmlFor="simulation-period-leave">
                            {text(
                              "إذن لوردية محددة",
                              "Permission for one shift",
                              "ایک مخصوص شفٹ کی اجازت",
                            )}
                          </Label>
                          <select
                            id="simulation-period-leave"
                            className={selectClass}
                            value={leavePeriod}
                            onChange={(e) => {
                              setLeavePeriod(e.target.value);
                              markChanged();
                            }}
                          >
                            <option value="">
                              {text("لا يوجد", "None", "کوئی نہیں")}
                            </option>
                            <option value="1">
                              {text("الصباحية فقط", "Morning only", "صرف صبح")}
                            </option>
                            <option value="2">
                              {text("المسائية فقط", "Evening only", "صرف شام")}
                            </option>
                          </select>
                        </div>
                      )}
                      <fieldset className="rounded-xl border p-4">
                        <legend className="px-2 text-sm font-medium">
                          {text(
                            "البصمات — بتوقيت الرياض",
                            "Punches — Riyadh time",
                            "اندراج — ریاض کا وقت",
                          )}
                        </legend>
                        <div className="space-y-3">
                          {punches.map((punch, index) => (
                            <div
                              className="grid grid-cols-[1fr_7rem_auto] items-end gap-2 sm:grid-cols-[1fr_1fr_auto]"
                              key={punch.key}
                            >
                              <div className="space-y-1">
                                <Label
                                  htmlFor={`punch-kind-${punch.key}`}
                                  className="sr-only"
                                >
                                  {text(
                                    "نوع البصمة",
                                    "Punch type",
                                    "اندراج کی قسم",
                                  )}{" "}
                                  {index + 1}
                                </Label>
                                <select
                                  id={`punch-kind-${punch.key}`}
                                  className={selectClass}
                                  value={punch.eventType}
                                  onChange={(e) => {
                                    setPunches(
                                      punches.map((item) =>
                                        item.key === punch.key
                                          ? {
                                              ...item,
                                              eventType: e.target
                                                .value as PunchType,
                                            }
                                          : item,
                                      ),
                                    );
                                    markChanged();
                                  }}
                                >
                                  {punchTypes.map((type) => (
                                    <option value={type} key={type}>
                                      {pickCopy(language, punchLabels[type])}
                                    </option>
                                  ))}
                                </select>
                              </div>
                              <div>
                                <Label
                                  className="sr-only"
                                  htmlFor={`punch-time-${punch.key}`}
                                >
                                  {text(
                                    "وقت البصمة",
                                    "Punch time",
                                    "اندراج کا وقت",
                                  )}{" "}
                                  {index + 1}
                                </Label>
                                <Input
                                  id={`punch-time-${punch.key}`}
                                  type="time"
                                  value={punch.time}
                                  onChange={(e) => {
                                    setPunches(
                                      punches.map((item) =>
                                        item.key === punch.key
                                          ? { ...item, time: e.target.value }
                                          : item,
                                      ),
                                    );
                                    markChanged();
                                  }}
                                />
                              </div>
                              <Button
                                type="button"
                                variant="ghost"
                                aria-label={`${text("حذف البصمة", "Remove punch", "اندراج حذف کریں")} ${index + 1}`}
                                onClick={() => {
                                  setPunches(
                                    punches.filter(
                                      (item) => item.key !== punch.key,
                                    ),
                                  );
                                  markChanged();
                                }}
                              >
                                {text("حذف", "Remove", "حذف")}
                              </Button>
                            </div>
                          ))}
                          <Button
                            type="button"
                            variant="outline"
                            disabled={punches.length >= 32}
                            onClick={() => {
                              setPunches([
                                ...punches,
                                {
                                  key: nextKey,
                                  eventType: "check_in",
                                  time: "",
                                },
                              ]);
                              setNextKey(nextKey + 1);
                              markChanged();
                            }}
                          >
                            {text(
                              "إضافة بصمة",
                              "Add punch",
                              "اندراج شامل کریں",
                            )}
                          </Button>
                        </div>
                      </fieldset>
                      <div className="flex flex-wrap items-center gap-3">
                        <Button disabled={simulate.isPending || !workDate}>
                          {simulate.isPending
                            ? text(
                                "جارٍ الحساب…",
                                "Calculating…",
                                "حساب ہو رہا ہے…",
                              )
                            : text(
                                "عرض النتيجة",
                                "Show result",
                                "نتیجہ دکھائیں",
                              )}
                        </Button>
                        <span className="text-xs text-muted-foreground">
                          {text(
                            "التجربة لا تغيّر جدولًا أو حضورًا ولا ترسل إشعارات.",
                            "Preview does not change schedules or attendance or send notifications.",
                            "پیش منظر شیڈول یا حاضری تبدیل نہیں کرتا اور اطلاع نہیں بھیجتا۔",
                          )}
                        </span>
                      </div>
                    </form>
                  </CardContent>
                </Card>
                {simulationError && (
                  <p
                    role="alert"
                    className="rounded-xl border border-destructive/30 p-4 text-sm"
                  >
                    {normalizeDigits(simulationError!.message)}
                  </p>
                )}
                {simulationResult && resultCurrent && (
                  <Card aria-live="polite">
                    <CardHeader>
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <CardTitle className="text-lg">
                          {text(
                            "نتيجة التجربة",
                            "Preview result",
                            "آزمائش کا نتیجہ",
                          )}
                        </CardTitle>
                        <Badge
                          variant={
                            simulationResult.needsReview
                              ? "outline"
                              : "secondary"
                          }
                        >
                          {simulationResult.needsReview
                            ? text(
                                "تحتاج مراجعة",
                                "Needs review",
                                "جائزہ درکار",
                              )
                            : text("مكتملة", "Complete", "مکمل")}
                        </Badge>
                      </div>
                    </CardHeader>
                    <CardContent className="space-y-5">
                      <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                        {[
                          [
                            text("العمل الفعلي", "Actual work", "اصل کام"),
                            simulationResult.actualMinutes,
                          ],
                          [
                            text(
                              "العمل العادي",
                              "Regular work",
                              "معمول کا کام",
                            ),
                            simulationResult.regularMinutes,
                          ],
                          [
                            text(
                              "إضافي ينتظر مساره",
                              "Overtime awaiting its workflow",
                              "اضافی کام منظوری کا منتظر",
                            ),
                            simulationResult.overtimeMinutes,
                          ],
                          [
                            text("التأخير", "Late arrival", "دیر سے آمد"),
                            simulationResult.lateMinutes,
                          ],
                          [
                            text(
                              "الخروج المبكر",
                              "Early departure",
                              "جلد روانگی",
                            ),
                            simulationResult.earlyMinutes,
                          ],
                          [
                            text(
                              "زيادة الاستراحة",
                              "Excess break",
                              "وقفے میں اضافہ",
                            ),
                            simulationResult.breakExcessMinutes,
                          ],
                        ].map(([label, value]) => (
                          <div
                            className="rounded-xl bg-muted/50 p-4"
                            key={String(label)}
                          >
                            <dt className="text-sm text-muted-foreground">
                              {label}
                            </dt>
                            <dd className="mt-2 font-semibold">
                              {minutes(value as number | null)}
                            </dd>
                          </div>
                        ))}
                      </dl>
                      {simulationResult.missingAttendance && (
                        <p className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-sm">
                          {text(
                            "حساب الحضور معلّق حتى معالجة البصمات الناقصة.",
                            "Attendance remains pending until missing punches are resolved.",
                            "نامکمل اندراج درست ہونے تک حاضری کا حساب زیر التوا ہے۔",
                          )}
                        </p>
                      )}
                      {simulationResult.cancelEveningPeriodIds.length > 0 && (
                        <p className="rounded-lg border border-primary/30 bg-primary/5 p-3 text-sm">
                          {text(
                            "نتيجة القاعدة: إلغاء الوردية المسائية عند التطبيق الفعلي. هذه التجربة لا تنفّذ الإلغاء.",
                            "Rule outcome: cancel the evening shift during actual processing. This preview does not execute the cancellation.",
                            "قاعدے کا نتیجہ: اصل عمل میں شام کی شفٹ منسوخ ہوگی۔ یہ پیش منظر منسوخی نافذ نہیں کرتا۔",
                          )}
                        </p>
                      )}
                      {simulationResult.issues.length > 0 && (
                        <ul className="space-y-2">
                          {simulationResult.issues.map((issue, index) => (
                            <li
                              key={`${issue.kind}-${index}`}
                              className="rounded-lg border p-3 text-sm"
                            >
                              <span className="font-medium">
                                {reviewKindLabel(issue.kind, language)}
                              </span>
                              <p className="mt-1 leading-6 text-muted-foreground">
                                {normalizeDigits(policyNote(issue.note, language))}
                              </p>
                            </li>
                          ))}
                        </ul>
                      )}
                      <details className="rounded-lg border p-3">
                        <summary className="cursor-pointer text-sm font-medium">
                          {text(
                            "كيف حُسبت النتيجة؟",
                            "How was this calculated?",
                            "یہ حساب کیسے ہوا؟",
                          )}
                        </summary>
                        <ol className="mt-3 list-inside list-decimal space-y-2 text-sm leading-6 text-muted-foreground">
                          {simulationResult.trace.map((line, index) => (
                            <li key={index}>{normalizeDigits(line)}</li>
                          ))}
                        </ol>
                      </details>
                    </CardContent>
                  </Card>
                )}
                {simulationResult && !resultCurrent && (
                  <p
                    role="status"
                    className="rounded-lg border p-4 text-sm text-muted-foreground"
                  >
                    {text(
                      "تغيّرت المدخلات. اعرض النتيجة من جديد.",
                      "Inputs changed. Run the preview again.",
                      "مدخلات تبدیل ہو گئے ہیں۔ نتیجہ دوبارہ دکھائیں۔",
                    )}
                  </p>
                )}
              </TabsContent>
              <TabsContent value="history">
                <div className="space-y-4">
                  {query.data?.versions.length === 0 && (
                    <p className="rounded-xl border border-dashed p-8 text-center text-muted-foreground">
                      {text(
                        "لا توجد إصدارات محفوظة بعد.",
                        "No saved versions yet.",
                        "ابھی کوئی محفوظ ورژن موجود نہیں۔",
                      )}
                    </p>
                  )}
                  {query.data?.versions.map((version) => (
                    <Card key={version.id}>
                      <CardHeader className="gap-2">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <CardTitle className="text-base">
                            {version.name}
                          </CardTitle>
                          <Badge
                            variant={
                              query.data.active?.id === version.id
                                ? "secondary"
                                : "outline"
                            }
                          >
                            {query.data.active?.id === version.id
                              ? text("سارية", "Active", "فعال")
                              : version.effectiveFrom > operationalDate()
                                ? text(
                                    "مجدولة للمستقبل",
                                    "Scheduled",
                                    "آئندہ کے لیے مقرر",
                                  )
                                : text("سابقة", "Previous", "سابقہ")}
                          </Badge>
                        </div>
                        <p className="text-sm text-muted-foreground">
                          {text("سارية من", "Effective from", "نافذ از")}{" "}
                          {version.effectiveFrom} ·{" "}
                          {text("حُفظت", "Saved", "محفوظ")}{" "}
                          {formatDateTime(
                            version.createdAt,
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
                      </CardHeader>
                      <CardContent className="space-y-3">
                        <p className="whitespace-pre-wrap text-sm leading-6">
                          {version.reason}
                        </p>
                        <dl className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                          {ruleFields.map(({ key, label }) => (
                            <div
                              className="flex justify-between gap-3 rounded-lg bg-muted/40 p-3 text-sm"
                              key={key}
                            >
                              <dt className="text-muted-foreground">
                                {pickCopy(language, label)}
                              </dt>
                              <dd className="shrink-0 font-medium">
                                {minutes(version.rules[key])}
                              </dd>
                            </div>
                          ))}
                        </dl>
                        {(() => {
                          const previous = previousPolicyVersion(
                            query.data?.versions ?? [],
                            version,
                          );
                          if (!previous) return null;
                          const changes = ruleFields.filter(
                            ({ key }) =>
                              previous.rules[key] !== version.rules[key],
                          );
                          return (
                            <details className="rounded-lg border p-3">
                              <summary className="cursor-pointer text-sm font-medium">
                                {text(
                                  "التغييرات عن الإصدار السابق",
                                  "Changes from the preceding version",
                                  "سابقہ ورژن سے تبدیلیاں",
                                )}
                              </summary>
                              <p className="mt-3 text-xs text-muted-foreground">
                                {previous.name} ·{" "}
                                <bdi>{previous.effectiveFrom}</bdi>
                              </p>
                              {changes.length ? (
                                <div className="mt-3 overflow-x-auto">
                                  <table className="w-full text-start text-sm">
                                    <thead>
                                      <tr className="border-b">
                                        <th className="p-2 text-start">
                                          {text("الإعداد", "Setting", "ترتیب")}
                                        </th>
                                        <th className="p-2 text-start">
                                          {text("قبل", "Before", "پہلے")}
                                        </th>
                                        <th className="p-2 text-start">
                                          {text("بعد", "After", "بعد")}
                                        </th>
                                      </tr>
                                    </thead>
                                    <tbody>
                                      {changes.map(({ key, label }) => (
                                        <tr
                                          className="border-b last:border-0"
                                          key={key}
                                        >
                                          <th className="p-2 text-start font-normal">
                                            {pickCopy(language, label)}
                                          </th>
                                          <td className="p-2">
                                            {minutes(previous.rules[key])}
                                          </td>
                                          <td className="p-2 font-semibold">
                                            {minutes(version.rules[key])}
                                          </td>
                                        </tr>
                                      ))}
                                    </tbody>
                                  </table>
                                </div>
                              ) : (
                                <p className="mt-3 text-sm">
                                  {text(
                                    "لم تتغير قيم الحساب عن الإصدار السابق.",
                                    "Calculation values are unchanged from the preceding version.",
                                    "حساب کی قدریں سابقہ ورژن جیسی ہیں۔",
                                  )}
                                </p>
                              )}
                            </details>
                          );
                        })()}
                      </CardContent>
                    </Card>
                  ))}
                </div>
              </TabsContent>
              <TabsContent value="actions">
                <PolicyActionLog
                  rows={query.data?.recentActions ?? []}
                  ready={query.data?.ready === true}
                  canReadWorkers={
                    user?.role === "admin" ||
                    permits(user?.permissions ?? [], "workers:read")
                  }
                />
              </TabsContent>
            </Tabs>
            <Dialog
              open={publishOpen}
              onOpenChange={(value) => {
                if (!publish.isPending) setPublishOpen(value);
              }}
            >
              <DialogContent
                className="max-h-[90dvh] overflow-y-auto sm:max-w-xl"
                dir={language === "en" ? "ltr" : "rtl"}
              >
                <DialogHeader>
                  <DialogTitle>
                    {text(
                      "إصدار سياسة جديد",
                      "New policy version",
                      "پالیسی کا نیا ورژن",
                    )}
                  </DialogTitle>
                  <DialogDescription>
                    {text(
                      "يبدأ الإصدار في التاريخ المحدد، وتحتفظ الأيام السابقة بسياساتها.",
                      "The version starts on its effective date; previous days retain their policies.",
                      "ورژن مقررہ تاریخ سے نافذ ہوگا؛ سابقہ دن اپنی پالیسیاں برقرار رکھیں گے۔",
                    )}
                  </DialogDescription>
                </DialogHeader>
                <form
                  className="space-y-4"
                  onSubmit={(event) => {
                    event.preventDefault();
                    if (validPublish)
                      publish.mutate({
                        name: versionName.trim(),
                        effectiveFrom,
                        rules,
                        reason: reason.trim(),
                      });
                  }}
                >
                  <div className="grid gap-4 sm:grid-cols-2">
                    <div className="space-y-2">
                      <Label htmlFor="policy-name">
                        {text("اسم الإصدار", "Version name", "ورژن کا نام")}
                      </Label>
                      <Input
                        id="policy-name"
                        required
                        minLength={3}
                        maxLength={100}
                        value={versionName}
                        onChange={(e) => setVersionName(e.target.value)}
                      />
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="policy-effective">
                        {text(
                          "تاريخ السريان",
                          "Effective date",
                          "نفاذ کی تاریخ",
                        )}
                      </Label>
                      <Input
                        id="policy-effective"
                        type="date"
                        required
                        min={addCalendarDays(operationalDate(), 1)}
                        value={effectiveFrom}
                        onChange={(e) => setEffectiveFrom(e.target.value)}
                      />
                    </div>
                  </div>
                  <div className="grid gap-4 sm:grid-cols-2">
                    {ruleFields.map(({ key, label }) => (
                      <div className="space-y-2" key={key}>
                        <Label htmlFor={`rule-${key}`}>
                          {pickCopy(language, label)} —{" "}
                          {text("دقيقة", "min", "منٹ")}
                        </Label>
                        <Input
                          id={`rule-${key}`}
                          type="number"
                          min="0"
                          max={key === "breakMinutes" ? "120" : "60"}
                          step="1"
                          required
                          value={Number.isFinite(rules[key]) ? rules[key] : ""}
                          onChange={(e) => {
                            setRules({
                              ...rules,
                              [key]:
                                e.target.value === ""
                                  ? NaN
                                  : Number(e.target.value),
                            });
                            markChanged();
                          }}
                        />
                      </div>
                    ))}
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="policy-reason">
                      {text(
                        "سبب الإصدار",
                        "Reason for this version",
                        "اس ورژن کی وجہ",
                      )}
                    </Label>
                    <Textarea
                      id="policy-reason"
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
                      disabled={publish.isPending}
                      onClick={() => setPublishOpen(false)}
                    >
                      {text("رجوع", "Back", "واپس")}
                    </Button>
                    <Button
                      disabled={
                        !validPublish || !query.data?.ready || publish.isPending
                      }
                    >
                      {publish.isPending
                        ? text("جارٍ الحفظ…", "Saving…", "محفوظ ہو رہا ہے…")
                        : text(
                            "حفظ الإصدار",
                            "Save version",
                            "ورژن محفوظ کریں",
                          )}
                    </Button>
                  </DialogFooter>
                </form>
              </DialogContent>
            </Dialog>
          </>
        )}
      </div>
    </DashboardLayout>
  );
}
