import { weeklyTargetStart } from "@shared/worker-duty";
import { navigationForUser } from "@shared/navigation";
import { useEffect, useState } from "react";
import { useLocation, useRoute } from "wouter";
import { useAuth } from "@/_core/hooks/useAuth";
import { DashboardLayout } from "@/components/DashboardLayout";
import { WorkerSupervisorLinks } from "@/components/workers/WorkerSupervisorLinks";
import { WorkerOvertimeFields, overtimeDraft, overtimeInput } from "@/components/workers/WorkerOvertimeFields";
import { WorkerDutyHoursFields } from "@/components/workers/WorkerDutyHoursFields";
import { WorkerDutySummary } from "@/components/workers/WorkerDutySummary";
import { WorkerPhoto, useWorkerPhotos } from "@/components/workers/WorkerPhoto";
import { workerDutyDraftFromStored, workerDutyDraftInput, type WorkerDutyDraft } from "@/components/workers/worker-duty-form";
import { WorkerArchiveAction } from "@/components/workers/WorkerArchiveAction";
import { WorkerCalendar, type WorkerHeading } from "@/components/workers/WorkerCalendar";
import { WorkerAbsences } from "@/components/leaves/WorkerAbsences";
import { WorkerRestMoves } from "@/components/policies/WorkerRestMoves";
import WorkerPolicyHistory from "@/components/policies/WorkerPolicyHistory";
import { WorkerOvertime } from "@/components/overtime/WorkerOvertime";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  ArrowRight,
  Check,
  Clock3,
  Edit,
  Loader2,
  User,
} from "lucide-react";
import { trpc } from "@/lib/trpc";
import { toast } from "sonner";
import { riyadhDateKey } from "@/lib/operational-date";
import { sundayOf, addCalendarDays, isCalendarDate } from "@shared/weekly-schedule";
import { operationalDate } from "@shared/operational-day";
import { formatDateTime, normalizeDigits } from "@shared/display-format";
import { workerLanguageLabel } from "@shared/worker-languages";
import { permits } from "@shared/access-control";
import { useLanguage, type Language } from "@/lib/i18n";
import { localizedName, localizedJobTitle } from "@/lib/localized-data";

const WEEKDAY_LABELS = [
  "الأحد",
  "الاثنين",
  "الثلاثاء",
  "الأربعاء",
  "الخميس",
  "الجمعة",
  "السبت",
];
function todayStr() {
  return riyadhDateKey();
}
function formatDate(value: string | Date | null | undefined) {
  return value
    ? formatDateTime(
        value,
        {
          timeZone: "Asia/Riyadh",
          year: "numeric",
          month: "2-digit",
          day: "2-digit",
        },
        "ar-SA-u-ca-gregory",
      )
    : "غير مسجل";
}
function minutesToHoursLabel(min: number, language: Language = "ar") {
  const value = Math.round(Math.abs(min));
  const unit = { ar: ["س", "د"], en: ["h", "m"], ur: ["گھنٹے", "منٹ"] }[language];
  return `${min < 0 ? "-" : ""}${Math.floor(value / 60)} ${unit[0]}${value % 60 ? ` ${value % 60} ${unit[1]}` : ""}`;
}

export default function WorkerHub() {
  const { language } = useLanguage();
  const text = (ar: string, en: string, ur: string) => ({ ar, en, ur })[language];
  const [, params] = useRoute("/workers/:id");
  const [, navigate] = useLocation();
  const { user } = useAuth();
  const canManage = user?.role === "admin" || permits(user?.permissions ?? [], "workers:update");
  const canReadPolicyHistory = user?.role === "admin" ||
    (["hr_admin", "supervisor", "modifier"].includes(user?.role ?? "") &&
      permits(user?.permissions ?? [], "workers:read") && permits(user?.permissions ?? [], "schedule:read"));
  const [activeTab, setActiveTab] = useState(() => {
    const requested = new URLSearchParams(window.location.search).get("tab");
    return requested === "profile" || requested === "policy-history" ? requested : "duty";
  });
  useEffect(() => {
    if (user && activeTab === "policy-history" && !canReadPolicyHistory) setActiveTab("duty");
  }, [user, activeTab, canReadPolicyHistory]);
  const workerId = Number(params?.id ?? 0);
  const validId = Number.isInteger(workerId) && workerId > 0;
  const workerQuery = trpc.workers.getById.useQuery(
    { id: workerId },
    { enabled: validId },
  );
  const reference = trpc.workers.referenceData.useQuery(undefined, {
    enabled: validId,
  });
  const worker = workerQuery.data;
  const photos = useWorkerPhotos(user, worker && !workerQuery.isError ? [worker] : []);
  const jobs = trpc.workers.jobTitlesByDepartment.useQuery(
    { departmentId: worker?.departmentId ?? 0 },
    { enabled: !!worker?.departmentId },
  );
  const department = reference.data?.departments.find(
    (item) => item.id === worker?.departmentId,
  );
  const job = jobs.data?.find((item) => item.id === worker?.jobTitleId);
  if (!validId || workerQuery.isError || (!workerQuery.isLoading && !worker))
    return (
      <DashboardLayout>
        <Card>
          <CardHeader>
            <CardTitle>{text("بطاقة العامل", "Worker profile", "کارکن کا پروفائل")}</CardTitle>
            <CardDescription>
              {workerQuery.error?.message ?? text("اختر عاملًا من قائمة العمال.", "Select a worker from the worker list.", "کارکنوں کی فہرست سے ایک کارکن منتخب کریں۔")}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Button onClick={() => navigate("/workers")}>
              {text("فتح قائمة العمال", "Open worker list", "کارکنوں کی فہرست کھولیں")}
            </Button>
          </CardContent>
        </Card>
      </DashboardLayout>
    );
  if (workerQuery.isLoading || !worker)
    return (
      <DashboardLayout>
        <div className="flex min-h-64 items-center justify-center">
          <Loader2 className="h-7 w-7 animate-spin" />
        </div>
      </DashboardLayout>
    );
  return (
    <DashboardLayout>
      <div className="worker-hub space-y-5" dir={language === "en" ? "ltr" : "rtl"}>
        <Button variant="outline" onClick={() => navigate("/workers")}>
          <ArrowRight className="h-4 w-4 ltr:rotate-180" />
          {text("العودة إلى العمال", "Back to workers", "کارکنوں پر واپس جائیں")}
        </Button>
        <Card>
          <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3">
            <div className="flex min-w-0 items-center gap-3">
              <WorkerPhoto
                jpeg={photos[worker.id]}
                name={localizedName(worker, language)}
                className="grid size-16 shrink-0 place-items-center rounded-full bg-amber-100 text-xl font-bold text-amber-950"
              />
              <div className="min-w-0">
                <CardTitle className="text-2xl">
                  {normalizeDigits(localizedName(worker, language))}
                </CardTitle>
                <CardDescription className="mt-2">
                  {normalizeDigits(worker.employeeId)} ·{" "}
                  {normalizeDigits(department ? localizedName(department, language) : text("قسم غير محدد", "Department not set", "شعبہ مقرر نہیں"))} ·{" "}
                  {job ? localizedJobTitle(job, language) : text("مسمى غير محدد", "Job title not set", "عہدہ مقرر نہیں")}
                </CardDescription>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant="secondary">{worker.status === "active" ? text("نشط", "Active", "فعال") : worker.status === "inactive" ? text("غير نشط", "Inactive", "غیر فعال") : worker.status === "on_leave" ? text("إجازة", "On leave", "چھٹی پر") : text("منتهي الخدمة", "Employment ended", "ملازمت ختم")}</Badge>
              {user && navigationForUser(user).some(item=>item.key==="breaks")&&
                <Button variant="outline" onClick={()=>navigate("/breaks?workerId="+workerId)}>
                  {text("الاستراحات","Breaks","وقفے")}
                </Button>}
              <WorkerArchiveAction
                worker={worker}
                variant="outline"
                onCompleted={(restored) => {
                  if (!restored) navigate("/workers");
                }}
              />
            </div>
          </CardHeader>
        </Card>
        <Tabs key={workerId} dir={language === "en" ? "ltr" : "rtl"} value={activeTab} onValueChange={setActiveTab}>
          <TabsList className={`grid h-auto w-full ${canReadPolicyHistory ? "grid-cols-3" : "grid-cols-2"}`}>
            <TabsTrigger value="duty" className="gap-2 whitespace-normal px-2 py-3">
              <Clock3 className="h-4 w-4" />
              {text("الدوام", "Work schedule", "اوقات کار")}
            </TabsTrigger>
            <TabsTrigger value="profile" className="gap-2 whitespace-normal px-2 py-3">
              <User className="h-4 w-4" />
              {text("البيانات والارتباطات", "Details and assignments", "تفصیلات اور ذمہ داریاں")}
            </TabsTrigger>
            {canReadPolicyHistory && <TabsTrigger value="policy-history" className="whitespace-normal px-2 py-3">{text("سجل التعديلات", "Change history", "تبدیلیوں کی تاریخ")}</TabsTrigger>}
          </TabsList>
          <TabsContent value="duty" className="space-y-5 pt-3">
            <WorkerTimelineCard
              workerId={workerId}
              worker={{
                name: normalizeDigits(localizedName(worker, language)),
                number: normalizeDigits(worker.employeeId),
                job: job ? localizedJobTitle(job, language) : "—",
                department: department ? localizedName(department, language) : "—",
              }}
              canManage={canManage}
              onSetup={() => setActiveTab("profile")}
            />
            <details className="rounded-xl border bg-card p-4">
              <summary className="cursor-pointer font-semibold">
                {text("الجدول المسجل للعامل", "Worker’s recorded schedule", "کارکن کا درج شدہ شیڈول")}
              </summary>
              <div className="mt-4">
                <WorkerAssignmentsCard workerId={workerId} />
              </div>
            </details>
            <details className="rounded-xl border bg-card p-4">
              <summary className="cursor-pointer font-semibold">
                {text("سجل الحضور والانصراف", "Attendance history", "حاضری کی تاریخ")}
              </summary>
              <div className="mt-4">
                {canManage ? (
                  <WorkerAttendanceHistory workerId={workerId} />
                ) : (
                  <p className="text-sm text-muted-foreground">
                    {text("الساعات الفعلية ظاهرة في ملخص الدوام. فتح سجلات البصمة التفصيلية متاح للشؤون الإدارية حسب الصلاحية الحالية.", "Actual hours appear in the work summary. Detailed clock records are available to administration according to permissions.", "اصل اوقات خلاصے میں موجود ہیں۔ تفصیلی حاضری ریکارڈ اجازت کے مطابق انتظامیہ کے لیے دستیاب ہے۔")}
                  </p>
                )}
              </div>
            </details>
            <details className="rounded-xl border bg-card p-4">
              <summary className="cursor-pointer font-semibold">
                {text("الإجازات", "Leave", "چھٹیاں")}
              </summary>
              <div className="mt-4">
                <WorkerAbsences workerId={workerId} />
              </div>
            </details>
            <WorkerOvertime workerId={workerId} />
          </TabsContent>
          <TabsContent value="profile" className="space-y-5 pt-3">
            <Card>
              <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3">
                <CardTitle>{text("بيانات العامل", "Worker details", "کارکن کی تفصیلات")}</CardTitle>
                {canManage && (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => navigate(`/workers?edit=${worker.id}`)}
                  >
                    <Edit className="ml-2 h-4 w-4" />
                    {text("تعديل البيانات", "Edit details", "تفصیلات میں ترمیم")}
                  </Button>
                )}
              </CardHeader>
              <CardContent className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {[
                  [text("الرقم الوظيفي", "Employee ID", "ملازم نمبر"), worker.employeeId],
                  [text("رقم البصمة", "Fingerprint ID", "فنگر پرنٹ نمبر"), worker.fingerprintId],
                  [text("رقم هاتف العامل", "Worker phone number", "کارکن کا فون نمبر"), worker.phoneNumber],
                  [text("الاسم بالعربية", "Name in Arabic", "عربی میں نام"), worker.nameAr],
                  [text("الاسم بالإنجليزية", "Name in English", "انگریزی میں نام"), worker.nameEn],
                  [text("الجنسية", "Nationality", "قومیت"), worker.nationality],
                  [text("لغة التواصل", "Communication language", "رابطے کی زبان"), workerLanguageLabel(worker.preferredLanguage)],
                  [text("موقع العمل", "Work location", "کام کی جگہ"), (() => { const location = reference.data?.locations.find(item => item.id === worker.locationId); return location ? localizedName(location, language) : undefined; })()],
                  [text("تاريخ التعيين", "Hire date", "ملازمت کی تاریخ"), worker.hireDate ? formatDate(worker.hireDate) : ""],
                  [text("القسم", "Department", "شعبہ"), department ? localizedName(department, language) : ""],
                  [text("المسمى الوظيفي", "Job title", "عہدہ"), job ? localizedJobTitle(job, language) : ""],
                ].map(([label, value]) => (
                  <div key={label} className="rounded-lg border p-3">
                    <p className="text-xs text-muted-foreground">{label}</p>
                    <p
                      className="mt-2 font-medium"
                      dir={label === text("رقم هاتف العامل", "Worker phone number", "کارکن کا فون نمبر") ? "ltr" : undefined}
                    >
                      {normalizeDigits(value || text("غير مسجل", "Not set", "درج نہیں"))}
                    </p>
                  </div>
                ))}
              </CardContent>
            </Card>
            {canManage && (
              <WorkerOrganizationPath departmentId={worker.departmentId} />
            )}
            <WorkerSupervisorLinks workerId={workerId} canManage={canManage} />
            <WorkerScheduleCardForm
              key={workerId}
              workerId={workerId}
              canManage={canManage}
            />
            <WorkerRestMoves workerId={workerId} />
          </TabsContent>
          {canReadPolicyHistory && <TabsContent value="policy-history" className="pt-3"><WorkerPolicyHistory workerId={workerId} /></TabsContent>}
        </Tabs>
      </div>
    </DashboardLayout>
  );
}

function WorkerOrganizationPath({ departmentId }: { departmentId: number }) {
  const { language } = useLanguage();
  const text = (ar: string, en: string, ur: string) => ({ ar, en, ur })[language];
  const branches = trpc.orgStructure.listBranches.useQuery({
    activeOnly: true,
  });
  const locations = trpc.orgStructure.listLocations.useQuery({
    activeOnly: true,
  });
  const branchLinks = trpc.orgStructure.listBranchLocationLinks.useQuery();
  const departmentLinks =
    trpc.orgStructure.listLocationDepartmentLinks.useQuery();
  const errors = [
    branches.error,
    locations.error,
    branchLinks.error,
    departmentLinks.error,
  ].filter(Boolean);
  const paths = (departmentLinks.data ?? [])
    .filter((link) => link.departmentId === departmentId)
    .flatMap((link) => {
      const location = locations.data?.find(
        (item) => item.id === link.locationId,
      );
      if (!location) return [];
      const centers = (branchLinks.data ?? [])
        .filter((item) => item.locationId === location.id)
        .flatMap(
          (item) =>
            branches.data?.find((branch) => branch.id === item.branchId) ?? [],
        );
      return centers.length
        ? centers.map((center) => `${localizedName(center, language)} / ${localizedName(location, language)}`)
        : [localizedName(location, language)];
    });
  return (
    <Card>
      <CardHeader>
        <CardTitle>{text("المراكز والمواقع المرتبطة بالقسم", "Cost centers and locations linked to the department", "شعبے سے منسلک لاگت مراکز اور مقامات")}</CardTitle>
        <CardDescription>
          {text("تُستنتج من الهيكل التشغيلي. القسم المشترك قد يظهر في أكثر من موقع.", "Derived from the organization structure. A shared department may appear in multiple locations.", "تنظیمی ڈھانچے سے اخذ کیا گیا۔ مشترک شعبہ کئی مقامات پر ظاہر ہو سکتا ہے۔")}
        </CardDescription>
      </CardHeader>
      <CardContent>
        {errors.length ? (
          <p className="text-sm text-destructive">
            {text("تعذر تحميل الهيكل التشغيلي.", "Could not load the organization structure.", "تنظیمی ڈھانچہ لوڈ نہیں ہو سکا۔")}
          </p>
        ) : (
          <div className="flex flex-wrap gap-2">
            {paths.length ? (
              paths.map((path) => (
                <Badge key={path} variant="outline">
                  {path}
                </Badge>
              ))
            ) : (
              <p className="text-sm text-muted-foreground">
                {text("لم يُربط هذا القسم بموقع بعد. يمكن استكمال الربط من التهيئة.", "This department is not linked to a location yet. Complete the link in setup.", "یہ شعبہ ابھی کسی مقام سے منسلک نہیں۔ ترتیبات میں ربط مکمل کریں۔")}
              </p>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function WorkerTimelineCard({
  workerId,
  worker,
  canManage,
  onSetup,
}: {
  workerId: number;
  worker: WorkerHeading;
  canManage: boolean;
  onSetup: () => void;
}) {
  const { language } = useLanguage();
  const text = (ar: string, en: string, ur: string) => ({ ar, en, ur })[language];
  const [date, setDate] = useState(todayStr);
  const query = trpc.schedules.getWorkerTimeline.useQuery(
    { workerId, refDate: date },
    { enabled: /^\d{4}-\d{2}-\d{2}$/.test(date) },
  );
  const data = query.data;
  return (
    <>
    <WorkerCalendar workerId={workerId} worker={worker}
      date={date} selectDate={setDate} onProfile={onSetup}
      totals={data?.hasCard ? {
        required: minutesToHoursLabel(data.month.requiredMinutes, language),
        scheduled: minutesToHoursLabel(data.month.scheduledMinutes, language),
        actual: minutesToHoursLabel(data.month.actualMinutes, language),
      } : undefined}
      dayNote={data?.nonWorkingDayLabel ?? (data?.isOnLeaveToday
        ? text("إجازة", "Leave", "چھٹی")
        : data?.isRestDayToday ? text("راحة أسبوعية", "Weekly rest", "ہفتہ وار آرام") : undefined)}
    />
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <CardTitle>{text("ملخص الدوام", "Work summary", "اوقات کار کا خلاصہ")}</CardTitle>
            <CardDescription className="mt-2">
              {text("الأسبوع من الأحد إلى السبت. تُعرض ساعات العمل الصافية بعد استبعاد الاستراحة المطبقة على العامل.", "The week runs Sunday to Saturday. Net working hours exclude the worker's applicable break.", "ہفتہ اتوار سے ہفتہ تک ہے۔ خالص کام کے اوقات میں کارکن کا لاگو وقفہ شامل نہیں ہے۔")}
            </CardDescription>
          </div>
          <Input
            aria-label={text("تاريخ ملخص الدوام", "Work summary date", "اوقات کے خلاصے کی تاریخ")}
            type="date"
            className="w-auto"
            value={date}
            onChange={(event) => setDate(event.target.value)}
          />
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {query.isLoading ? (
          <Loader2 className="h-5 w-5 animate-spin" />
        ) : query.isError ? (
          <p role="alert" className="text-sm text-destructive">
            {query.error.message}
          </p>
        ) : !data?.hasCard ? (
          <div className="rounded-lg border border-dashed p-5">
            <p>{text("أكمل ساعات العامل ويوم راحته لعرض الرصيد.", "Set the worker’s hours and rest day to view the balance.", "اوقات دیکھنے کے لیے کارکن کے اوقات اور آرام کا دن مقرر کریں۔")}</p>
            {canManage && (
              <Button className="mt-3" onClick={onSetup}>
                {text("إعداد ساعات العامل", "Set worker hours", "کارکن کے اوقات مقرر کریں")}
              </Button>
            )}
          </div>
        ) : (
          <>
            {(data.isRestDayToday || data.isOnLeaveToday) && (
              <Badge variant="secondary">
                {data.nonWorkingDayLabel ??
                  (data.isOnLeaveToday ? text("إجازة مسجلة", "Recorded leave", "درج شدہ چھٹی") : text("راحة أسبوعية", "Weekly rest", "ہفتہ وار آرام"))}{" "}
                — {text("لا توجد ساعات مطلوبة لهذا اليوم", "No hours required today", "آج کوئی اوقات مطلوب نہیں")}
              </Badge>
            )}
            <div className="grid gap-4 md:grid-cols-3">
              {[
                { label: text("اليوم", "Today", "آج"), value: data.day },
                { label: "weekly" in data.week ? text("الأسبوع مع الاستراحات المدفوعة","Week incl. paid breaks","ہفتہ بشمول ادا شدہ وقفے") : text("الأسبوع", "Week", "ہفتہ"), value: data.week },
                { label: text("الشهر", "Month", "مہینہ"), value: data.month },
              ].map(({ label, value }) => (
                <div className="rounded-lg border p-4" key={label}>
                  <h3 className="font-semibold">{label}</h3>
                  <Progress
                    className="my-3 h-2"
                    value={
                      value.requiredMinutes
                        ? Math.min(
                            100,
                            (value.scheduledMinutes / value.requiredMinutes) *
                              100,
                          )
                        : 0
                    }
                  />
                  <dl className="grid grid-cols-2 gap-2 text-sm">
                    <dt className="text-muted-foreground">{text("المطلوب", "Required", "مطلوب")}</dt>
                    <dd>{minutesToHoursLabel(value.requiredMinutes, language)}</dd>
                    <dt className="text-muted-foreground">{text("المخطط", "Planned", "منصوبہ بند")}</dt>
                    <dd>{minutesToHoursLabel(value.scheduledMinutes, language)}</dd>
                    <dt className="text-muted-foreground">{text("الفعلي المسجل", "Actual recorded", "درج شدہ اصل")}</dt>
                    <dd>{minutesToHoursLabel(value.actualMinutes, language)}</dd>
                    <dt className="text-muted-foreground">{text("المعتمد من الحضور", "Approved attendance", "منظور شدہ حاضری")}</dt>
                    <dd>{value.approvedMinutes == null ? "—" : minutesToHoursLabel(value.approvedMinutes, language)}</dd>
                    <dt className="text-muted-foreground">{text("الاستراحات المدفوعة", "Paid breaks", "بااجرت وقفے")}</dt>
                    <dd>{minutesToHoursLabel(value.paidBreakMinutes, language)}</dd>
                    <dt className="font-semibold">{text("الإجمالي مع الاستراحات المدفوعة", "Total including paid breaks", "بااجرت وقفوں سمیت کل")}</dt>
                    <dd className="font-semibold">{value.approvedMinutes == null ? "—" : minutesToHoursLabel(value.approvedMinutes + value.paidBreakMinutes, language)}</dd>
                    <dt className="font-semibold">{text("المتاح للجدولة", "Available to schedule", "شیڈول کے لیے دستیاب")}</dt>
                    <dd
                      className={
                        value.scheduledMinutes > value.requiredMinutes
                          ? "text-destructive"
                          : "font-semibold text-primary"
                      }
                    >
                      {minutesToHoursLabel(value.remainingMinutes, language)}
                    </dd>
                  </dl>
                  {value.scheduledMinutes > value.requiredMinutes && (
                    <p className="mt-3 text-xs text-destructive">
                      {text("المخطط يتجاوز المطلوب بمقدار", "Planned hours exceed required hours by", "منصوبہ بند اوقات مطلوبہ اوقات سے زیادہ ہیں بمقدار")}{" "}
                      {minutesToHoursLabel(
                        value.scheduledMinutes - value.requiredMinutes, language,
                      )}
                    </p>
                  )}
                </div>
              ))}
            </div>
            <p className="text-xs leading-6 text-muted-foreground">
              {text("الفعلي من سجلات الحضور فقط؛ غياب السجل لا يحوّل الجدول إلى حضور. المعتمد يحتسب الوقت الفعلي داخل الفترات الرسمية، والزيادة الفعلية المقبولة نهائيًا من الشؤون الإدارية فقط، بعد استبعاد الراحة.", "Actual hours come only from attendance records. Approved hours count actual time within official shifts and overtime finally approved by administration, excluding breaks.", "اصل اوقات صرف حاضری ریکارڈ سے ہیں۔ منظور شدہ اوقات میں سرکاری شفٹوں کا اصل وقت اور انتظامیہ سے حتمی منظور شدہ اضافی وقت شامل ہے، وقفے کے بغیر۔")}
            </p>
            <WorkerDayTimeline workerId={workerId} date={date} />
          </>
        )}
      </CardContent>
    </Card>
    </>
  );
}

function WorkerDayTimeline({
  workerId,
  date,
}: {
  workerId: number;
  date: string;
}) {
  const query = trpc.schedules.listAssignments.useQuery({ workerId });
  const links = trpc.supervisorAssignments.listAssignments.useQuery({
    activeOnly: false,
  });
  const periods = (query.data ?? [])
    .filter(
      (item) =>
        String(
          item.workDate instanceof Date
            ? item.workDate.toISOString().slice(0, 10)
            : item.workDate,
        ).slice(0, 10) === date &&
        item.status !== "cancelled" &&
        item.status !== "transferred",
    )
    .sort((a, b) => a.startTime.localeCompare(b.startTime));
  if (query.isError)
    return <p className="text-sm text-destructive">{query.error.message}</p>;
  return (
    <div className="space-y-2">
      <h3 className="text-sm font-semibold">فترات اليوم المخططة</h3>
      {periods.length ? (
        periods.map((item) => (
          <div
            key={item.id}
            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border-r-4 border-r-primary bg-muted/40 p-3"
          >
            <span dir="ltr" className="font-semibold">
              {item.startTime.slice(0, 5)} — {item.endTime.slice(0, 5)}
              {item.crossesMidnight ? " (+1)" : ""}
            </span>
            <span className="text-sm text-muted-foreground">
              {links.data?.find(
                (link) =>
                  link.workerId === workerId &&
                  link.supervisorId === item.supervisorId,
              )?.supervisorName ?? "فترة مجدولة"}{" "}
              · {minutesToHoursLabel(item.plannedMinutes)}
            </span>
          </div>
        ))
      ) : (
        <p className="text-sm text-muted-foreground">
          لا توجد فترات مسجلة لهذا اليوم.
        </p>
      )}
    </div>
  );
}

function WorkerAssignmentsCard({ workerId }: { workerId: number }) {
  const [, navigate] = useLocation();
  const query = trpc.schedules.listAssignments.useQuery({ workerId });
  const labels: Record<string, string> = {
    planned: "مخطط",
    confirmed: "مؤكد",
    completed: "منفذ",
    cancelled: "ملغى",
    transferred: "منقول",
  };
  return (
    <div className="space-y-3">
      <Button
        variant="outline"
        size="sm"
        onClick={() => navigate(`/schedules?worker=${workerId}`)}
      >
        فتح الجدول الأسبوعي
      </Button>
      {query.isLoading ? (
        <Loader2 className="h-4 w-4 animate-spin" />
      ) : query.isError ? (
        <p className="text-destructive">{query.error.message}</p>
      ) : query.data?.length ? (
        [...query.data]
          .sort((a, b) => String(b.workDate).localeCompare(String(a.workDate)))
          .slice(0, 50)
          .map((item) => (
            <div
              key={item.id}
              className="flex flex-wrap justify-between gap-2 rounded-lg border p-3 text-sm"
            >
              <span>{formatDate(item.workDate)}</span>
              <span dir="ltr">
                {item.startTime.slice(0, 5)} — {item.endTime.slice(0, 5)}
                {item.crossesMidnight ? " (+1)" : ""}
              </span>
              <Badge variant="secondary">
                {labels[item.status] ?? item.status}
              </Badge>
            </div>
          ))
      ) : (
        <p className="text-sm text-muted-foreground">
          لا توجد فترات مجدولة بعد.
        </p>
      )}
      <p className="text-xs text-muted-foreground">
        تُعرض آخر 50 فترة مسجلة. إعداد الفترات وتعديلها من الجدول الأسبوعي.
      </p>
    </div>
  );
}

function WorkerAttendanceHistory({ workerId }: { workerId: number }) {
  const [from, setFrom] = useState(() => `${todayStr().slice(0, 7)}-01`);
  const [to, setTo] = useState(todayStr);
  const [offset, setOffset] = useState(0);
  const valid = !!from && !!to && from <= to;
  const query = trpc.attendance.getByDateRange.useQuery(
    {
      workerId,
      startDate: new Date(`${from}T00:00:00Z`),
      endDate: new Date(`${to}T00:00:00Z`),
      limit: 50,
      offset,
    },
    { enabled: valid },
  );
  const time = (value: Date | null) =>
    value
      ? formatDateTime(
          value,
          {
            timeZone: "Asia/Riyadh",
            hour: "2-digit",
            minute: "2-digit",
          },
          "ar-SA",
        )
      : "—";
  return (
    <div className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <Label>من تاريخ</Label>
          <Input
            type="date"
            value={from}
            onChange={(event) => {
              setFrom(event.target.value);
              setOffset(0);
            }}
          />
        </div>
        <div>
          <Label>إلى تاريخ</Label>
          <Input
            type="date"
            value={to}
            onChange={(event) => {
              setTo(event.target.value);
              setOffset(0);
            }}
          />
        </div>
      </div>
      {!valid ? (
        <p className="text-sm text-destructive">اختر مدى تواريخ صحيحًا.</p>
      ) : query.isLoading ? (
        <Loader2 className="h-4 w-4 animate-spin" />
      ) : query.isError ? (
        <p className="text-sm text-destructive">{query.error.message}</p>
      ) : query.data?.length ? (
        <>
          {query.data.map((row) => (
            <div
              key={row.id}
              className="grid grid-cols-2 gap-2 rounded-lg border p-3 text-sm sm:grid-cols-4"
            >
              <span>{formatDate(row.attendanceDate)}</span>
              <span>حضور: {time(row.checkInTime)}</span>
              <span>انصراف: {time(row.checkOutTime)}</span>
              <span>
                {row.policyPending ? "للمراجعة" : row.actualHours === null
                  ? "قيد الدوام"
                  : minutesToHoursLabel(
                      Math.round(Number(row.actualHours) * 60),
                    )}
              </span>
            </div>
          ))}
          <div className="flex gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={!offset}
              onClick={() => setOffset((value) => Math.max(0, value - 50))}
            >
              السابق
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={query.data.length < 50}
              onClick={() => setOffset((value) => value + 50)}
            >
              التالي
            </Button>
          </div>
        </>
      ) : (
        <p className="text-sm text-muted-foreground">
          لا توجد سجلات حضور في هذا المدى.
        </p>
      )}
    </div>
  );
}

function WorkerScheduleCardForm({
  workerId,
  canManage,
}: {
  workerId: number;
  canManage: boolean;
}) {
  const { user } = useAuth();
  const { language } = useLanguage();
  const text = (ar: string, en: string, ur: string) => ({ ar, en, ur })[language];
  canManage = canManage && (user?.role === "admin" || user?.role === "hr_admin");
  const utils = trpc.useUtils();
  const query = trpc.schedules.getWorkerCard.useQuery({ workerId });
  const branches = trpc.orgStructure.listBranches.useQuery(
    { activeOnly: true },
    { enabled: canManage },
  );
  const [duty, setDuty] = useState<WorkerDutyDraft>({hours:"",hoursIncludeBreak:false,breakMinutes:"30"});
  const [branch, setBranch] = useState("none");
  const [rest, setRest] = useState("none");
  const [error, setError] = useState("");
  const [effectiveFrom, setEffectiveFrom] = useState(() => addCalendarDays(operationalDate(), 1));
  const [overtime,setOvertime]=useState(()=>overtimeDraft());
  const currentPolicy=query.data?.overtimePolicy;
  const appliedAtDate=query.data?.scheduledOvertime?.filter(r=>r.effectiveFrom<=effectiveFrom).at(-1) ?? currentPolicy;
  const changesOvertime = !appliedAtDate || appliedAtDate.mode !== overtime.mode;
  const upcomingStart = isCalendarDate(effectiveFrom) ? weeklyTargetStart(effectiveFrom) : null;
  const proposed = overtimeInput(overtime, duty);
  const scheduledTarget = query.data?.scheduledOvertime?.find(p => p.effectiveFrom === upcomingStart);
  const [changeReason, setChangeReason] = useState("");
  useEffect(() => {
    if (!query.isSuccess) return;
    setOvertime(overtimeDraft(query.data?.overtimePolicy));
    setEffectiveFrom(query.data?.overtimePolicy?addCalendarDays(operationalDate(),1):addCalendarDays(sundayOf(operationalDate()),7));
    setDuty(query.data ? workerDutyDraftFromStored({requiredMinutes:Math.round(Number(query.data.requiredHoursPerDay)*60),hoursIncludeBreak:query.data.hoursIncludeBreak,breakMinutes:query.data.breakMinutes}) : {hours:"",hoursIncludeBreak:false,breakMinutes:"30"});
    setBranch(query.data?.branch ?? "none");
    setRest(
      query.data?.weeklyRestDay == null
        ? "none"
        : String(query.data.weeklyRestDay),
    );
  }, [query.isSuccess, query.data]);
  const save = trpc.workers.updateDutySettings.useMutation({
    onSuccess: async () => {
      setError("");
      toast.success("حُفظت الإعدادات؛ ساعات العمل الجديدة تسري من التاريخ المختار مع حفظ الماضي");
      await Promise.all([
        utils.workers.photos.list.reset(),
        utils.schedules.getWorkerCard.invalidate({ workerId }),
        utils.schedules.getWeeklyBoardPage.invalidate(),
        utils.overtime.invalidate(),
        utils.operations.timeReport.invalidate(),
        utils.operations.attendanceReport.invalidate(),
        utils.schedules.getWorkerTimeline.invalidate(),
      ]);
    },
    onError: (error) => setError(error.message),
  });
  return (
    <Card>
      <CardHeader>
        <CardTitle>{text("الساعات ويوم الراحة", "Hours and rest day", "اوقات اور آرام کا دن")}</CardTitle>
        <CardDescription>
          {text("الساعات المطلوبة خاصة بهذا العامل. إعداد فترات العمل من الجدول الأسبوعي.", "Required hours are specific to this worker. Set working periods in the weekly schedule.", "مطلوبہ اوقات اس کارکن کے لیے مخصوص ہیں۔ کام کے دورانیے ہفتہ وار شیڈول میں مقرر کریں۔")}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {query.isLoading ? (
          <Loader2 className="h-5 w-5 animate-spin" />
        ) : query.isError ? (
          <p role="alert" className="text-sm text-destructive">
            {query.error.message}
          </p>
        ) : (
          <>
            <div className="grid gap-4 sm:grid-cols-3">
              <div className="space-y-2">
                <WorkerDutyHoursFields id={`worker-duty-${workerId}`} value={duty} onChange={setDuty} disabled={!canManage} />
                {query.data?.hoursState && <div className="space-y-3 rounded-lg border p-3 text-sm">
                  <p className="font-medium">{text("الإعداد المطبق اليوم", "Settings applied today", "آج لاگو ترتیبات")}</p>
                  <WorkerDutySummary requiredMinutes={query.data.hoursState.currentMinutes} hoursIncludeBreak={query.data.hoursState.currentHoursIncludeBreak} breakMinutes={query.data.hoursState.currentBreakMinutes} />
                  {query.data.hoursState.scheduled.map(change=><div key={change.id} className="space-y-2 border-t pt-3"><p className="font-medium">{text("من", "From", "سے")} <bdi>{change.effectiveFrom}</bdi></p><WorkerDutySummary requiredMinutes={change.requiredMinutes} hoursIncludeBreak={change.hoursIncludeBreak} breakMinutes={change.breakMinutes} /><p className="text-muted-foreground">{text("الراحة الأسبوعية:", "Weekly rest:", "ہفتہ وار آرام:")} {change.weeklyRestDay===null?text("غير محددة", "Not set", "مقرر نہیں"):WEEKDAY_LABELS[change.weeklyRestDay]}</p></div>)}
                </div>}
              </div>
              <div className="space-y-2">
                <Label>يوم الراحة المعتاد</Label>
                <Select
                  value={rest}
                  disabled={!canManage}
                  onValueChange={setRest}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">غير محدد</SelectItem>
                    {[6, 0, 1, 2, 3, 4, 5].map((day) => (
                      <SelectItem value={String(day)} key={day}>
                        {WEEKDAY_LABELS[day]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label>مركز التكلفة</Label>
                {canManage ? (
                  <Select value={branch} onValueChange={setBranch}>
                    <SelectTrigger>
                      <SelectValue placeholder="اختر المركز" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">غير محدد</SelectItem>
                      {branch !== "none" &&
                        !branches.data?.some(
                          (item) => item.code === branch,
                        ) && (
                          <SelectItem value={branch}>
                            {branch} (مسجل سابقًا)
                          </SelectItem>
                        )}
                      {branches.data?.map((item) => (
                        <SelectItem value={item.code} key={item.id}>
                          {item.nameAr}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                ) : (
                  <Input disabled value={query.data?.branch ?? "غير محدد"} />
                )}
                {branches.isError && canManage && (
                  <p className="text-xs text-destructive">
                    تعذر تحميل المراكز؛ سيُحفظ المركز الحالي كما هو.
                  </p>
                )}
              </div>
            </div>
            <WorkerOvertimeFields id={`overtime-${workerId}`} disabled={!canManage} duty={duty} value={overtime} onChange={next=>{
              setOvertime(next);
              if (!effectiveFrom || sundayOf(effectiveFrom)!==effectiveFrom)
                setEffectiveFrom(addCalendarDays(sundayOf(effectiveFrom || operationalDate()),7));
            }}/>
            {currentPolicy?.mode === "weekly" && (proposed?.mode !== "weekly" || proposed.weeklyMinutes !== currentPolicy.weeklyMinutes) && (
              <p className="text-sm">
                {text("المستهدف الساري هذا الأسبوع", "Current week target", "اس ہفتے کا ہدف")} {minutesToHoursLabel(currentPolicy.weeklyMinutes,language)}
              </p>
            )}
            {canManage && proposed?.mode === "weekly" && upcomingStart && proposed.weeklyMinutes !== currentPolicy?.weeklyMinutes && proposed.weeklyMinutes !== scheduledTarget?.weeklyMinutes && (
              <p className="text-sm text-muted-foreground">
                {text("يسري المستهدف الجديد من الأحد", "New target starts on Sunday", "نیا ہدف اتوار سے شروع ہوگا")} <bdi>{upcomingStart}</bdi>
              </p>
            )}
            {query.data?.scheduledOvertime?.map(p=><p key={p.effectiveFrom} className="text-sm">
              {text("مجدول من","Scheduled from","سے مقرر")} <bdi>{p.effectiveFrom}</bdi> · {p.mode==="daily"?text("يومي","Daily","روزانہ"):text("أسبوعي","Weekly","ہفتہ وار")+" "+minutesToHoursLabel(p.weeklyMinutes,language)}
            </p>)}
            {canManage && changesOvertime && <p className="text-sm">{text("يبدأ تغيير الإضافي يوم الأحد للحفاظ على تسوية الأسبوع الحالي.","Overtime changes take effect on Sunday to preserve the current week.","تبدیلی اتوار سے نافذ ہوگی۔")}</p>}
            {canManage && <div className="grid gap-4 sm:grid-cols-2"><div className="space-y-2"><Label htmlFor="hours-effective">سريان إعدادات الدوام الجديدة</Label><Input id="hours-effective" type="date" min={addCalendarDays(operationalDate(),1)} value={effectiveFrom} onChange={event=>{
              const date=event.target.value;
              if(!changesOvertime) setOvertime(overtimeDraft(query.data?.scheduledOvertime?.filter(r=>r.effectiveFrom<=date).at(-1)??currentPolicy));
              setEffectiveFrom(date);
            }} /></div><div className="space-y-2"><Label htmlFor="hours-change-reason">سبب التعديل</Label><Input id="hours-change-reason" value={changeReason} onChange={event=>setChangeReason(event.target.value)} maxLength={2000}/></div></div>}
            {overtime.mode==="daily" && <p className="text-sm text-muted-foreground">
              {text("يُحتسب المطلوب الأسبوعي والشهري من صافي ساعات العمل، حسب أيام العمل مع استبعاد الراحة والإجازات المسجلة.", "Weekly and monthly requirements use net working hours and working days, excluding recorded rest days and leave.", "ہفتہ وار اور ماہانہ مطلوبہ اوقات خالص کام اور کام کے دنوں کے مطابق ہیں، درج شدہ آرام اور چھٹی کے دن نکال کر۔")}
            </p>}
            {canManage && (
              <p className="text-xs text-muted-foreground">
                تعديل يوم الراحة هنا يغيّر اليوم المعتاد في البطاقة. تغيير أسبوع
                معين يُراجع ضمن جدوله.
              </p>
            )}
            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
            {canManage && (
              <Button
                disabled={save.isPending}
                onClick={() => {
                  let dutyInput: ReturnType<typeof workerDutyDraftInput>["input"];
                  try {
                    dutyInput = workerDutyDraftInput(duty).input;
                  } catch {
                    setError(text("راجع الساعات والاستراحة: الساعات من 0.5 إلى 24، والاستراحة من 0 إلى 120 دقيقة، وصافي العمل 30 دقيقة على الأقل.", "Check hours and break: hours must be 0.5–24, break 0–120 whole minutes, with at least 30 net working minutes.", "اوقات اور وقفہ چیک کریں: اوقات 0.5–24، وقفہ 0–120 مکمل منٹ، اور کم از کم 30 منٹ خالص کام ہونا چاہیے۔"));
                    return;
                  }
                  if (rest === "none") {
                    setError("اختر يوم الراحة الأسبوعية للعامل.");
                    return;
                  }
                  const policy=proposed;
                  if (!policy) {setError(text("راجع الساعات اليومية","Check daily hours","ہفتہ وار گھنٹے اور منٹ چیک کریں"));return;}
                  if(changesOvertime && (!isCalendarDate(effectiveFrom) || sundayOf(effectiveFrom)!==effectiveFrom)){
                    setError(text("اختر يوم الأحد لتطبيق تغيير الإضافي","Select a Sunday for overtime changes","اتوار منتخب کریں"));return;
                  }
                  save.mutate({
                    workerId,
                    ...(changesOvertime && {overtimePolicy:policy}),
                    ...dutyInput,
                    weeklyRestDay: Number(rest),
                    branch: branch === "none" ? null : branch,
                    effectiveFrom,
                    changeReason: changeReason.trim() || "تحديث إعدادات دوام العامل للمستقبل",
                  });
                }}
              >
                {save.isPending ? (
                  <Loader2 className="ml-2 h-4 w-4 animate-spin" />
                ) : (
                  <Check className="ml-2 h-4 w-4" />
                )}
                حفظ الساعات والراحة
              </Button>
            )}
            {query.data?.p1Start && (
              <details className="rounded-lg border p-3 text-sm">
                <summary className="cursor-pointer font-medium">
                  النمط الافتراضي المسجل سابقًا
                </summary>
                <p className="mt-3" dir="ltr">
                  {query.data.p1Start.slice(0, 5)} —{" "}
                  {query.data.p1End?.slice(0, 5)}
                  {query.data.p2Start
                    ? ` / ${query.data.p2Start.slice(0, 5)} — ${query.data.p2End?.slice(0, 5)}`
                    : ""}
                </p>
                <p className="mt-2 text-xs text-muted-foreground">
                  حفظ الساعات والراحة يحافظ على هذا النمط والفترات الموجودة.
                  ترتيب الفترات الجديدة من الجدول الأسبوعي.
                </p>
              </details>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}

