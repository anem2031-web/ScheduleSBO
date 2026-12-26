import type { Language } from "@/lib/i18n";
import { localizedName } from "@/lib/localized-data";
import type {
  ShiftAttendanceStatus,
  ShiftDayView,
  ShiftPeriodView,
  ShiftsWorkerView,
  ShiftMovementView,
} from "@shared/shifts";

export const shiftText = (
  language: Language,
  ar: string,
  en: string,
  ur: string,
) => ({ ar, en, ur })[language];
export const shiftWorkerName = (
  worker: Pick<ShiftsWorkerView, "name" | "nameEn" | "nameUr">,
  language: Language,
) =>
  localizedName(
    { nameAr: worker.name, nameEn: worker.nameEn, nameUr: worker.nameUr },
    language,
  );

export function shiftWorkerTitle(
  worker: Pick<ShiftsWorkerView, "jobTitleName" | "departmentName" | "rosterSupervisor">,
  language: Language,
) {
  const title = worker.jobTitleName || worker.departmentName;
  if (!worker.rosterSupervisor || /مشرف|مديرة? ال[إا]شراف|supervisor|سپروائزر/i.test(title))
    return title;
  return [title, shiftText(language, "مشرف", "Supervisor", "سپروائزر")]
    .filter(Boolean)
    .join(" · ");
}

export function shiftDateLabel(
  date: string,
  language: Language,
  options: Intl.DateTimeFormatOptions = {},
) {
  return new Intl.DateTimeFormat(
    language === "ar" ? "ar-SA" : language === "ur" ? "ur-PK" : "en-GB",
    {
      timeZone: "Asia/Riyadh",
      calendar: "gregory",
      numberingSystem: "latn",
      day: "numeric",
      month: "short",
      ...options,
    },
  ).format(new Date(`${date}T12:00:00Z`));
}

export function shiftClockRange(startTime: string, endTime: string) {
  return `${startTime.slice(0, 5)}–${endTime.slice(0, 5)}`;
}

export function plannedDifference(minutes: number | undefined, language: Language) {
  if (!minutes || !Number.isFinite(minutes)) return null;
  const hours = Number((Math.abs(minutes) / 60).toFixed(2));
  const label = minutes > 0
    ? shiftText(language, "زيادة مخططة عن ساعات البطاقة", "Planned above daily target", "روزانہ ہدف سے زیادہ")
    : shiftText(language, "نقص مخطط عن ساعات البطاقة", "Planned below daily target", "روزانہ ہدف سے کم");
  return {
    text: (minutes > 0 ? "+" : "-") + hours,
    tone: minutes > 0 ? "over" : "under",
    title: `${label} · ${Math.abs(minutes)} ${shiftText(language, "دقيقة", "min", "منٹ")}`,
  };
}

export function shiftTimeLabel(
  value: string | null | undefined,
  language: Language,
) {
  if (!value) return "—";
  return new Intl.DateTimeFormat(
    language === "ar" ? "ar-SA" : language === "ur" ? "ur-PK" : "en-GB",
    {
      timeZone: "Asia/Riyadh",
      numberingSystem: "latn",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    },
  ).format(new Date(value));
}

export function shiftMovementTime(value: string, language: Language) {
  return new Intl.DateTimeFormat(
    language === "ar" ? "ar-SA" : language === "ur" ? "ur-PK" : "en-GB",
    {
      timeZone: "Asia/Riyadh",
      calendar: "gregory",
      numberingSystem: "latn",
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    },
  ).format(new Date(value));
}

export function shiftMovementLabel(
  type: ShiftMovementView["eventType"],
  language: Language,
) {
  const labels: Record<
    ShiftMovementView["eventType"],
    [string, string, string]
  > = {
    check_in: ["دخول", "Check-in", "آمد"],
    check_out: ["انصراف", "Check-out", "روانگی"],
    break_out: ["بداية الراحة", "Break started", "وقفہ شروع"],
    break_in: ["نهاية الراحة", "Break ended", "وقفہ ختم"],
    overtime_in: ["بداية إضافي", "Overtime started", "اوور ٹائم شروع"],
    overtime_out: ["نهاية إضافي", "Overtime ended", "اوور ٹائم ختم"],
  };
  return shiftText(language, ...labels[type]);
}

export function shiftDuration(
  minutes: number | null | undefined,
  language: Language,
) {
  if (minutes == null) return "—";
  return `${new Intl.NumberFormat("en", { maximumFractionDigits: 2 }).format(minutes / 60)} ${shiftText(language, "س", "h", "گھنٹے")}`;
}

/** A start before 04:30 is the overnight part of the prior operational day. */
export function shiftTone(startTime: string): "morning" | "evening" {
  const minute =
    Number(startTime.slice(0, 2)) * 60 + Number(startTime.slice(3, 5));
  return minute >= 270 && minute < 720 ? "morning" : "evening";
}

export function shiftAttendanceLabel(
  status: ShiftAttendanceStatus,
  language: Language,
) {
  const labels: Record<ShiftAttendanceStatus, [string, string, string]> = {
    scheduled: ["مخطط", "Scheduled", "منصوبہ بند"],
    active: ["على رأس العمل", "Clocked in", "ڈیوٹی پر"],
    completed: ["حضور مكتمل", "Attendance complete", "حاضری مکمل"],
    incomplete: ["حضور غير مكتمل", "Incomplete attendance", "حاضری نامکمل"],
    needs_review: ["بحاجة لمراجعة", "Needs review", "جائزہ درکار"],
    unavailable: [
      "الحضور غير متاح",
      "Attendance unavailable",
      "حاضری دستیاب نہیں",
    ],
    not_recorded: [
      "لم تُسجّل حركات",
      "No movements recorded",
      "کوئی اندراج نہیں",
    ],
  };
  return shiftText(language, ...labels[status]);
}

export function shiftDayLabel(day: Pick<ShiftDayView, "kind" | "calendarCode" | "label">, language: Language) {
  if (day.kind === "weekly_rest")
    return shiftText(
      language,
      "راحة أسبوعية",
      "Weekly day off",
      "ہفتہ وار چھٹی",
    );
  const labels: Record<string, [string, string, string]> = {
    ANNUAL_LEAVE: ["إجازة سنوية", "Annual leave", "سالانہ چھٹی"],
    SICK_LEAVE: ["إجازة مرضية", "Sick leave", "بیماری کی چھٹی"],
    EMERGENCY_LEAVE: ["إجازة اضطرارية", "Emergency leave", "ہنگامی چھٹی"],
    UNPAID_LEAVE: ["إجازة بدون راتب", "Unpaid leave", "بلا معاوضہ چھٹی"],
    HOLIDAY: ["إجازة رسمية", "Public holiday", "عام تعطیل"],
    PUBLIC_HOLIDAY: ["إجازة رسمية", "Public holiday", "عام تعطیل"],
    WORKDAY_OVERRIDE: ["يوم عمل بدل الراحة", "Workday replacing a day off", "چھٹی کے بدلے کام کا دن"],
  };
  const label = day.calendarCode && labels[day.calendarCode.toUpperCase()];
  return label
    ? shiftText(language, ...label)
    : day.label || shiftText(language, "إجازة", "Leave", "چھٹی");
}

export function shiftIssueLabel(issue: string, language: Language) {
  const known: Record<string, [string, string, string]> = {
    missing_check_in: [
      "بصمة الدخول غير مكتملة",
      "Missing check-in",
      "داخلے کا اندراج نہیں",
    ],
    missing_check_out: [
      "بصمة الانصراف غير مكتملة",
      "Missing check-out",
      "روانگی کا اندراج نہیں",
    ],
    ambiguous: [
      "توجد حركات تحتاج مطابقة",
      "Movements need reconciliation",
      "اندراجات کی مطابقت درکار",
    ],
    overlapping_shifts: [
      "الفترات متداخلة وتحتاج مراجعة",
      "Overlapping shifts need review",
      "متداخل شفٹوں کا جائزہ درکار",
    ],
    incomplete_scan: [
      "قراءة حركات البصمة لم تكتمل",
      "Biometric scan is incomplete",
      "بایومیٹرک پڑھنا نامکمل ہے",
    ],
    duplicate_events: [
      "توجد حركات مكررة تحتاج مراجعة",
      "Duplicate movements need review",
      "دہرے اندراجات کا جائزہ درکار",
    ],
    source_conflict: [
      "تختلف بيانات مصادر الحضور",
      "Attendance sources differ",
      "حاضری کے ذرائع مختلف ہیں",
    ],
    ambiguous_assignment: [
      "لا يمكن إسناد الحركة لفترة واحدة بثقة",
      "A movement cannot be assigned to one shift reliably",
      "اندراج کو یقینی طور پر ایک شفٹ سے منسوب نہیں کیا جا سکتا",
    ],
    multiple_movements: [
      "توجد عدة بصمات دخول أو انصراف تحتاج مراجعة",
      "Multiple check-in or check-out movements need review",
      "متعدد آمد یا روانگی کے اندراجات کا جائزہ درکار",
    ],
    partial_biometric_scan: [
      "قراءة حركات البصمة لم تكتمل",
      "Biometric scan is incomplete",
      "بایومیٹرک پڑھنا نامکمل ہے",
    ],
    conflicting_sources: [
      "تختلف بيانات سجل الحضور عن البصمة",
      "Attendance records differ from biometric movements",
      "حاضری کا ریکارڈ بایومیٹرک اندراجات سے مختلف ہے",
    ],
    incomplete_break_movements: [
      "حركات بداية الراحة ونهايتها غير مكتملة",
      "Break movements are incomplete",
      "وقفے کے آغاز اور اختتام کے اندراجات نامکمل ہیں",
    ],
    invalid_movement_order: [
      "ترتيب بصمات الدخول والانصراف يحتاج مراجعة",
      "Check-in/check-out order needs review",
      "آمد اور روانگی کے اندراجات کی ترتیب کا جائزہ درکار",
    ],
    future_movement: [
      "بصمة مؤرخة في المستقبل تحتاج مراجعة",
      "A future-dated movement needs review",
      "مستقبل کی تاریخ والے اندراج کا جائزہ درکار",
    ],
    overtime_movements_require_review: [
      "حركات الإضافي تحتاج مراجعة وربطًا بطلبها",
      "Overtime movements need review against their request",
      "اوور ٹائم اندراجات کا درخواست کے ساتھ جائزہ درکار",
    ],
    unmatched_attendance_record: [
      "سجل الحضور غير مطابق لفترة محددة",
      "The attendance record is not matched to one shift",
      "حاضری کا ریکارڈ کسی ایک شفٹ سے مطابقت نہیں رکھتا",
    ],
    attendance_out_of_scope: [
      "بيانات الحضور خارج مدة ارتباطك بالعامل",
      "Attendance is outside your worker assignment dates",
      "حاضری ملازم کے ساتھ آپ کے تعلق کی مدت سے باہر ہے",
    ],
    ambiguous_worker_identity: [
      "هوية العامل تحتاج مراجعة قبل مطابقة الحضور",
      "Review the worker identity before matching attendance",
      "حاضری ملانے سے پہلے ملازم کی شناخت کا جائزہ لیں",
    ],
    recorded_absence_conflict: [
      "يوجد غياب مسجل لليوم يتعارض مع حركات الحضور؛ يحتاج مراجعة.",
      "A recorded day absence conflicts with attendance movements and needs review.",
      "دن کی درج شدہ غیر حاضری حاضری کے اندراجات سے مختلف ہے؛ جائزہ درکار ہے۔",
    ],
    policy_unavailable: [
      "تعذّر احتساب الحضور حسب السياسة",
      "Attendance calculation unavailable",
      "حاضری کا حساب دستیاب نہیں",
    ],
    biometric_worker_unlinked: [
      "ربط بصمة العامل غير مكتمل؛ راجع بطاقة العامل.",
      "The worker's biometric link is incomplete; review the worker profile.",
      "ملازم کا بایومیٹرک رابطہ نامکمل ہے؛ ملازم کی پروفائل کا جائزہ لیں۔",
    ],
    invalid_attendance_time: [
      "توقيت في سجل الحضور غير صالح ويحتاج مراجعة.",
      "An attendance record contains an invalid time and needs review.",
      "حاضری کے ریکارڈ میں وقت درست نہیں؛ جائزہ درکار ہے۔",
    ],
  };
  return known[issue]
    ? shiftText(language, ...known[issue])
    : shiftText(
        language,
        "تحتاج بيانات الحضور إلى مراجعة قبل اعتمادها.",
        "Review the attendance data before relying on it.",
        "اعتماد سے پہلے حاضری کے ڈیٹا کا جائزہ لیں۔",
      );
}

export function periodPlace(period: ShiftPeriodView) {
  return Array.from(
    new Set([period.locationName, period.departmentName].filter(Boolean)),
  ).join(" · ");
}
