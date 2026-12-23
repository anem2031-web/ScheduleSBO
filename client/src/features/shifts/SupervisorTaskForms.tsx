import { supervisorMessage } from "@/lib/supervisor-message";
import { policyNote } from "@/lib/policy-note";
import { useState } from "react";
import {
  OvertimeDetails,
  type OvertimeDecision,
} from "@/components/overtime/OvertimeDetails";
import {
  clockRange,
  dayLabel,
  type OvertimeRow,
} from "@/components/overtime/overtime-model";
import { approveAndForwardLabel, departureLabel } from "@/components/policies/policy-ui";
import { isDepartureChoice } from "@shared/departure-authorization";
import { RestEvidenceNotice } from "@/components/policies/RestEvidenceNotice";
import { useLanguage } from "@/lib/i18n";
import { trpc } from "@/lib/trpc";
import { operationalDate } from "@shared/operational-day";
import { shiftText, shiftTimeLabel } from "./shifts-format";
import { ShiftCorrectionAction } from "./ShiftCorrectionAction";
import type {
  Explanation,
  RestMove,
  SupervisorTask,
} from "./supervisor-tasks-model";

type Saved = () => Promise<void>;

function ExplanationForm({
  row,
  canCorrect,
  saved,
}: {
  row: Explanation;
  canCorrect: boolean;
  saved: Saved;
}) {
  const { language } = useLanguage();
  const t = (ar: string, en: string, ur: string) =>
    shiftText(language, ar, en, ur);
  const [reason, setReason] = useState("");
  const [answer, setAnswer] = useState("");
  const explain = trpc.policies.explain.useMutation({ onSuccess: saved });
  const claim = row.kind === "possible_absence";
  const early = row.kind === "early";
  const closure = early && answer === "early_closure";
  const disabled =
    explain.isPending ||
    (!closure && reason.trim().length < 3) ||
    (early && !isDepartureChoice(answer)) ||
    (claim && answer !== "present" && answer !== "absent");
  return (
    <div className="space-y-3">
      <p>{policyNote(row.note, language)}</p>
      {row.makeup && (
        <div className="rounded-xl bg-amber-50 p-3 text-sm">
          <p>
            {t("الجدول المعتمد", "Scheduled", "مقررہ وقت")} ·{" "}
            <bdi dir="ltr">
              {row.makeup.startTime} – {row.makeup.endTime}
            </bdi>
          </p>
          <p>
            {t("البصمات", "Punches", "حاضری")} ·{" "}
            <bdi dir="ltr">
              {shiftTimeLabel(row.makeup.checkInUtc, language)} –{" "}
              {shiftTimeLabel(row.makeup.checkOutUtc, language)}
            </bdi>
          </p>
          <p>
            {t(
              "مستبعد من الإضافي",
              "Excluded from overtime",
              "اوور ٹائم سے خارج",
            )}{" "}
            · {Number(row.makeup.excludedMinutes.toFixed(2))}{" "}
            {t("دقيقة", "min", "منٹ")}
          </p>
          {canCorrect && (
            <ShiftCorrectionAction
              workerId={row.workerId}
              period={row.makeup}
              language={language}
              makeup={{ id: row.id, issueHash: row.issueHash }}
            />
          )}
        </div>
      )}
      {!(row.makeup && canCorrect) && (
        <form
          className="svt-form"
          onSubmit={(event) => {
            event.preventDefault();
            if (!disabled)
              explain.mutate({
                id: row.id,
                reason: closure ? undefined : reason.trim(),
                ...(claim
                  ? {
                      attendanceClaim:
                        answer === "present" ? "present" : "absent",
                    }
                  : {}),
                ...(early && isDepartureChoice(answer)
                  ? { departureAuthorization: answer }
                  : {}),
              });
          }}
        >
          {(claim || early) && (
            <label>
              {claim
                ? t(
                    "هل حضر العامل؟",
                    "Did the worker attend?",
                    "کیا کارکن حاضر تھا؟",
                  )
                : t(
                    "هل استأذن قبل الانصراف؟",
                    "Was departure authorized?",
                    "کیا جانے کی اجازت تھی؟",
                  )}
              <select
                disabled={explain.isPending}
                value={answer}
                required
                onChange={(e) => setAnswer(e.currentTarget.value)}
              >
                <option value="">{t("اختر", "Choose", "منتخب کریں")}</option>
                <option value={claim ? "present" : "authorized"}>
                  {t("نعم", "Yes", "ہاں")}
                </option>
                <option value={claim ? "absent" : "unauthorized"}>
                  {t("لا", "No", "نہیں")}
                </option>
                {early && (
                  <option value="early_closure">
                    {departureLabel("early_closure", language)}
                  </option>
                )}
              </select>
            </label>
          )}
          {!closure && (
            <label>
              {t("إفادة المشرف", "Supervisor explanation", "سپروائزر کی وضاحت")}
              <textarea
                disabled={explain.isPending}
                required
                minLength={3}
                maxLength={2000}
                rows={3}
                value={reason}
                onChange={(event) => setReason(event.currentTarget.value)}
              />
            </label>
          )}
          {explain.error && <p role="alert">{supervisorMessage(explain.error.message, language)}</p>}
          <button type="submit" disabled={disabled}>
            {t(
              "إرسال للشؤون الإدارية",
              "Send to administration",
              "انتظامیہ کو بھیجیں",
            )}
          </button>
        </form>
      )}
    </div>
  );
}

function RestForm({ row, saved }: { row: RestMove; saved: Saved }) {
  const { language } = useLanguage();
  const t = (ar: string, en: string, ur: string) =>
    shiftText(language, ar, en, ur);
  const [reason, setReason] = useState("");
  const [choice, setChoice] = useState("");
  const today = operationalDate();
  const approved = choice === "approve";
  const expired = row.replacementDate < today;
  const verify = approved && !expired && row.originalDate <= today;
  const evidence = trpc.policies.rest.evidence.useQuery(
    { workerId: row.workerId, originalDate: row.originalDate },
    {
      enabled: verify,
      retry: false,
      refetchOnWindowFocus: false,
      refetchOnMount: "always",
    },
  );
  const decide = trpc.policies.rest.decide.useMutation({
    onSuccess: saved,
    onError: () => {
      if (verify) void evidence.refetch();
    },
  });
  const disabled =
    decide.isPending ||
    !choice ||
    reason.trim().length < 3 ||
    (approved && expired) ||
    (verify && (evidence.isError || evidence.isFetching || !evidence.data));
  return (
    <form
      className="svt-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (!disabled)
          decide.mutate({
            id: row.id,
            stage: "supervisor",
            approved,
            reason: reason.trim(),
            reviewedEvidence: verify ? evidence.data?.state : undefined,
          });
      }}
    >
      <p>
        {t("من", "From", "سے")} <bdi>{row.originalDate}</bdi>{" "}
        {t("إلى", "to", "تک")} <bdi>{row.replacementDate}</bdi>
      </p>
      <p>{row.reason}</p>
      {expired && (
        <p role="alert">
          {t(
            "انتهى تاريخ الراحة البديلة. لا يمكن الموافقة على هذا الطلب.",
            "The replacement date has passed. Approval is unavailable.",
            "متبادل تاریخ گزر چکی ہے۔ منظوری ممکن نہیں۔",
          )}
        </p>
      )}
      <label>
        {t("قرار المشرف", "Supervisor decision", "سپروائزر کا فیصلہ")}
        <select
          disabled={decide.isPending}
          required
          value={choice}
          onChange={(e) => setChoice(e.currentTarget.value)}
        >
          <option value="">{t("اختر", "Choose", "منتخب کریں")}</option>
          <option value="approve" disabled={expired}>
            {t("موافقة مبدئية", "Preliminary approval", "ابتدائی منظوری")}
          </option>
          <option value="reject">{t("رفض", "Reject", "مسترد کریں")}</option>
        </select>
      </label>
      {verify && (
        <RestEvidenceNotice
          evidence={evidence.isError ? null : evidence.data}
          busy={evidence.isFetching}
          onRefresh={() => void evidence.refetch()}
        />
      )}
      {approved && !expired && (
        <p>
          {t(
            "بموافقتك تؤكد أن العامل لم يأخذ هذه الراحة. لا يتغير الجدول حتى اعتماد الشؤون الإدارية.",
            "Approval confirms the rest day was not taken. The schedule changes only after administration approves.",
            "آپ تصدیق کرتے ہیں کہ کارکن نے آرام نہیں لیا۔ شیڈول انتظامیہ کی منظوری کے بعد تبدیل ہو گا۔",
          )}
        </p>
      )}
      <label>
        {t("سبب القرار", "Reason for decision", "فیصلے کی وجہ")}
        <textarea
          disabled={decide.isPending}
          required
          rows={3}
          minLength={3}
          maxLength={2000}
          value={reason}
          onChange={(e) => setReason(e.currentTarget.value)}
        />
      </label>
      {decide.error && <p role="alert">{supervisorMessage(decide.error.message, language)}</p>}
      <button disabled={disabled} type="submit">
        {approved
          ? approveAndForwardLabel(language)
          : choice === "reject"
            ? t("تأكيد الرفض", "Confirm rejection", "انکار کی تصدیق")
            : t("حفظ القرار", "Save decision", "فیصلہ محفوظ کریں")}
      </button>
    </form>
  );
}

function OvertimeForm({
  rows,
  date,
  saved,
  back,
}: {
  rows: OvertimeRow[];
  date?: string;
  saved: Saved;
  back: () => void;
}) {
  const { language } = useLanguage();
  const t = (ar: string, en: string, ur: string) =>
    shiftText(language, ar, en, ur);
  const [key, setKey] = useState(() => {
    const sameDay = rows.filter((row) => row.workDate === date);
    return sameDay.length === 1 ? sameDay[0].key : "";
  });
  const selected =
    rows.length === 1 ? rows[0] : rows.find((row) => row.key === key);
  const create = trpc.overtime.create.useMutation({ onSuccess: saved });
  const review = trpc.overtime.review.useMutation({ onSuccess: saved });
  const busy = create.isPending || review.isPending;
  const error = create.error ?? review.error;
  function decide(row: OvertimeRow, decision: OvertimeDecision) {
    if (busy || (decision.kind !== "review" && decision.kind !== "submit"))
      return;
    if (decision.kind === "review" && row.canReview && row.id !== null) {
      review.mutate({
        id: row.id,
        approved: decision.approved,
        note: decision.note,
        confirmedBreakWork: decision.confirmedBreakWork,
      });
    } else if (
      row.id === null &&
      row.assignmentId &&
      (row.attendanceId || row.settlementPart) &&
      (decision.kind === "review" ? row.canReview : row.canSubmit)
    ) {
      create.mutate({
        assignmentId: row.assignmentId,
        attendanceId: row.attendanceId ?? undefined,
        settlementPart: row.settlementPart,
        overtimeKind: "actual",
        reason: decision.note,
        initialDecision:
          decision.kind === "review" ? decision.approved : undefined,
        allocation: decision.allocation,
        confirmedBreakWork: decision.confirmedBreakWork,
      });
    }
  }
  return (
    <div className="space-y-4">
      <p className="text-sm">
        {t(
          "قبول المشرف مبدئي والاعتماد النهائي للشؤون الإدارية.",
          "Supervisor approval is preliminary. Administration makes the final decision.",
          "سپروائزر کی منظوری ابتدائی ہے۔ حتمی فیصلہ انتظامیہ کرتی ہے۔",
        )}
      </p>
      {rows.length > 1 && (
        <label className="svt-select">
          {t(
            "اختر يوم وفترة الزيادة",
            "Select the overtime date and shift",
            "اضافی وقت کی تاریخ اور شفٹ منتخب کریں",
          )}
          <select
            disabled={busy}
            value={selected?.key ?? ""}
            onChange={(event) => {
              setKey(event.currentTarget.value);
              create.reset();
              review.reset();
            }}
          >
            <option value="">
              {t("اختر الفترة", "Choose shift", "شفٹ منتخب کریں")}
            </option>
            {rows.map((row) => (
              <option key={row.key} value={row.key}>
                {dayLabel(row.workDate, language)} · {row.workDate} ·{" "}
                {clockRange(row.assignmentStart, row.assignmentEnd)}
              </option>
            ))}
          </select>
        </label>
      )}
      {error && <p role="alert">{supervisorMessage(error.message, language)}</p>}
      {selected && (
        <OvertimeDetails
          key={selected.key + ":" + selected.minutes}
          inline
          row={selected}
          onClose={back}
          onDecide={decide}
          busy={busy}
        />
      )}
    </div>
  );
}

export function SupervisorTaskForm({
  task,
  canCorrect,
  date,
  onSaved,
  onBack,
}: {
  task: SupervisorTask;
  canCorrect: boolean;
  date?: string;
  onSaved: () => void;
  onBack: () => void;
}) {
  const utils = trpc.useUtils();
  const saved = async () => {
    // Invalidate the affected queue and the same downstream reports as the full workspaces.
    await Promise.all([
      task.type === "rest"
        ? utils.policies.rest.invalidate()
        : task.type === "overtime"
          ? utils.overtime.invalidate()
          : Promise.all([
              utils.policies.reviews.invalidate(),
              utils.policies.history.invalidate(),
              utils.policies.breakReport.invalidate(),
            ]),
      utils.shifts.invalidate(),
      utils.schedules.invalidate(),
      utils.operations.invalidate(),
      utils.attendance.invalidate(),
    ]);
    onSaved();
  };
  if (task.type === "explain")
    return (
      <ExplanationForm row={task.row} canCorrect={canCorrect} saved={saved} />
    );
  if (task.type === "rest") return <RestForm row={task.row} saved={saved} />;
  return (
    <OvertimeForm rows={task.rows} date={date} saved={saved} back={onBack} />
  );
}
