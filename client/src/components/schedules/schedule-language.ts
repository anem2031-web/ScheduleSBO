import { WEEK_DAY_NAMES } from "@shared/weekly-schedule";

export function scheduleWords(language?: string) {
  const t = (ar: string, en: string, ur: string) =>
    language === "en" ? en : language === "ur" ? ur : ar;
  return {
    t,
    direction: language === "en" ? "ltr" as const : "rtl" as const,
    weekday: (index: number) => t(WEEK_DAY_NAMES[index],
      ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"][index],
      ["اتوار", "پیر", "منگل", "بدھ", "جمعرات", "جمعہ", "ہفتہ"][index]),
    title: t("الجدول الأسبوعي", "Weekly schedule", "ہفتہ وار شیڈول"),
    worker: t("العامل", "Worker", "کارکن"),
    part: t("جزء", "Part", "حصہ"),
    planned: t("ساعات مخططة", "Planned hours", "مقررہ گھنٹے"),
    zone: t("الأوقات بتوقيت الرياض", "Riyadh time", "ریاض کا وقت"),
    next: t("اليوم التالي", "next day", "اگلا دن"),
    annual: t("V27 = اليوم 27 من الإجازة السنوية", "V27 = day 27 of annual leave", "V27 = سالانہ چھٹی کا 27 واں دن"),
    empty: t("لا توجد بيانات لهذا المركز خلال الأسبوع", "No records for this center this week", "اس ہفتے اس مرکز کا کوئی ریکارڈ نہیں"),
  };
}

// Keep the dated calendar code, sequence number and the original custom label intact.
export function calendarText(label: string, language?: string, code?: string | null) {
  if (language !== "en" && language !== "ur") return label;
  const { t } = scheduleWords(language);
  const sequence = label.match(/\bV\d+\b/)?.[0];
  const kind = code?.toUpperCase() || "";
  if (["REST","REST_DAY","WEEKLY_REST"].includes(kind) || label === "راحة أسبوعية")
    return t("راحة أسبوعية","Weekly day off","ہفتہ وار چھٹی");
  if (kind === "WORKDAY_OVERRIDE") return t("يوم عمل بدل الراحة","Workday replacing rest","چھٹی کے بدلے کام کا دن");
  if (kind === "ANNUAL_LEAVE" || label.includes("سنوية") || sequence)
    return [t("إجازة سنوية","Annual leave","سالانہ چھٹی"), sequence].filter(Boolean).join(" · ");
  if (kind === "SICK_LEAVE" || label.includes("مرضية")) return t("إجازة مرضية","Sick leave","بیماری کی چھٹی");
  if (kind === "UNPAID_LEAVE" || label.includes("بدون راتب")) return t("إجازة بدون راتب","Unpaid leave","بلا معاوضہ چھٹی");
  if (kind === "EMERGENCY_LEAVE" || label.includes("طارئة")) return t("إجازة طارئة","Emergency leave","ہنگامی چھٹی");
  if (["HOLIDAY","PUBLIC_HOLIDAY"].includes(kind) || label.includes("رسمية")) return t("إجازة رسمية","Public holiday","عام تعطیل");
  return label;
}
