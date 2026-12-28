import {
  requiresAttendanceReview,
  type RestEvidence,
  type RestEvidenceState,
} from "@shared/rest-attendance";
import { useLanguage } from "@/lib/i18n";
import { Button } from "@/components/ui/button";
import { pickCopy } from "./policy-ui";

const labels: Record<RestEvidenceState, [string, string, string]> = {
  future: [
    "يوم الراحة لم يبدأ",
    "Rest day has not started",
    "آرام کا دن شروع نہیں ہوا",
  ],
  worked: [
    "ثبت العمل ببصمات الدخول والخروج",
    "Work confirmed by clock-in and clock-out",
    "آمد اور روانگی سے کام کی تصدیق ہوئی",
  ],
  corrected: [
    "ثبت العمل بتصحيح حضور معتمد",
    "Work confirmed by an approved attendance correction",
    "منظور شدہ حاضری کی تصحیح سے کام کی تصدیق ہوئی",
  ],
  incomplete: [
    "حركات الحضور غير مكتملة",
    "Incomplete attendance movements",
    "حاضری کا ریکارڈ نامکمل ہے",
  ],
  no_punches: [
    "لا توجد بصمات لهذا اليوم حتى الآن",
    "No punches yet for this day",
    "اس دن کی کوئی پنچ ابھی موجود نہیں",
  ],
  partial: [
    "قراءة البصمات لم تكتمل",
    "Biometric scan is incomplete",
    "بایومیٹرک ریکارڈ ابھی نامکمل ہے",
  ],
  unavailable: [
    "مصدر البصمة غير متاح",
    "Biometric source unavailable",
    "بایومیٹرک ذریعہ دستیاب نہیں",
  ],
  unlinked: [
    "العامل غير مربوط بجهاز البصمة",
    "Worker is not linked to the biometric source",
    "کارکن بایومیٹرک سسٹم سے منسلک نہیں",
  ],
  conflict: [
    "تعارض في بيانات الحضور",
    "Conflicting attendance evidence",
    "حاضری کے ریکارڈ میں تضاد ہے",
  ],
};

export function RestEvidenceNotice({
  restCorrection,
  evidence,
  busy,
  onRefresh,
}: {
  restCorrection?: boolean;
  evidence?: RestEvidence | null;
  busy?: boolean;
  onRefresh?: () => void;
}) {
  const { language } = useLanguage();
  const text = (ar: string, en: string, ur: string) =>
    pickCopy(language, [ar, en, ur]);
  if (!onRefresh && (!evidence || evidence.state === "future")) return null;
  const review = !evidence || (restCorrection ? evidence.state !== "no_punches" : requiresAttendanceReview(evidence.state));
  return (
    <div
      role="status"
      aria-busy={busy}
      className={`space-y-1 rounded-lg border p-3 text-sm ${review ? "border-amber-500/40 bg-amber-500/10" : "border-emerald-500/40 bg-emerald-500/10"}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <strong>
          {busy
            ? text(
                "جارٍ التحقق من البصمات…",
                "Checking attendance…",
                "حاضری کی جانچ جاری ہے…",
              )
            : evidence
              ? pickCopy(language, labels[evidence.state])
              : text(
                  "تعذّر التحقق من الحضور",
                  "Attendance could not be checked",
                  "حاضری کی جانچ نہیں ہو سکی",
                )}
        </strong>
        {onRefresh && (
          <Button
            size="sm"
            type="button"
            variant="outline"
            disabled={busy}
            onClick={onRefresh}
          >
            {text("تحديث البصمات", "Refresh punches", "پنچ تازہ کریں")}
          </Button>
        )}
      </div>
      {!busy && evidence && (
        <p className="text-xs">
          {text("دخول", "In", "آمد")} {evidence.entries} ·{" "}
          {text("خروج", "Out", "روانگی")} {evidence.exits}
          {" · "}
          {text("آخر تحقق", "Checked", "جانچ")}{" "}
          <bdi>
            {new Intl.DateTimeFormat("en-GB", {
              timeZone: "Asia/Riyadh",
              dateStyle: "short",
              timeStyle: "short",
            }).format(new Date(evidence.checkedAt))}
          </bdi>
        </p>
      )}
      {!busy && review && onRefresh && !restCorrection && (
        <p>
          {text(
            "نقص البصمات لا يعني أن العامل أخذ راحته. يبقى الطلب للمراجعة حتى تكتمل البصمات أو يُعتمد تصحيح الحضور.",
            "Missing punches do not confirm rest. Final approval requires complete punches or an approved attendance correction.",
            "نامکمل پنچ آرام کا ثبوت نہیں۔ حتمی منظوری کے لیے مکمل پنچ یا منظور شدہ تصحیح درکار ہے۔",
          )}
        </p>
      )}
    </div>
  );
}
