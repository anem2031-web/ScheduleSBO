import type { Language } from "@/lib/i18n";
import { formatDateTime, normalizeDigits } from "@shared/display-format";
import { pickCopy, reviewStatusLabel } from "./policy-ui";
import {
  policySnapshotChanges,
  type SnapshotRow,
  type SnapshotValue,
} from "./policy-review-model";

const states: Record<string, readonly [string, string, string]> = {
  present: ["حاضر", "Present", "حاضر"],
  absent: ["غائب — لم يحضر", "Absent — did not attend", "غائب — حاضر نہیں ہوا"],
  authorized: ["بإذن", "Authorized", "اجازت کے ساتھ"],
  unauthorized: ["بدون إذن", "Unauthorized", "بلا اجازت"],
  unclassified: [
    "لم يصنّف بعد",
    "Not classified yet",
    "ابھی درجہ بندی نہیں ہوئی",
  ],
  confirmed: ["تأكيد الحالة", "Finding confirmed", "نتیجہ تصدیق شدہ"],
  excused: ["قبول المبرر", "Justification accepted", "جواز قبول ہوا"],
  unauthorized_absence: [
    "غياب بدون إذن",
    "Unauthorized absence",
    "بلا اجازت غیر حاضری",
  ],
  corrected: ["تصحيح الحضور", "Attendance corrected", "حاضری درست ہوئی"],
  pending: ["بانتظار الاعتماد", "Awaiting approval", "منظوری کا انتظار"],
  approved: ["معتمد", "Approved", "منظور شدہ"],
  rejected: ["مرفوض", "Rejected", "مسترد"],
  cancelled: ["ملغى", "Cancelled", "منسوخ"],
};
const weekdays: readonly (readonly [string, string, string])[] = [
  ["الأحد", "Sunday", "اتوار"],
  ["الاثنين", "Monday", "پیر"],
  ["الثلاثاء", "Tuesday", "منگل"],
  ["الأربعاء", "Wednesday", "بدھ"],
  ["الخميس", "Thursday", "جمعرات"],
  ["الجمعة", "Friday", "جمعہ"],
  ["السبت", "Saturday", "ہفتہ"],
];
function display(
  value: SnapshotValue,
  kind: SnapshotRow["kind"],
  language: Language,
) {
  if (!value.available)
    return pickCopy(language, [
      "غير متاح في السجل",
      "Not available in this record",
      "اس ریکارڈ میں دستیاب نہیں",
    ]);
  if (value.value === null)
    return pickCopy(language, [
      "لا توجد قيمة مسجلة",
      "No recorded value",
      "کوئی درج شدہ قدر نہیں",
    ]);
  if (value.value === "") return pickCopy(language, ["فارغ", "Empty", "خالی"]);
  if (kind === "boolean")
    return value.value === true
      ? pickCopy(language, ["نعم", "Yes", "ہاں"])
      : value.value === false
        ? pickCopy(language, ["لا", "No", "نہیں"])
        : pickCopy(language, [
            "غير متاح في السجل",
            "Not available in this record",
            "اس ریکارڈ میں دستیاب نہیں",
          ]);
  if (kind === "instant") {
    const instant = new Date(String(value.value));
    return Number.isFinite(instant.getTime())
      ? formatDateTime(
          instant,
          { timeZone: "Asia/Riyadh", dateStyle: "short", timeStyle: "medium" },
          language === "en" ? "en-GB" : language === "ur" ? "ur-PK" : "ar-SA",
        )
      : pickCopy(language, [
          "وقت غير صالح في السجل",
          "Invalid recorded time",
          "ریکارڈ میں وقت درست نہیں",
        ]);
  }
  if (kind === "duration")
    return `${value.value} ${pickCopy(language, ["دقيقة", "min", "منٹ"])}`;
  if (kind === "hours")
    return `${value.value} ${pickCopy(language, ["ساعة", "h", "گھنٹے"])}`;
  if (kind === "weekday")
    return weekdays[Number(value.value)]
      ? pickCopy(language, weekdays[Number(value.value)])
      : String(value.value);
  if (kind === "status")
    return states[String(value.value)]
      ? pickCopy(language, states[String(value.value)])
      : reviewStatusLabel(String(value.value), language);
  return normalizeDigits(String(value.value));
}

export function PolicySnapshotChanges({
  before,
  after,
  language,
}: {
  before: unknown;
  after: unknown;
  language: Language;
}) {
  const rows = policySnapshotChanges(before, after);
  if (!rows.length)
    return (
      <p className="mt-3 text-xs text-muted-foreground">
        {pickCopy(language, [
          "لا توجد قيم مقارنة محفوظة لهذا الإجراء.",
          "No comparison values were recorded for this action.",
          "اس کارروائی کے لیے موازنہ کی اقدار محفوظ نہیں ہیں۔",
        ])}
      </p>
    );
  return (
    <div className="mt-3 overflow-x-auto rounded-lg border">
      <table className="w-full table-fixed border-collapse text-start text-xs">
        <caption className="sr-only">
          {pickCopy(language, [
            "القيم قبل التعديل وبعده — الأوقات بتوقيت الرياض",
            "Before and after values — times in Riyadh",
            "تبدیلی سے پہلے اور بعد کی اقدار — ریاض کا وقت",
          ])}
        </caption>
        <thead className="bg-muted/50">
          <tr>
            {[
              ["الحقل", "Field", "خانہ"],
              ["قبل التعديل", "Before", "تبدیلی سے پہلے"],
              ["بعد التعديل", "After", "تبدیلی کے بعد"],
            ].map((copy, index) => (
              <th
                key={index}
                scope="col"
                className="border-b p-2 text-start font-medium"
              >
                {pickCopy(language, copy as [string, string, string])}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.key} className="align-top">
              <th
                scope="row"
                className="break-words border-b p-2 text-start font-medium last:border-0"
              >
                {pickCopy(language, row.label)}
              </th>
              <td className="whitespace-pre-wrap break-words border-b p-2 text-muted-foreground">
                {display(row.before, row.kind, language)}
              </td>
              <td className="whitespace-pre-wrap break-words border-b p-2">
                {display(row.after, row.kind, language)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
