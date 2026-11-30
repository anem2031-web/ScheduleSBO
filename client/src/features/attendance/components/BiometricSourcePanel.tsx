import { memo, useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useLanguage } from "@/lib/i18n";
import { localizedName } from "@/lib/localized-data";
import { trpc } from "@/lib/trpc";

/** Mounted only by the admin's selected biometric tab. This panel has no write actions. */
function BiometricSourcePanel() {
  const { language } = useLanguage();
  const text = (ar: string, en: string, ur: string) => ({ ar, en, ur })[language];
  const [afterId, setAfterId] = useState("0");
  const [previousCursors, setPreviousCursors] = useState<string[]>([]);
  const utils = trpc.useUtils();
  const query = trpc.attendance.biometricSourcePage.useQuery(
    { afterId },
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
    if (data.items.length) utils.attendance.biometricSourcePage.setData({ afterId: resume }, data);
    setAfterId(resume);
  }, [query.isSuccess, query.isFetching, query.data, afterId, utils]);
  const refresh = () => {
    setPreviousCursors([]);
    if (afterId === "0") {
      void query.refetch();
    } else {
      void utils.attendance.biometricSourcePage.invalidate({ afterId: "0" });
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
    <Card dir={language === "en" ? "ltr" : "rtl"}>
      <CardContent className="space-y-4 pt-6">
        <div className="flex items-center justify-end">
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
      </CardContent>
    </Card>
  );
}

export default memo(BiometricSourcePanel);
