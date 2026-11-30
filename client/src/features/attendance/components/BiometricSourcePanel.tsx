import { memo, useEffect, useId, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useLanguage } from "@/lib/i18n";
import { localizedName } from "@/lib/localized-data";
import { trpc } from "@/lib/trpc";
import { operationalDate } from "@shared/operational-day";
import { addCalendarDays, isCalendarDate } from "@shared/weekly-schedule";

type Period = "today" | "yesterday" | "custom";
type DateRange = { fromDate: string; toDate: string };

/** Mounted only by the admin's selected biometric tab. This panel has no write actions. */
function BiometricSourcePanel() {
  const { language } = useLanguage();
  const text = (ar: string, en: string, ur: string) => ({ ar, en, ur })[language];
  const [period, setPeriod] = useState<Period>("today");
  const [today, setToday] = useState(() => operationalDate());
  const [customFrom, setCustomFrom] = useState(today);
  const [customTo, setCustomTo] = useState(today);
  const fromInputId = useId();
  const toInputId = useId();
  const validationId = useId();

  useEffect(() => {
    const updateDay = () => setToday(operationalDate());
    const timer = window.setInterval(updateDay, 15_000);
    window.addEventListener("focus", updateDay);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", updateDay);
    };
  }, []);

  const dateRange = period === "custom"
    ? { fromDate: customFrom, toDate: customTo }
    : { fromDate: period === "today" ? today : addCalendarDays(today, -1),
        toDate: period === "today" ? today : addCalendarDays(today, -1) };
  const fromValid = isCalendarDate(dateRange.fromDate);
  const toValid = isCalendarDate(dateRange.toDate);
  const rangeValid = fromValid && toValid && dateRange.fromDate <= dateRange.toDate;

  return (
    <Card dir={language === "en" ? "ltr" : "rtl"}>
      <CardContent className="space-y-4 pt-6">
        <Tabs value={period} onValueChange={value => setPeriod(value as Period)}
          dir={language === "en" ? "ltr" : "rtl"}>
          <TabsList className="grid h-11 w-full grid-cols-3 sm:max-w-md">
            <TabsTrigger value="today">{text("اليوم", "Today", "آج")}</TabsTrigger>
            <TabsTrigger value="yesterday">{text("أمس", "Yesterday", "کل")}</TabsTrigger>
            <TabsTrigger value="custom">{text("مخصص", "Custom", "مخصوص")}</TabsTrigger>
          </TabsList>
          <TabsContent value={period} className="space-y-4 pt-3">
            {period === "custom" && (
              <div className="grid max-w-lg gap-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor={fromInputId}>{text("من", "From", "سے")}</Label>
                  <Input id={fromInputId} type="date" value={customFrom}
                    aria-invalid={!fromValid}
                    aria-describedby={rangeValid ? undefined : validationId}
                    onChange={event => setCustomFrom(event.target.value)} />
                </div>
                <div className="space-y-2">
                  <Label htmlFor={toInputId}>{text("إلى", "To", "تک")}</Label>
                  <Input id={toInputId} type="date" value={customTo} min={fromValid ? customFrom : undefined}
                    aria-invalid={!toValid || (fromValid && customFrom > customTo)}
                    aria-describedby={rangeValid ? undefined : validationId}
                    onChange={event => setCustomTo(event.target.value)} />
                </div>
              </div>
            )}
            {rangeValid ? (
              <BiometricMovementList key={`${dateRange.fromDate}:${dateRange.toDate}`} dateRange={dateRange} />
            ) : (
              <p id={validationId} role="alert" className="py-4 text-sm text-destructive">
                {fromValid && toValid
                  ? text("تاريخ النهاية يجب أن يساوي تاريخ البداية أو يأتي بعده.", "The end date must be on or after the start date.", "آخری تاریخ آغاز کی تاریخ یا اس کے بعد ہونی چاہیے۔")
                  : text("اختر تاريخًا صحيحًا في خانتَي من وإلى.", "Choose valid From and To dates.", "سے اور تک کے لیے درست تاریخیں منتخب کریں۔")}
              </p>
            )}
          </TabsContent>
        </Tabs>
      </CardContent>
    </Card>
  );
}

function BiometricMovementList({ dateRange }: { dateRange: DateRange }) {
  const { language } = useLanguage();
  const text = (ar: string, en: string, ur: string) => ({ ar, en, ur })[language];
  const [afterId, setAfterId] = useState("0");
  const [previousCursors, setPreviousCursors] = useState<string[]>([]);
  const utils = trpc.useUtils();
  const query = trpc.attendance.biometricSourcePage.useQuery(
    { afterId, dateRange },
    {
      retry: false,
      staleTime: 1_000,
      refetchInterval: result => result.state.data?.configured && !result.state.data.hasMore
        && !result.state.error ? 15_000 : false,
      refetchIntervalInBackground: false,
    },
  );
  const items = query.data?.items ?? [];
  const nextCursor = query.data?.nextCursor;
  const canGoNext = Boolean(
    query.data?.configured && query.data.hasMore &&
    typeof nextCursor === "string" && /^[1-9]\d{0,19}$/.test(nextCursor) && nextCursor !== afterId,
  );
  const scanning = Boolean(!query.error && query.data?.configured && !items.length && canGoNext);
  useEffect(() => {
    if (!query.isSuccess || query.isFetching || !query.data.configured) return;
    const data = query.data;
    const resume = data.items.length ? data.pageStartCursor : data.hasMore ? data.nextCursor : undefined;
    if (!resume || !/^[1-9]\d{0,19}$/.test(resume) || BigInt(resume) <= BigInt(afterId)) return;
    // Keep refreshes at the matching source batch instead of rescanning all older movements.
    if (data.items.length) utils.attendance.biometricSourcePage.setData({ afterId: resume, dateRange }, data);
    setAfterId(resume);
  }, [query.isSuccess, query.isFetching, query.data, afterId, dateRange, utils]);
  const refresh = () => {
    setPreviousCursors([]);
    if (afterId === "0") {
      void query.refetch();
    } else {
      void utils.attendance.biometricSourcePage.invalidate({ afterId: "0", dateRange });
      setAfterId("0");
    }
  };
  const movementLabels = {
    check_in: text("دخول", "Check-in", "آمد"),
    check_out: text("خروج", "Check-out", "روانگی"),
    break_out: text("خروج للاستراحة", "Break-out", "وقفے کے لیے روانگی"),
    break_in: text("عودة من الاستراحة", "Break-in", "وقفے سے واپسی"),
    overtime_in: text("بداية عمل إضافي", "Overtime-in", "اضافی کام کا آغاز"),
    overtime_out: text("نهاية عمل إضافي", "Overtime-out", "اضافی کام کا اختتام"),
  };
  const dateTime = useMemo(() => new Intl.DateTimeFormat(
    { ar: "ar-SA", en: "en-GB", ur: "ur-PK" }[language],
    {
      timeZone: "Asia/Riyadh", calendar: "gregory", year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
    },
  ), [language]);
  const formatTime = (value: string) => {
    const date = new Date(value);
    return Number.isFinite(date.getTime()) ? dateTime.format(date) : "—";
  };
  const nextPage = () => {
    if (!canGoNext || query.isFetching || !nextCursor) return;
    setPreviousCursors(cursors => [...cursors, afterId]);
    setAfterId(nextCursor);
  };
  const previousPage = () => {
    if (!previousCursors.length || query.isFetching) return;
    setAfterId(previousCursors[previousCursors.length - 1]);
    setPreviousCursors(cursors => cursors.slice(0, -1));
  };

  return (
    <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <span dir="ltr" className="text-sm text-muted-foreground">
            <time dateTime={dateRange.fromDate}>{dateRange.fromDate}</time>
            {dateRange.fromDate !== dateRange.toDate && (
              <> — <time dateTime={dateRange.toDate}>{dateRange.toDate}</time></>
            )}
          </span>
          <Button variant="outline" disabled={query.isFetching || scanning} onClick={refresh}>
            {query.isFetching ? text("جارٍ التحديث…", "Refreshing…", "تازہ ہو رہا ہے…") : text("تحديث", "Refresh", "تازہ کریں")}
          </Button>
        </div>

        {query.isLoading || scanning ? (
          <p role="status" className="py-8 text-center text-sm text-muted-foreground">
            {text("جارٍ تحميل الحركات…", "Loading movements…", "اندراجات لوڈ ہو رہے ہیں…")}
          </p>
        ) : query.error ? (
          <p role="alert" className="rounded-lg border border-destructive/20 bg-destructive/5 p-4 text-sm text-destructive">
            {text("تعذّر تحميل حركات البصمة. أعد المحاولة.", "Could not load biometric movements. Please retry.", "بایومیٹرک اندراجات لوڈ نہیں ہو سکے۔ دوبارہ کوشش کریں۔")}
          </p>
        ) : !query.data?.configured ? (
          <p role="status" className="py-8 text-center text-sm text-muted-foreground">
            {text("ربط البصمة غير مفعّل", "Biometric connection is not enabled", "بایومیٹرک کنکشن فعال نہیں ہے")}
          </p>
        ) : (
          <>
            <Table className="min-w-[680px]">
              <TableHeader>
                <TableRow>
                  <TableHead className="text-start">{text("رقم البصمة", "Biometric ID", "بایومیٹرک نمبر")}</TableHead>
                  <TableHead className="text-start">{text("اسم العامل", "Worker name", "کارکن کا نام")}</TableHead>
                  <TableHead className="text-start">{text("الرقم الوظيفي", "Employee ID", "ملازم نمبر")}</TableHead>
                  <TableHead className="text-start">{text("الجهاز", "Device", "آلہ")}</TableHead>
                  <TableHead className="text-start">{text("الحركة", "Movement", "اندراج")}</TableHead>
                  <TableHead className="text-start">{text("التاريخ والوقت (الرياض)", "Date and time (Riyadh)", "تاریخ اور وقت (ریاض)")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.length ? items.map(item => (
                  <TableRow key={item.id}>
                    <TableCell><bdi>{item.pin}</bdi></TableCell>
                    <TableCell className="whitespace-normal">{localizedName(item, language) || "—"}</TableCell>
                    <TableCell><bdi>{item.employeeId}</bdi></TableCell>
                    <TableCell className="whitespace-normal">{item.deviceName || "—"}</TableCell>
                    <TableCell>{movementLabels[item.eventType]}</TableCell>
                    <TableCell><time dateTime={item.eventTimeUtc}>{formatTime(item.eventTimeUtc)}</time></TableCell>
                  </TableRow>
                )) : (
                  <TableRow>
                    <TableCell colSpan={6} className="py-8 text-center text-muted-foreground">
                      {canGoNext
                        ? text("لا توجد حركات مطابقة هنا. اضغط التالي للمتابعة.", "No matching movements here. Select Next to continue.", "یہاں کوئی مماثل اندراج نہیں۔ جاری رکھنے کے لیے اگلا منتخب کریں۔")
                        : text("لا توجد حركات لعمال مرتبطين", "No movements for linked workers", "منسلک کارکنوں کا کوئی اندراج نہیں")}
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
            <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-4">
              <span aria-live="polite" className="text-sm text-muted-foreground">
                {text(`الصفحة ${previousCursors.length + 1}`, `Page ${previousCursors.length + 1}`, `صفحہ ${previousCursors.length + 1}`)}
              </span>
              <div className="flex gap-2">
                <Button variant="outline" disabled={!previousCursors.length || query.isFetching} onClick={previousPage}>
                  {text("السابق", "Previous", "پچھلا")}
                </Button>
                <Button variant="outline" disabled={!canGoNext || query.isFetching} onClick={nextPage}>
                  {text("التالي", "Next", "اگلا")}
                </Button>
              </div>
            </div>
          </>
        )}
    </div>
  );
}

export default memo(BiometricSourcePanel);
