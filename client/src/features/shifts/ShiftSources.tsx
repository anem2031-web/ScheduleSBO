import { AlertCircle, Fingerprint } from "lucide-react";
import { useAuth } from "@/_core/hooks/useAuth";
import type { Language } from "@/lib/i18n";
import { trpc } from "@/lib/trpc";
import { useQuery } from "@tanstack/react-query";
import { getQueryKey } from "@trpc/react-query";
import { requestShifts, ShiftsTimeoutError } from "./shifts-request";
import { permits } from "@shared/access-control";
import type { ShiftsBoardInput, ShiftsBoardView } from "@shared/shifts";
import { shiftText, shiftTimeLabel } from "./shifts-format";

export function SourceSummary({
  data,
  language,
}: {
  data: ShiftsBoardView;
  language: Language;
}) {
  const text = (ar: string, en: string, ur: string) =>
    shiftText(language, ar, en, ur);
  const stateLabel = (state: string) =>
    state === "ready"
      ? text("متصل", "Connected", "منسلک")
      : state === "restricted"
        ? text("حسب الصلاحية", "Restricted", "اجازت محدود")
        : state === "partial"
          ? text(
              "قيد الاستكمال",
              "Reading movements",
              "اندراجات پڑھے جا رہے ہیں",
            )
          : state === "not_configured"
            ? text("غير مفعّل", "Not configured", "فعال نہیں")
            : text("غير متاح", "Unavailable", "دستیاب نہیں");
  return (
    <>
      <div className="sp-sources">
        {(
          [
            [text("البصمة", "Biometric", "بایومیٹرک"), data.sources.biometric],
            [
              text("سجل الحضور", "Attendance records", "حاضری ریکارڈ"),
              data.sources.attendance,
            ],
            [
              text("العمل الإضافي", "Overtime", "اوور ٹائم"),
              data.sources.overtime,
            ],
          ] as const
        ).map(([label, state]) => (
          <span
            className={`sp-source ${state === "ready" ? "is-ready" : state !== "restricted" ? "is-warning" : ""}`}
            key={label}
          >
            <i aria-hidden="true" />
            {label}: {stateLabel(state)}
          </span>
        ))}
        <span className="sp-updated">
          {text("آخر تحديث", "Updated", "آخری تازہ کاری")}{" "}
          <bdi>{shiftTimeLabel(data.updatedAtUtc, language)}</bdi> ·{" "}
          {text("بتوقيت الرياض", "Riyadh time", "ریاض کا وقت")}
        </span>
      </div>
      {data.sources.biometric !== "ready" &&
        data.sources.biometric !== "restricted" && (
          <div className="sp-notice">
            <Fingerprint size={17} />
            <div>
              <p>
                {data.sources.biometric === "not_configured"
                  ? text(
                      "ربط البصمة غير مفعّل في هذه النسخة. تُعرض سجلات الحضور المتاحة في وردية دون افتراض الغياب.",
                      "Biometric integration is not configured in this instance. Available Wardia attendance records are shown without assuming absence.",
                      "اس نسخے میں بایومیٹرک رابطہ فعال نہیں۔ وردیہ کے دستیاب حاضری ریکارڈ دکھائے جاتے ہیں؛ غیر حاضری فرض نہیں کی جاتی۔",
                    )
                  : data.sources.biometric === "partial"
                    ? text(
                        "قراءة حركات البصمة قيد الاستكمال؛ النتائج الحالية أولية وقد تتغير بعد التحديث.",
                        "Biometric movements are still being read; current results are provisional and may change on refresh.",
                        "بایومیٹرک اندراجات ابھی پڑھے جا رہے ہیں؛ نتائج عارضی ہیں اور تازہ کاری پر بدل سکتے ہیں۔",
                      )
                    : text(
                        "تعذر تحديث حركات البصمة حاليًا. بيانات الحضور غير المكتملة تحتاج مراجعة.",
                        "Biometric movements could not be refreshed. Incomplete attendance data needs review.",
                        "بایومیٹرک اندراجات تازہ نہیں ہو سکے۔ نامکمل حاضری ڈیٹا کا جائزہ درکار ہے۔",
                      )}
              </p>
            </div>
          </div>
        )}
      {data.sources.attendance === "unavailable" && (
        <div className="sp-notice">
          <AlertCircle size={17} />
          <p>
            {text(
              "تعذر قراءة سجل حضور وردية. تظهر الأوقات المتاحة من المصادر الأخرى مع حالة المطابقة.",
              "Wardia attendance records are unavailable. Available observations from other sources show their reconciliation status.",
              "وردیہ کے حاضری ریکارڈ دستیاب نہیں۔ دوسرے ذرائع کے اندراجات اپنی مطابقت کی حیثیت کے ساتھ دکھائے جاتے ہیں۔",
            )}
          </p>
        </div>
      )}
      {data.sources.policyUnavailable && (
        <div className="sp-notice" role="alert">
          <AlertCircle size={17} />
          <p>
            {text(
              "تعذّر احتساب الحضور. يظهر الجدول المخطط فقط إلى أن ينجح التحديث.",
              "Attendance could not be calculated. Only the planned schedule is shown until the next successful refresh.",
              "حاضری کا حساب نہیں ہو سکا۔ کامیاب تازہ کاری تک صرف منصوبہ بند شیڈول دکھایا جائے گا۔",
            )}
          </p>
        </div>
      )}
      {data.sources.overtime === "unavailable" && (
        <div className="sp-notice">
          <AlertCircle size={17} />
          <p>
            {text(
              "تعذر تحديث طلبات العمل الإضافي. افتح صفحة العمل الإضافي لمراجعتها.",
              "Overtime requests could not be refreshed. Open Overtime to review them.",
              "اوور ٹائم کی درخواستیں تازہ نہیں ہو سکیں۔ ان کا جائزہ اوور ٹائم صفحے پر لیں۔",
            )}
          </p>
        </div>
      )}
    </>
  );
}

export function useShiftsQuery(
  input: ShiftsBoardInput,
  enabled = true,
  pauseRefresh = false,
) {
  const { user } = useAuth();
  const permissions = user?.permissions ?? [];
  const canRead = enabled && permits(permissions, "schedule:read");
  const { client } = trpc.useUtils();
  const query = useQuery({
    queryKey: [
      ...getQueryKey(trpc.shifts.board, input, "query"),
      user?.id,
      user?.role,
      permissions,
      user?.accessScope,
    ],
    queryFn: ({ signal }) =>
      requestShifts(signal, (requestSignal) =>
        client.shifts.board.query(input, { signal: requestSignal }),
      ),
    enabled: canRead,
    networkMode: "always",
    staleTime: 10_000,
    refetchInterval: (current) =>
      pauseRefresh || current.state.status === "error"
        ? false
        : current.state.data?.sources.biometric === "partial"
          ? 2500
          : 30_000,
    refetchOnWindowFocus: false,
    retry: false,
  });
  const timedOut = query.error instanceof ShiftsTimeoutError;
  // Never keep a previous response visible after the server denies access.
  const data: ShiftsBoardView | undefined =
    query.isError && !timedOut ? undefined : query.data;
  return { query, timedOut, data: canRead ? data : undefined };
}
