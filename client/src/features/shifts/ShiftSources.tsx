import { AlertCircle, Fingerprint } from "lucide-react";
import { useAuth } from "@/_core/hooks/useAuth";
import type { Language } from "@/lib/i18n";
import { trpc } from "@/lib/trpc";
import { useEffect, useState } from "react";
import { useQuery, useQueryClient, hashKey } from "@tanstack/react-query";
import { getQueryKey } from "@trpc/react-query";
import { requestShifts, ShiftsTimeoutError } from "./shifts-request";
import { permits } from "@shared/access-control";
import {
  mergeShiftChanges,
  SHIFTS_PAGE_SIZE,
  type ShiftsBoardInput,
  type ShiftsBoardView,
} from "@shared/shifts";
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
  const staleClock =
    data.sources.checkedAtUtc &&
    Date.parse(data.updatedAtUtc) - Date.parse(data.sources.checkedAtUtc) >
      45_000;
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
                  : staleClock
                    ? text(
                        "تأخرت مزامنة البصمة. تظهر آخر الحركات المحفوظة والأرصدة تقديرية.",
                        "Clock sync is delayed. Showing saved movements and provisional balances.",
                        "حاضری کی تازہ کاری میں تاخیر ہے۔ محفوظ اندراجات اور تخمینی بقایا وقت دکھایا گیا ہے۔",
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
  const cache = useQueryClient();
  const keyFor = (page: ShiftsBoardInput) => [
    ...getQueryKey(trpc.shifts.board, page, "query"),
    user?.id,
    user?.role,
    permissions,
    user?.accessScope,
  ];
  const queryKey = keyFor(input);
  const key = hashKey(queryKey);
  const [preview, setPreview] = useState<{
    key: string;
    board: ShiftsBoardView;
    signal: AbortSignal;
  }>();
  const query = useQuery({
    queryKey,
    queryFn: ({ signal }) =>
      requestShifts(signal, async (requestSignal) => {
        // A save invalidates the schedule. Stream its confirmed plan before
        // attendance finishes, even when the prior week view is cached.
        // Ordinary polling still uses only changed rows.
        const state = cache.getQueryState<ShiftsBoardView>(queryKey);
        const previous = state?.isInvalidated ? undefined : state?.data;
        if (previous?.rowKeys?.length) {
          const updates = await client.shifts.changes.query(
            { page: input, known: previous.rowKeys },
            { signal: requestSignal },
          );
          return mergeShiftChanges(previous, updates);
        }
        if (previous)
          return client.shifts.board.query(input, { signal: requestSignal });
        const stream = await client.shifts.progressive.query(input, {
          signal: requestSignal,
        });
        let full: ShiftsBoardView | undefined;
        for await (const board of stream) {
          if (requestSignal.aborted) break;
          if (board.sources.pending) setPreview({ key, board, signal: requestSignal });
          else full = board;
        }
        if (!full) throw new Error("Incomplete shifts response");
        setPreview(current => current?.signal === requestSignal ? undefined : current);
        return full;
      }),
    enabled: canRead,
    networkMode: "always",
    staleTime: 15_000,
    refetchInterval: (current) =>
      pauseRefresh || current.state.status === "error"
        ? false
        : current.state.data?.sources.biometric === "partial"
          ? 10_000
          : 30_000,
    refetchOnWindowFocus: false,
    retry: false,
  });
  const loaded = !!query.data;
  const total = query.data?.totalWorkers ?? 0;
  useEffect(() => {
    if (!canRead || !loaded || query.isError || pauseRefresh || input.search)
      return;
    const limit = input.limit ?? SHIFTS_PAGE_SIZE;
    const offset = (input.offset ?? 0) + limit;
    if (offset >= total) return;
    const next = { ...input, offset };
    const nextKey = keyFor(next);
    // One page ahead only. Share the in-flight query if Next is clicked.
    void cache.prefetchQuery({
      queryKey: nextKey,
      staleTime: 30_000,
      retry: false,
      queryFn: ({ signal }) =>
        requestShifts(signal, (s) =>
          client.shifts.board.query(next, { signal: s }),
        ),
    });
  }, [key, loaded, total, canRead, pauseRefresh, query.isError, cache, client]);
  const timedOut = query.error instanceof ShiftsTimeoutError;
  // Never keep a previous response visible after the server denies access.
  const data: ShiftsBoardView | undefined =
    query.isError && !timedOut
      ? undefined
      : query.isFetching && preview?.key === key && !preview.signal.aborted
        ? preview.board
        : query.data;
  return { query, timedOut, data: canRead ? data : undefined };
}
