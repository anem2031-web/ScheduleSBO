import { useMemo, useState } from "react";
import { localizedWorkerName } from "@/lib/localized-data";
import { useLanguage } from "@/lib/i18n";
import { formatDateTime, normalizeDigits } from "@shared/display-format";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { pickCopy } from "./policy-ui";
import {
  displayedActionStatus,
  policyActionNote,
  type PolicyActionRow,
} from "./policy-action-model";

const states = [
  "pending",
  "processing",
  "completed",
  "needs_review",
  "superseded",
] as const;
const actions = [
  "cancel_evening_period",
  "refresh_worker_balances",
  "notify_supervisor",
  "notify_shift_correction",
] as const;
const selectClass =
  "h-10 w-full rounded-md border border-input bg-background px-3 text-sm";

export function PolicyActionLog({
  rows,
  ready,
  canReadWorkers,
}: {
  rows: PolicyActionRow[];
  ready: boolean;
  canReadWorkers: boolean;
}) {
  const { language } = useLanguage();
  const text = (ar: string, en: string, ur: string) =>
    pickCopy(language, [ar, en, ur]);
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("all");
  const [action, setAction] = useState("all");
  const [page, setPage] = useState(1);
  const statusLabel = (value: string) =>
    ({
      pending: text("بانتظار التنفيذ", "Pending", "عمل کا انتظار"),
      processing: text("قيد التنفيذ", "Processing", "زیرِ عمل"),
      completed: text("اكتمل الإجراء", "Completed", "مکمل"),
      needs_review: text("يحتاج مراجعة", "Needs review", "جائزہ درکار"),
      superseded: text("لم يعد مطلوبًا", "No longer required", "اب درکار نہیں"),
    })[value] ?? text("غير معروف", "Unknown", "نامعلوم");
  const actionLabel = (value: string) =>
    ({
      cancel_evening_period: text(
        "إلغاء الوردية المسائية",
        "Evening shift cancellation",
        "شام کی شفٹ کی منسوخی",
      ),
      refresh_worker_balances: text(
        "تحديث حسابات العامل",
        "Worker calculation update",
        "کارکن کے حساب کی تازہ کاری",
      ),
      notify_shift_correction: text("إشعار العامل بتصحيح الدوام", "Worker shift correction", "ملازم کو شفٹ تبدیلی کی اطلاع"),
      notify_supervisor: text(
        "إشعار المشرف",
        "Supervisor notification",
        "سپروائزر کو اطلاع",
      ),
    })[value] ?? text("إجراء آخر", "Other action", "دوسری کارروائی");
  const items = useMemo(() => {
    const needle = normalizeDigits(search).trim().toLocaleLowerCase();
    return rows.filter(
      (row) =>
        (status === "all" || displayedActionStatus(row) === status) &&
        (action === "all" || row.action === action) &&
        (!needle ||
          [row.name, row.nameEn, row.nameUr, row.employeeId, String(row.workerId), row.workDate].some(
            (value) =>
              normalizeDigits(value ?? "")
                .toLocaleLowerCase()
                .includes(needle),
          )),
    );
  }, [rows, search, status, action]);
  const pages = Math.max(1, Math.ceil(items.length / 20));
  const current = Math.min(page, pages);
  const visible = items.slice((current - 1) * 20, current * 20);
  const locale =
    language === "en" ? "en-GB" : language === "ur" ? "ur-PK" : "ar-SA";
  const stamp = (value: string | Date) =>
    formatDateTime(
      value,
      { timeZone: "Asia/Riyadh", dateStyle: "medium", timeStyle: "short" },
      locale,
    );

  if (!ready)
    return (
      <p className="rounded-xl border p-5 text-sm" role="status">
        {text(
          "سجل الإجراءات ينتظر تجهيز قاعدة البيانات.",
          "The action log awaits database setup.",
          "کارروائیوں کی تاریخ کے لیے ڈیٹا بیس تیار ہونا ضروری ہے۔",
        )}
      </p>
    );
  return (
    <div className="space-y-5">
      <Card>
        <CardContent className="grid gap-4 pt-5 sm:grid-cols-2 lg:grid-cols-3">
          <div className="space-y-2">
            <Label htmlFor="policy-action-search">
              {text("العامل أو اليوم", "Worker or date", "کارکن یا تاریخ")}
            </Label>
            <Input
              id="policy-action-search"
              type="search"
              value={search}
              onChange={(event) => {
                setSearch(event.target.value);
                setPage(1);
              }}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="policy-action-status">
              {text("الحالة", "Status", "حیثیت")}
            </Label>
            <select
              id="policy-action-status"
              className={selectClass}
              value={status}
              onChange={(event) => {
                setStatus(event.target.value);
                setPage(1);
              }}
            >
              <option value="all">
                {text("كل الحالات", "All statuses", "تمام حیثیتیں")}
              </option>
              {states.map((value) => (
                <option value={value} key={value}>
                  {statusLabel(value)}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-2">
            <Label htmlFor="policy-action-kind">
              {text("الإجراء", "Action", "کارروائی")}
            </Label>
            <select
              id="policy-action-kind"
              className={selectClass}
              value={action}
              onChange={(event) => {
                setAction(event.target.value);
                setPage(1);
              }}
            >
              <option value="all">
                {text("كل الإجراءات", "All actions", "تمام کارروائیاں")}
              </option>
              {actions.map((value) => (
                <option value={value} key={value}>
                  {actionLabel(value)}
                </option>
              ))}
            </select>
          </div>
        </CardContent>
      </Card>
      <p className="text-sm text-muted-foreground">
        {text(
          "المعروض آخر 100 إجراء ضمن أسبوعين سابقين وأسبوعين قادمين، حسب صلاحياتك.",
          "Showing up to 100 recent actions within the previous and next two weeks, within your access scope.",
          "آپ کے دائرۂ اختیار میں گزشتہ اور آئندہ دو ہفتوں کی تازہ ترین 100 کارروائیاں۔",
        )}
      </p>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        {states.map((value) => (
          <div className="rounded-xl border p-3" key={value}>
            <p className="text-xs text-muted-foreground">
              {statusLabel(value)}
            </p>
            <p className="mt-2 text-xl font-semibold">
              {
                items.filter((row) => displayedActionStatus(row) === value)
                  .length
              }
            </p>
          </div>
        ))}
      </div>
      {!visible.length ? (
        <p className="rounded-xl border border-dashed p-8 text-center text-muted-foreground">
          {text(
            "لا توجد إجراءات تطابق الفلاتر.",
            "No actions match these filters.",
            "ان فلٹرز کے مطابق کوئی کارروائی نہیں۔",
          )}
        </p>
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          {visible.map((row) => (
            <Card key={row.id}>
              <CardContent className="space-y-3 pt-5">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <p className="font-semibold">{actionLabel(row.action)}</p>
                    <a
                      className={`mt-1 block text-sm ${canReadWorkers ? "hover:underline" : ""}`}
                      href={
                        canReadWorkers ? `/workers/${row.workerId}` : undefined
                      }
                    >
                      {normalizeDigits(
                        localizedWorkerName(row, language) || text("العامل", "Worker", "کارکن"),
                      )}{" "}
                      ·{" "}
                      <bdi>
                        {normalizeDigits(
                          row.employeeId ?? String(row.workerId),
                        )}
                      </bdi>
                    </a>
                  </div>
                  <Badge
                    variant={
                      displayedActionStatus(row) === "needs_review"
                        ? "destructive"
                        : "outline"
                    }
                  >
                    {statusLabel(displayedActionStatus(row))}
                  </Badge>
                </div>
                <dl className="grid gap-2 text-sm sm:grid-cols-2">
                  <div>
                    <dt className="text-muted-foreground">
                      {text("اليوم الوظيفي", "Work date", "کام کا دن")}
                    </dt>
                    <dd>
                      <bdi>{row.workDate}</bdi>
                    </dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">
                      {text(
                        "وقت الإنشاء — الرياض",
                        "Created — Riyadh",
                        "اندراج — ریاض",
                      )}
                    </dt>
                    <dd>{stamp(row.createdAt)}</dd>
                  </div>
                  {row.completedAt && (
                    <div>
                      <dt className="text-muted-foreground">
                        {text(
                          "وقت الإكمال — الرياض",
                          "Completed — Riyadh",
                          "تکمیل — ریاض",
                        )}
                      </dt>
                      <dd>{stamp(row.completedAt)}</dd>
                    </div>
                  )}
                </dl>
                {row.lastError && (
                  <p className="rounded-lg bg-muted/50 p-3 text-sm leading-6">
                    {normalizeDigits(
                      policyActionNote(row.lastError) ??
                        text(
                          "تعذر إكمال الإجراء؛ يحتاج مراجعة مسؤول النظام.",
                          "This action needs a system administrator's review.",
                          "اس کارروائی کے لیے سسٹم ایڈمنسٹریٹر کا جائزہ درکار ہے۔",
                        ),
                    )}
                  </p>
                )}
              </CardContent>
            </Card>
          ))}
        </div>
      )}
      {pages > 1 && (
        <nav
          className="flex items-center justify-center gap-3"
          aria-label={text(
            "صفحات الإجراءات",
            "Action pages",
            "کارروائیوں کے صفحات",
          )}
        >
          <Button
            variant="outline"
            disabled={current <= 1}
            onClick={() => setPage(current - 1)}
          >
            {text("السابق", "Previous", "پچھلا")}
          </Button>
          <span className="text-sm">
            {current} / {pages}
          </span>
          <Button
            variant="outline"
            disabled={current >= pages}
            onClick={() => setPage(current + 1)}
          >
            {text("التالي", "Next", "اگلا")}
          </Button>
        </nav>
      )}
    </div>
  );
}
