import { operationalClockMinutes } from "@shared/operational-day";
import type { Language } from "@/lib/i18n";
import { isDepartureChoice } from "@shared/departure-authorization";

export const departureLabels = {
  authorized: ["بإذن", "Authorized", "اجازت کے ساتھ"],
  unauthorized: ["بدون إذن", "Unauthorized", "بلا اجازت"],
  early_closure: ["إغلاق مبكر", "Early closure", "وقت سے پہلے بندش"],
} as const;

export function departureLabel(value: string, language: Language) {
  return pickCopy(language, isDepartureChoice(value) ? departureLabels[value] :
    ["بانتظار التصنيف", "Awaiting classification", "درجہ بندی کا انتظار"]);
}

export type PolicyRuleField =
  | "breakMinutes"
  | "lateGraceMinutes"
  | "earlyGraceMinutes"
  | "breakGraceMinutes"
  | "eveningCancellationRemainingMinutes";
export const ruleFields: {
  key: PolicyRuleField;
  label: [string, string, string];
}[] = [
  {
    key: "breakMinutes",
    label: ["الاستراحة اليومية", "Daily break", "روزانہ وقفہ"],
  },
  {
    key: "lateGraceMinutes",
    label: ["سماح التأخير", "Late-arrival grace", "دیر سے آمد کی رعایت"],
  },
  {
    key: "earlyGraceMinutes",
    label: [
      "سماح الخروج المبكر",
      "Early-departure grace",
      "جلد روانگی کی رعایت",
    ],
  },
  {
    key: "breakGraceMinutes",
    label: [
      "سماح زيادة الاستراحة",
      "Excess-break grace",
      "اضافی وقفے کی رعایت",
    ],
  },
  {
    key: "eveningCancellationRemainingMinutes",
    label: [
      "إلغاء المسائية عند متبقٍّ أقل من",
      "Cancel evening when remaining time is less than",
      "شام کی شفٹ منسوخ جب باقی وقت اس سے کم ہو",
    ],
  },
];

export const reviewKinds = [
  "possible_absence",
  "missing_punch",
  "late",
  "early",
  "break_excess",
  "break_issue",
  "break_second",
  "break_unplanned",
] as const;
export type ReviewKind = (typeof reviewKinds)[number];
export const reviewStatuses = [
  "awaiting_explanation",
  "awaiting_hr",
  "awaiting_settlement",
  "resolved",
  "withdrawn",
] as const;
export type ReviewStatus = (typeof reviewStatuses)[number];
const kindLabels: Record<ReviewKind, [string, string, string]> = {
  possible_absence: ["غياب محتمل", "Possible absence", "ممکنہ غیر حاضری"],
  missing_punch: ["بصمة ناقصة", "Missing punch", "نامکمل حاضری اندراج"],
  late: ["تأخير", "Late arrival", "دیر سے آمد"],
  early: ["خروج مبكر", "Early departure", "جلد روانگی"],
  break_excess: ["زيادة في الاستراحة", "Excess break", "وقفے میں اضافہ"],
  break_second: ["الاستراحة الثانية", "Second break", "دوسرا وقفہ"],
  break_unplanned: ["استراحة خارج الفترة المعتمدة","Unscheduled break","غیر مقررہ وقفہ"],
  break_issue: [
    "بصمات الاستراحة",
    "Break-punch issue",
    "وقفے کے اندراج کا مسئلہ",
  ],
};
const statusLabels: Record<ReviewStatus, [string, string, string]> = {
  awaiting_explanation: [
    "تنتظر تفسير المشرف",
    "Awaiting supervisor explanation",
    "سپروائزر کی وضاحت کا انتظار",
  ],
  awaiting_hr: [
    "تنتظر الشؤون الإدارية",
    "Awaiting administration",
    "انتظامیہ کا انتظار",
  ],
  resolved: ["تمت المعالجة", "Resolved", "حل شدہ"],
  awaiting_settlement: ["بانتظار تسوية الاستراحة", "Awaiting break settlement", "وقفے کے تصفیے کا انتظار"],
  withdrawn: [
    "زالت الحالة بعد التحديث",
    "Cleared after update",
    "تازہ کاری کے بعد ختم",
  ],
};
export function pickCopy(
  language: Language,
  copy: readonly [string, string, string],
) {
  return copy[language === "en" ? 1 : language === "ur" ? 2 : 0];
}
export function reviewKindLabel(kind: string, language: Language) {
  return kind in kindLabels
    ? pickCopy(language, kindLabels[kind as ReviewKind])
    : kind;
}
export function reviewStatusLabel(status: string, language: Language) {
  return status in statusLabels
    ? pickCopy(language, statusLabels[status as ReviewStatus])
    : status;
}
export function restMoveLabel(state: string, language: Language) {
  switch (state) {
    case "supervisor":
      return pickCopy(language, [
        "بانتظار موافقة المشرف",
        "Awaiting supervisor approval",
        "نگران کی منظوری کا انتظار",
      ]);
    case "administration":
      return pickCopy(language, [
        "بانتظار الشؤون الإدارية",
        "Awaiting administration",
        "انتظامیہ کا انتظار",
      ]);
    case "approved":
      return pickCopy(language, [
        "نُقلت الراحة",
        "Rest moved",
        "آرام منتقل ہو گیا",
      ]);
    case "rejected":
      return pickCopy(language, ["مرفوض", "Rejected", "مسترد"]);
    default:
      return pickCopy(language, ["قيد المراجعة", "Under review", "زیر جائزہ"]);
  }
}
export function approveAndForwardLabel(language: Language) {
  return pickCopy(language, [
    "أوافق وأرسل للشؤون الإدارية",
    "Approve and send to administration",
    "منظور کر کے انتظامیہ کو بھیجیں",
  ]);
}
/** Serialize a clock on the selected Riyadh operational day, including after midnight. */
export function policyClockIso(workDate: string, clock: string) {
  const base = Date.parse(`${workDate}T00:00:00+03:00`);
  return new Date(base + operationalClockMinutes(clock) * 60_000).toISOString();
}
