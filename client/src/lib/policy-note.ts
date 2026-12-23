import type { Language } from "./i18n";

// Keys match the original notes stored in existing reviews and audit events.
const notes = new Map<string, [string, string]>([
  [
    "بصمتا الاستراحة ناقصتان؛ اعتُمدت المدة النظامية وتحتاجان تحققًا إداريًا.",
    [
      "Both break punches are missing. The standard break duration was applied pending HR review.",
      "وقفے کی دونوں انٹریاں غائب ہیں۔ انتظامیہ کے جائزے تک مقررہ دورانیہ شمار کیا گیا ہے۔",
    ],
  ],
  [
    "بصمة استراحة واحدة ناقصة؛ قُدرت المدة مع حفظ الأصل للمراجعة.",
    [
      "One break punch is missing. The duration was estimated and the original record kept for review.",
      "وقفے کی ایک انٹری غائب ہے۔ دورانیے کا تخمینہ لگایا گیا اور اصل ریکارڈ جائزے کے لیے محفوظ ہے۔",
    ],
  ],
  [
    "بصمتا خروج للاستراحة متتاليتان؛ فُسّرت الثانية عودة.",
    [
      "Two consecutive break starts were recorded. The second was treated as a return.",
      "وقفے پر جانے کی دو مسلسل انٹریاں ہیں۔ دوسری کو واپسی سمجھا گیا ہے۔",
    ],
  ],
  [
    "بصمتا عودة من الاستراحة متتاليتان؛ فُسّرت الأولى خروجًا.",
    [
      "Two consecutive break returns were recorded. The first was treated as the start of the break.",
      "وقفے سے واپسی کی دو مسلسل انٹریاں ہیں۔ پہلی کو وقفے کا آغاز سمجھا گیا ہے۔",
    ],
  ],
  [
    "فترة الاستراحة خارج نطاق الحضور وتحتاج تحققًا إداريًا.",
    [
      "The break falls outside recorded attendance hours and needs HR review.",
      "وقفہ درج شدہ حاضری کے اوقات سے باہر ہے۔ انتظامیہ کی جانچ ضروری ہے۔",
    ],
  ],
  [
    "أوقات الاستراحة متعارضة وتحتاج مراجعة.",
    [
      "Break times conflict and need review.",
      "وقفے کے اوقات میں تضاد ہے۔ جائزہ درکار ہے۔",
    ],
  ],
  [
    "وصل معرف بصمة واحد بقيم متعارضة؛ يتوقف حساب الحالة للمراجعة.",
    [
      "The same punch ID has conflicting records. Calculation is on hold pending review.",
      "ایک ہی پنچ نمبر کے ریکارڈ میں تضاد ہے۔ جائزے تک حساب روک دیا گیا ہے۔",
    ],
  ],
  [
    "توجد ورديات متداخلة؛ يلزم تصحيح الجدول قبل حسم الحساب.",
    [
      "Shifts overlap. Correct the schedule before finalizing the calculation.",
      "شفٹوں کے اوقات آپس میں ٹکرا رہے ہیں۔ حتمی حساب سے پہلے شیڈول درست کریں۔",
    ],
  ],
  [
    "تعارض إسناد البصمات بين الورديات أو الأيام؛ يلزم التحقق قبل حسم الحضور.",
    [
      "A punch could belong to different shifts or days. Verify it before finalizing attendance.",
      "پنچ کی شفٹ یا دن واضح نہیں ہے۔ حاضری حتمی کرنے سے پہلے تصدیق کریں۔",
    ],
  ],
  [
    "تحتاج بصمات الاستراحة مراجعة إدارية.",
    [
      "Break punches need HR review.",
      "وقفے کی انٹریوں کا انتظامیہ کو جائزہ لینا ہے۔",
    ],
  ],
  [
    "أدلة حضور الوردية ناقصة أو متعارضة وتحتاج معالجة إدارية.",
    [
      "Shift attendance records are incomplete or conflicting and need HR review.",
      "شفٹ کی حاضری کا ریکارڈ نامکمل یا متضاد ہے۔ انتظامیہ کا جائزہ درکار ہے۔",
    ],
  ],
  [
    "بصمة الدخول أو الخروج ناقصة؛ يبقى حساب ساعات الحالة معلقًا حتى تصحيح الشؤون الإدارية.",
    [
      "A check-in or check-out is missing. Hours remain pending until HR corrects the record.",
      "آمد یا روانگی کی انٹری غائب ہے۔ انتظامیہ کی تصحیح تک گھنٹوں کا حساب زیر التوا ہے۔",
    ],
  ],
  [
    "مصدر الحضور غير مكتمل أو غير متاح؛ لا يُستنتج الغياب من تعذر المصدر.",
    [
      "Attendance data is incomplete or unavailable. This alone does not establish absence.",
      "حاضری کا ریکارڈ نامکمل یا دستیاب نہیں ہے۔ صرف اس بنیاد پر غیر حاضری درج نہیں ہوگی۔",
    ],
  ],
  [
    "استراحة في فترة لم يعتمد مشرفها استراحة. يلزم التفسير قبل التسوية.",
    [
      "The supervisor did not approve a break for this shift. An explanation is required before settlement.",
      "نگران نے اس شفٹ میں وقفہ منظور نہیں کیا تھا۔ تصفیے سے پہلے وضاحت درکار ہے۔",
    ],
  ],
  [
    "لا تحسم حصة المساء قبل ثبوت خروج الصباح؛ يلزم التحقق من البصمات.",
    [
      "Verify the morning check-out before finalizing the evening hours.",
      "شام کے گھنٹے حتمی کرنے سے پہلے صبح کی شفٹ سے روانگی کی تصدیق کریں۔",
    ],
  ],
  [
    "تأخير عن البداية المجدولة؛ تجاوز مجموع اليوم السماح، فتسجل المدة كاملة.",
    [
      "The worker arrived after the scheduled start. The full delay was recorded because the daily grace period was exceeded.",
      "کارکن مقررہ وقت کے بعد پہنچا۔ دن بھر کی تاخیر رعایتی وقت سے بڑھ گئی، اس لیے پوری تاخیر درج کی گئی۔",
    ],
  ],
  [
    "خروج قبل نهاية الدوام؛ يسجل مستقلًا عن زيادة الاستراحة.",
    [
      "The worker left before the shift ended. Early departure is recorded separately from excess break time.",
      "کارکن شفٹ ختم ہونے سے پہلے چلا گیا۔ جلد روانگی کا وقت اضافی وقفے سے الگ درج ہوتا ہے۔",
    ],
  ],
  [
    "زيادة عن الاستراحة المسموحة؛ تجاوز مجموع اليوم السماح، فتسجل الزيادة كاملة دون تمديد نهاية الدوام.",
    [
      "The break exceeded the allowance. The full excess was recorded because the daily grace period was exceeded. The shift end time is unchanged.",
      "وقفہ مقررہ مدت سے زیادہ تھا۔ روزانہ کی رعایت سے تجاوز پر پورا اضافی وقت درج کیا گیا۔ شفٹ ختم ہونے کا وقت نہیں بدلا۔",
    ],
  ],
  [
    "توجد بصمات غير منسوبة إلى وردية واحدة بصورة مؤكدة؛ تحتاج مراجعة دون إعادة استخدام البصمة.",
    [
      "Some punches could not be matched to a single shift. Review them without counting any punch twice.",
      "کچھ انٹریوں کی شفٹ واضح نہیں ہے۔ جائزہ لیتے وقت ایک ہی انٹری دو بار شمار نہ کریں۔",
    ],
  ],
  [
    "وصل دليل حضور يتعارض مع قرار غياب إداري سابق؛ يلزم تصحيح الشؤون الإدارية مع حفظ القرار والبصمات.",
    [
      "Attendance records conflict with an earlier HR absence decision. HR must correct the case while retaining the decision and punches.",
      "حاضری کا ریکارڈ انتظامیہ کے سابقہ غیر حاضری کے فیصلے سے متصادم ہے۔ اصل فیصلہ اور انٹریاں محفوظ رکھتے ہوئے انتظامیہ تصحیح کرے۔",
    ],
  ],
  [
    "لا توجد بصمتا دخول وخروج بعد انتهاء اليوم؛ يحتاج المشرف لتفسير الحضور أو الغياب ثم تراجع الشؤون الإدارية.",
    [
      "No check-in or check-out was recorded by the end of the workday. The supervisor must explain attendance or absence for HR review.",
      "کام کا دن ختم ہونے تک آمد یا روانگی درج نہیں ہوئی۔ نگران انتظامیہ کے جائزے کے لیے حاضری یا غیر حاضری کی وضاحت کرے۔",
    ],
  ],
  [
    "خروج إضافي للاستراحة داخل الفترة نفسها. يحتاج توضيح المشرف وقرار الشؤون الإدارية.",
    [
      "An extra break was recorded during this shift. A supervisor explanation and an HR decision are required.",
      "اس شفٹ میں ایک اضافی وقفہ درج ہوا۔ نگران کی وضاحت اور انتظامیہ کا فیصلہ درکار ہے۔",
    ],
  ],
  [
    "استراحة ثانية مجدولة في اليوم نفسه. تحتاج اعتماد الشؤون الإدارية قبل احتسابها مدفوعة.",
    [
      "A second break was scheduled on the same day. HR approval is required for it to count as paid time.",
      "اسی دن دوسرا وقفہ مقرر کیا گیا ہے۔ اسے بااجرت شمار کرنے کے لیے انتظامیہ کی منظوری ضروری ہے۔",
    ],
  ],
]);

export function policyNote(raw: string | null | undefined, language: Language): string {
  if (!raw || language === "ar") return raw ?? "";
  // policy-storage joins complete notes with "؛ ". Individual notes also use
  // this punctuation inside sentences, so only split after the final period.
  return raw.trim().split(/(?<=\.)؛ /).map((note) =>
    notes.get(note)?.[language === "en" ? 0 : 1] ?? note,
  ).join(" ");
}
