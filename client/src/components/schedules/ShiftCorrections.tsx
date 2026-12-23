import { supervisorMessage } from "@/lib/supervisor-message";
import { useEffect, useState } from "react";
import { ChevronDown, ClipboardList } from "lucide-react";
import { trpc } from "@/lib/trpc";
import { useLanguage } from "@/lib/i18n";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { operationalDate } from "@shared/operational-day";
import type {
  BoardAssignment,
  BoardWorker,
  RosterDraft,
} from "./weekly-board-model";

export function ShiftCorrections({
  supervisorId,
  assignments,
  workers,
  blocked,
  drafts,
  initialReason,
  onSent,
  locked,
}: {
  supervisorId?: number;
  assignments: BoardAssignment[];
  workers: BoardWorker[];
  blocked: boolean;
  drafts: RosterDraft[];
  initialReason: string;
  onSent: (draft?: RosterDraft) => void;
  locked: boolean;
}) {
  const { language } = useLanguage();
  const t = (ar: string, en: string, ur: string) => ({ ar, en, ur })[language];
  const utils = trpc.useUtils();
  const [open, setOpen] = useState(
    () => new URLSearchParams(location.search).get("corrections") === "1",
  );
  const [selection, setSelection] = useState("");
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [remove, setRemove] = useState(false);
  const [reason, setReason] = useState("");
  const [notes, setNotes] = useState<Record<number, string>>({});
  const [status, setStatus] = useState("");
  const list = trpc.schedules.shiftCorrections.useQuery(undefined, {
    refetchOnWindowFocus: true,
    staleTime: 15000,
  });
  const rows = list.data ?? [];
  const pending = rows.filter((r) => r.status === "pending");
  const today = operationalDate();
  const options = assignments.filter(
    (a) =>
      a.supervisorId === supervisorId &&
      a.workDate <= today &&
      !pending.some((r) => r.assignmentId === a.id),
  );
  const key = (a: BoardAssignment) => [a.id, a.startTime, a.endTime].join("/");
  const selected = options.find((a) => key(a) === selection);
  const submit = trpc.schedules.submitShiftCorrection.useMutation({
    onSuccess: ({ id }, sent) => {
      setStatus(
        t(
          `أُرسل الطلب رقم ${id}. يبقى الجدول الحالي ساريًا حتى الاعتماد.`,
          `Request #${id} submitted. The roster stays unchanged until approval.`,
          `درخواست نمبر ${id} بھیج دی گئی۔ منظوری تک شیڈول برقرار رہے گا۔`,
        ),
      );
      const original = assignments.find((a) => a.id === sent.assignmentId);
      const draft = drafts.find(
        (d) =>
          d.workerId === sent.workerId && d.workDate === original?.workDate,
      );
      const sameDay = assignments.filter(
        (a) =>
          a.workerId === sent.workerId &&
          a.workDate === original?.workDate &&
          a.supervisorId === supervisorId,
      );
      const interval = draft?.intervals[0];
      const matches =
        original &&
        draft &&
        sameDay.length === 1 &&
        (!sent.proposed
          ? draft.intervals.length === 0
          : draft.intervals.length === 1 &&
            interval?.startTime === sent.proposed.startTime &&
            interval.endTime === sent.proposed.endTime &&
            (interval.breakMinutes ?? 0) === original.breakMinutes &&
            (
              [
                "costCenterId",
                "locationId",
                "departmentId",
                "jobTitleId",
              ] as const
            ).every(
              (k) => interval[k] === undefined || interval[k] === original[k],
            ));
      setSelection("");
      setReason("");
      onSent(matches ? draft : undefined);
      void list.refetch();
    },
  });
  const decide = trpc.schedules.decideShiftCorrection.useMutation({
    onSuccess: async ({ approved }) => {
      setStatus(
        approved
          ? t(
              "اعتُمد التصحيح وحُدّث الجدول.",
              "Correction approved and roster updated.",
              "منظوری کے بعد شیڈول تبدیل ہو گیا۔",
            )
          : t(
              "رُفض الطلب وبقي الجدول كما هو.",
              "Request rejected. Roster unchanged.",
              "درخواست مسترد ہوئی۔ شیڈول برقرار ہے۔",
            ),
      );
      await Promise.all([
        list.refetch(),
        ...(approved
          ? [
              utils.schedules.invalidate(),
              utils.shifts.board.invalidate(),
              utils.operations.invalidate(),
              utils.overtime.invalidate(),
              utils.policies.invalidate(),
            ]
          : []),
      ]);
    },
  });
  function choose(value: string) {
    setStatus("");
    submit.reset();
    setSelection(value);
    const a = options.find((item) => key(item) === value);
    if (!a) return;
    const draft = drafts.find(
      (d) => d.workerId === a.workerId && d.workDate === a.workDate,
    );
    const single =
      assignments.filter(
        (p) =>
          p.supervisorId === supervisorId &&
          p.workerId === a.workerId &&
          p.workDate === a.workDate,
      ).length === 1;
    const proposed =
      single && draft?.intervals.length === 1 ? draft.intervals[0] : undefined;
    setRemove(!!(single && draft && !draft.intervals.length));
    setStart(proposed?.startTime ?? a.startTime);
    setEnd(proposed?.endTime ?? a.endTime);
    setReason(draft ? initialReason : "");
  }
  useEffect(() => {
    if (!blocked) return;
    setOpen(true);
    const matches = options.filter((a) =>
      drafts.some(
        (d) =>
          d.workerId === a.workerId &&
          d.workDate === a.workDate &&
          !d.intervals.some(
            (i) => i.startTime === a.startTime && i.endTime === a.endTime,
          ),
      ),
    );
    if (matches.length === 1) choose(key(matches[0]));
  }, [blocked]);
  const error = list.error ?? submit.error ?? decide.error;
  return (
    <section className="rounded-2xl border bg-card text-sm">
      <button
        type="button"
        aria-expanded={open}
        className="flex w-full items-center gap-2 p-4 text-start font-semibold"
        onClick={() => {
          if (!open) void list.refetch();
          setOpen(!open);
        }}
      >
        <ClipboardList className="size-4" />
        {supervisorId
          ? t(
              "طلب تعديل بعد البصمة",
              "Request shift correction",
              "حاضری کے بعد تبدیلی کی درخواست",
            )
          : t(
              "طلبات تعديل الدوام بعد البصمة",
              "Shift correction requests",
              "حاضری کے بعد تبدیلی کی درخواستیں",
            )}
        {!!pending.length && (
          <span className="rounded-full bg-amber-100 px-3 py-1 text-xs text-amber-950">
            {pending.length} {t("بانتظار القرار", "pending", "زیر غور")}
          </span>
        )}
        <ChevronDown className={`ms-auto size-4 ${open ? "rotate-180" : ""}`} />
      </button>
      {open && (
        <div className="space-y-3 border-t p-4">
          {status && (
            <p role="status" className="text-emerald-800">
              {status}
            </p>
          )}
          {error && (
            <p role="alert" className="text-destructive">
              {supervisorMessage(error.message, language)}
            </p>
          )}
          {list.isLoading && (
            <p>
              {t(
                "جارٍ تحميل الطلبات…",
                "Loading requests…",
                "درخواستیں لوڈ ہو رہی ہیں…",
              )}
            </p>
          )}
          {supervisorId && !locked && (
            <div className="space-y-3">
              <p className="text-muted-foreground">
                {t(
                  "اختر من فتراتك المحفوظة في الصفحة الحالية. يبقى الموعد الأصلي حتى الاعتماد. لا يحفظ الطلب تعديلات المسودة الأخرى.",
                  "Choose a saved shift on this page. The shift stays unchanged until approval. Other drafts are not submitted.",
                  "اس صفحے سے محفوظ شفٹ منتخب کریں۔ منظوری تک اصل وقت برقرار رہے گا۔ دیگر مسودے شامل نہیں ہوں گے۔",
                )}
              </p>
              <select
                className="w-full rounded-lg border bg-background p-2"
                value={selected ? selection : ""}
                disabled={submit.isPending}
                aria-label={t("الفترة الأصلية", "Original shift", "اصل شفٹ")}
                onChange={(e) => choose(e.target.value)}
              >
                <option value="">
                  {t(
                    "اختر العامل والفترة",
                    "Choose worker and shift",
                    "کارکن اور شفٹ منتخب کریں",
                  )}
                </option>
                {options.map((a) => (
                  <option key={a.id} value={key(a)}>
                    {workers.find((w) => w.id === a.workerId)?.name} ·{" "}
                    {a.workDate} · {a.startTime} – {a.endTime}
                  </option>
                ))}
              </select>
              {selected && (
                <fieldset
                  disabled={submit.isPending}
                  className="flex flex-wrap items-end gap-3"
                >
                  <label>
                    {t("الطلب", "Request", "درخواست")}
                    <select
                      className="mt-1 block h-10 rounded-lg border bg-background px-2"
                      value={remove ? "remove" : "time"}
                      onChange={(e) => setRemove(e.target.value === "remove")}
                    >
                      <option value="time">
                        {t("تعديل الوقت", "Change times", "وقت تبدیل کریں")}
                      </option>
                      <option value="remove">
                        {t("إلغاء الفترة", "Cancel shift", "شفٹ منسوخ کریں")}
                      </option>
                    </select>
                  </label>
                  {!remove && (
                    <>
                      <label>
                        {t("البداية المقترحة", "New start", "نیا آغاز")}
                        <Input
                          type="time"
                          value={start}
                          onChange={(e) => setStart(e.target.value)}
                        />
                      </label>
                      <label>
                        {t("النهاية المقترحة", "New end", "نیا اختتام")}
                        <Input
                          type="time"
                          value={end}
                          onChange={(e) => setEnd(e.target.value)}
                        />
                      </label>
                    </>
                  )}
                  <label className="min-w-48 flex-1">
                    {t("مبرر الطلب", "Reason", "وجہ")}
                    <Input
                      maxLength={1000}
                      value={reason}
                      onChange={(e) => setReason(e.target.value)}
                    />
                  </label>
                  <Button
                    disabled={
                      reason.trim().length < 3 ||
                      (!remove &&
                        (!start ||
                          !end ||
                          (start === selected.startTime &&
                            end === selected.endTime)))
                    }
                    onClick={() =>
                      submit.mutate({
                        workerId: selected.workerId,
                        assignmentId: selected.id,
                        originalStart: selected.startTime,
                        originalEnd: selected.endTime,
                        proposed: remove
                          ? null
                          : { startTime: start, endTime: end },
                        reason,
                      })
                    }
                  >
                    {t(
                      "إرسال للاعتماد",
                      "Submit for approval",
                      "منظوری کے لیے بھیجیں",
                    )}
                  </Button>
                </fieldset>
              )}
            </div>
          )}
          <h3 className="font-semibold">
            {t(
              "الطلبات المعلقة وآخر 50 قرارًا من جميع الأسابيع",
              "Pending requests and last 50 decisions across weeks",
              "تمام ہفتوں کی زیر غور درخواستیں اور آخری 50 فیصلے",
            )}
          </h3>
          {!rows.length && !list.isLoading && !error && (
            <p>{t("لا توجد طلبات", "No requests", "کوئی درخواست نہیں")}</p>
          )}
          <div className="max-h-96 space-y-2 overflow-y-auto">
            {rows.map((r) => (
              <article key={r.id} className="rounded-xl border p-3">
                <div className="flex flex-wrap items-center gap-2">
                  <strong>
                    #{r.id} · {r.worker} ({r.employeeId})
                  </strong>
                  <span>
                    {r.supervisor} · {r.date}
                  </span>
                  <span className="ms-auto font-medium">
                    {r.status === "pending"
                      ? t("بانتظار القرار", "Pending", "زیر غور")
                      : r.status === "approved"
                        ? t("معتمد", "Approved", "منظور")
                        : t("مرفوض", "Rejected", "مسترد")}
                  </span>
                </div>
                <p className="my-1">
                  {t("الأصلي", "Original", "اصل")}{" "}
                  <bdi>
                    {r.originalStart} – {r.originalEnd}
                  </bdi>{" "}
                  · {t("المطلوب", "Requested", "درخواست")}{" "}
                  <bdi>
                    {r.startTime
                      ? `${r.startTime} – ${r.endTime}`
                      : t("إلغاء الفترة", "Cancel shift", "شفٹ منسوخ کریں")}
                  </bdi>
                </p>
                <p className="break-words">{r.reason}</p>
                {r.note && (
                  <p className="break-words text-muted-foreground">
                    {t("سبب القرار", "Decision note", "فیصلے کی وجہ")} ·{" "}
                    {r.note}
                  </p>
                )}
                {!supervisorId && r.status === "pending" && (
                  <fieldset
                    disabled={decide.isPending}
                    className="mt-2 flex flex-wrap items-center gap-2"
                  >
                    <Input
                      className="min-w-48 flex-1"
                      placeholder={t(
                        "سبب القرار مطلوب",
                        "Decision reason required",
                        "فیصلے کی وجہ درکار ہے",
                      )}
                      value={notes[r.id] ?? ""}
                      maxLength={1000}
                      onChange={(e) =>
                        setNotes({ ...notes, [r.id]: e.target.value })
                      }
                    />
                    {[true, false].map((approve) => (
                      <Button
                        key={String(approve)}
                        variant={approve ? "default" : "outline"}
                        disabled={
                          (notes[r.id]?.trim().length ?? 0) < 3 ||
                          (approve && drafts.length > 0)
                        }
                        onClick={() => {
                          setStatus("");
                          decide.mutate({
                            id: r.id,
                            approve,
                            note: notes[r.id],
                          });
                        }}
                      >
                        {approve
                          ? t(
                              "اعتماد وتطبيق",
                              "Approve and apply",
                              "منظور اور نافذ کریں",
                            )
                          : t("رفض", "Reject", "مسترد")}
                      </Button>
                    ))}
                    {!!drafts.length && (
                      <p>
                        {t(
                          "احفظ مسودتك أو ألغها قبل الاعتماد.",
                          "Save or discard drafts before approval.",
                          "پہلے مسودہ محفوظ یا منسوخ کریں۔",
                        )}
                      </p>
                    )}
                  </fieldset>
                )}
              </article>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
