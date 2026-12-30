import type { Language } from "./i18n";

// Presentation only. Keep raw exceptions for workflow decisions and preserve
// unrecognized details instead of replacing them with a generic error.
const messages = new Map<string, [string, string]>([
  ["Database not available", ["Database unavailable.", "ڈیٹا بیس دستیاب نہیں۔"]],
  ["Failed to fetch", ["Could not connect. Check your connection and retry.", "رابطہ نہیں ہو سکا۔ اپنا کنکشن چیک کر کے دوبارہ کوشش کریں۔"]],
  ["أدخل الوقت بصيغة صحيحة", ["Enter a valid time.", "درست وقت درج کریں۔"]],
  ["وقت البداية والنهاية متساويان", ["Start and end times must differ.", "آغاز اور اختتام کے اوقات مختلف ہوں۔"]],
  ["الراحة تكون 0 أو 30 دقيقة ويجب أن تقل عن مدة الفترة", ["Choose a 0 or 30 minute break shorter than the shift.", "وقفہ صفر یا 30 منٹ کا اور شفٹ سے کم ہونا چاہیے۔"]],
  ["يجب أن تنتهي الفترة قبل بداية اليوم التشغيلي التالي عند 04:30", ["End the shift by 04:30, when the next workday starts.", "اگلا کام کا دن 04:30 پر شروع ہوتا ہے۔ شفٹ اس وقت تک ختم کریں۔"]],
  ["اختر أسبوعًا يبدأ يوم الأحد", ["Select a week starting on Sunday.", "اتوار سے شروع ہونے والا ہفتہ منتخب کریں۔"]],
  ["ليس لديك صلاحية استخدام الجدول الأسبوعي", ["You do not have access to the weekly schedule.", "آپ کو ہفتہ وار شیڈول تک رسائی نہیں ہے۔"]],
  ["ليس لديك صلاحية عرض الشفتات", ["You do not have permission to view shifts.", "آپ کو شفٹیں دیکھنے کی اجازت نہیں ہے۔"]],
  ["انتهى يوم العمل. استخدم مسار تصحيح الجدول.", ["The workday has ended. Request a schedule correction.", "کام کا دن ختم ہو گیا۔ شیڈول کی درستگی کی درخواست دیں۔"]],
  ["يوجد طلب تصحيح لهذه الفترة بانتظار القرار.", ["A correction for this shift is pending.", "اس شفٹ کی درستگی کا فیصلہ زیر التوا ہے۔"]],
  ["ليس لديك صلاحية التعديل الجماعي.", ["You do not have permission to bulk edit shifts.", "آپ کو اجتماعی ترمیم کی اجازت نہیں ہے۔"]],
  ["التعديل الجماعي خاص بالفترات الموجودة فقط.", ["Bulk edits apply only to existing shifts.", "صرف موجودہ شفٹوں کو ایک ساتھ تبدیل کیا جا سکتا ہے۔"]],
  ["تغيّر جدول هذا اليوم منذ فتحه. حدّث شفتات وراجع الفترات قبل الحفظ.", ["This day has changed. Refresh Shifts and review the times before saving.", "شیڈول بدل گیا ہے۔ محفوظ کرنے سے پہلے شفٹیں تازہ کریں اور اوقات دیکھیں۔"]],
  ["تغيّرت حالة نشر الأسبوع. حدّث المعاينة.", ["The week’s publication status changed. Refresh the preview.", "ہفتے کی اشاعت کی حالت بدل گئی۔ پیش نظارہ تازہ کریں۔"]],
  ["تغيّرت ساعات البطاقة أو الاستراحة. حدّث المعاينة.", ["The worker’s hours or break changed. Refresh the preview.", "کارڈ کے اوقات یا وقفہ بدل گیا۔ پیش نظارہ تازہ کریں۔"]],
  ["تغيّرت أوقات الفترة. راجع التعديل الجماعي.", ["Shift times changed. Review your bulk edit.", "شفٹ کا وقت بدل گیا۔ اجتماعی ترمیم کا جائزہ لیں۔"]],
  ["تغيّرت الراحة أو الإجازة. حدّث المعاينة قبل الحفظ.", ["Rest or leave changed. Refresh the preview before saving.", "آرام یا رخصت بدل گئی۔ محفوظ کرنے سے پہلے پیش نظارہ تازہ کریں۔"]],
  ["راجع توزيع الفترات المتعددة لهذا العامل قبل الحفظ.", ["Review this worker’s split shifts before saving.", "محفوظ کرنے سے پہلے اس کارکن کی شفٹوں کی تقسیم دیکھیں۔"]],
  ["سُجّلت بصمة لهذه الفترة. استخدم طلب تعديل بعد البصمة.", ["A punch is recorded. Request a post-punch change.", "حاضری درج ہو چکی ہے۔ حاضری کے بعد تبدیلی کی درخواست دیں۔"]],
  ["تعذر التحقق من بصمات الفترة. أعد المحاولة بعد اكتمال القراءة.", ["Punches could not be verified. Retry when loading finishes.", "حاضری کی تصدیق نہیں ہوئی۔ ریکارڈ لوڈ ہونے کے بعد دوبارہ کوشش کریں۔"]],
  ["اختر يوم راحة ويوم عمل لم يبدآ بعد في الأسبوع نفسه.", ["Select an upcoming rest day and workday in the same week.", "اسی ہفتے میں آنے والا ایک آرام کا دن اور ایک کام کا دن منتخب کریں۔"]],
  ["يلزم أن تكون جميع فترات اليوم تحت إشراف واحد وضمن صلاحياتك.", ["All shifts that day must have one supervisor and be within your permissions.", "اس دن کی تمام شفٹیں ایک ہی نگران کے تحت اور آپ کے اختیار میں ہونی چاہئیں۔"]],
  ["اختر المشرف المسؤول عن هذه الفترات", ["Select the supervisor for these shifts.", "ان شفٹوں کے نگران کو منتخب کریں۔"]],
  ["ليس لديك صلاحية التعديل السريع.", ["You cannot use quick edit.", "آپ کو فوری تبدیلی کی اجازت نہیں ہے۔"]],
  ["أحد الأيام خارج الأسبوع المختار", ["A day falls outside the selected week.", "ایک دن منتخب ہفتے سے باہر ہے۔"]],
  ["يوم العامل مكرر في طلب الحفظ", ["The same worker and day appear twice.", "ایک ہی کارکن کا دن دو بار درج ہوا ہے۔"]],
  ["حدّث صفحة الجدول وأعد النسخ لتطبيق ساعات بطاقة العامل.", ["Refresh and copy again to apply the worker’s profile hours.", "کارکن کے مقررہ اوقات لگانے کے لیے شیڈول تازہ کریں اور دوبارہ نقل کریں۔"]],
  ["الحد الأقصى ست فترات للعامل في اليوم", ["A worker can have up to six shifts per day.", "ایک کارکن کی روزانہ زیادہ سے زیادہ چھ شفٹیں ہو سکتی ہیں۔"]],
  ["أحد العمال غير موجود أو غير نشط", ["A worker is missing or inactive.", "ایک کارکن موجود نہیں یا غیر فعال ہے۔"]],
  ["لا يمكن جدولة العامل خلال فترة إيقافه.", ["You cannot schedule an inactive worker.", "غیر فعال مدت میں کارکن کا شیڈول نہیں بنایا جا سکتا۔"]],
  ["المشرف المختار غير متاح", ["The selected supervisor is unavailable.", "منتخب نگران دستیاب نہیں۔"]],
  ["الفترة المحددة لا تتبع المشرف أو لم تعد قابلة للتعديل.", ["This shift belongs to another supervisor or can no longer be edited.", "یہ شفٹ دوسرے نگران کی ہے یا اب قابل ترمیم نہیں۔"]],
  ["تعديل المشرف يخص يومًا مختارًا واحدًا في كل عملية حفظ", ["Supervisors can change one day per save.", "نگران ایک وقت میں ایک دن کی تبدیلی محفوظ کر سکتے ہیں۔"]],
  ["اكتب سبب تعديل مواعيد الدوام أو حذف الفترة", ["Explain why you changed the hours or removed the shift.", "اوقات تبدیل کرنے یا شفٹ ہٹانے کی وجہ درج کریں۔"]],
  ["لا يمكن إضافة دوام في يوم الراحة أو الإجازة. عدّل الراحة أو الإجازة أولًا", ["Change the rest day or leave before adding a shift.", "شفٹ شامل کرنے سے پہلے آرام کا دن یا چھٹی تبدیل کریں۔"]],
  ["تغيّر يوم الراحة منذ النسخ. حدّث الجدول وراجع الفترات.", ["The rest day has changed since copying. Refresh and check the shifts.", "نقل کے بعد آرام کا دن بدل گیا۔ شیڈول تازہ کریں اور شفٹیں دیکھیں۔"]],
  ["هذا الأسبوع مقفل أو مؤرشف ولا يقبل التعديل", ["This week is locked or archived and cannot be edited.", "یہ ہفتہ مقفل یا محفوظ شدہ ہے اور قابل ترمیم نہیں۔"]],
  ["لم يعد الأسبوع مسودة قابلة للتعديل. حدّث شفتات.", ["This draft is no longer editable. Refresh Shifts.", "مسودہ اب قابل ترمیم نہیں۔ شفٹیں تازہ کریں۔"]],
  ["وقت البداية مستخدم لفترة أخرى، راجع الفترات.", ["Another shift starts at this time. Check the shifts.", "اس وقت ایک اور شفٹ شروع ہوتی ہے۔ شفٹیں چیک کریں۔"]],
  ["إرسال واتساب التجريبي غير جاهز أو المستلم غير متاح", ["WhatsApp testing is not ready or the recipient is unavailable.", "واٹس ایپ ٹیسٹ تیار نہیں یا وصول کنندہ دستیاب نہیں۔"]],
  ["تعذر إرسال رسالة التجربة", ["Could not send the test message.", "آزمائشی پیغام نہیں بھیجا جا سکا۔"]],
  ["تعذر إنشاء صورة الجدول", ["Could not create the schedule image.", "شیڈول کی تصویر نہیں بن سکی۔"]],
  ["تعذر حفظ الصورة", ["Could not save the image.", "تصویر محفوظ نہیں ہو سکی۔"]],
  ["تفاصيل أحد العمال أطول من الصورة المتاحة؛ استخدم تصدير PDF", ["A worker’s details do not fit the image. Export a PDF instead.", "کارکن کی تفصیلات تصویر میں نہیں سما رہیں۔ PDF برآمد کریں۔"]],
  ["لا توجد فترة بإشرافك في هذا المركز واليوم", ["You have no shifts at this center on this day.", "اس دن اس مرکز میں آپ کی کوئی شفٹ نہیں۔"]],
  ["الجدول مقفل أو خارج فترة تعديل المشرف", ["The schedule is locked or outside your editing window.", "شیڈول مقفل ہے یا تبدیلی کا وقت ختم ہو چکا ہے۔"]],
  ["تغيّر الإغلاق. حدّث الجدول قبل الحفظ.", ["The closing time changed. Refresh before saving.", "بندش کا وقت بدل گیا۔ محفوظ کرنے سے پہلے شیڈول تازہ کریں۔"]],
  ["يشمل الإغلاق فترات مشرف آخر. يلزم تفويض المركز أو الشؤون الإدارية.", ["Closure affects another supervisor’s shifts. Center or HR authorization is required.", "بندش دوسرے نگران کی شفٹوں پر اثر انداز ہوگی۔ مرکز یا انتظامیہ کی اجازت درکار ہے۔"]],
  ["تغيرت الفترات. راجع العدد مجددًا.", ["Shifts changed. Check the count again.", "شفٹیں بدل گئیں۔ تعداد دوبارہ چیک کریں۔"]],
  ["لا توجد فترة تتأثر بهذا الوقت", ["This time does not affect any shifts.", "اس وقت سے کوئی شفٹ متاثر نہیں ہوتی۔"]],
  ["اكتب سبب القرار في 3 أحرف على الأقل", ["Enter a reason of at least 3 characters.", "وجہ کم از کم 3 حروف میں لکھیں۔"]],
  ["السبب طويل جدًا؛ الحد الأقصى 2000 حرف", ["Use up to 2,000 characters for the reason.", "وجہ زیادہ سے زیادہ 2000 حروف میں لکھیں۔"]],
  ["تغيرت البصمة أو الخطة؛ راجع تسوية الإضافي قبل اعتمادها", ["Punches or shifts changed. Review overtime before approval.", "حاضری یا شیڈول بدل گیا۔ منظوری سے پہلے اضافی وقت چیک کریں۔"]],
  ["تسوية الإضافي الفعلي تتطلب جدولًا معتمدًا", ["Actual overtime requires an approved schedule.", "اصل اضافی وقت کے لیے منظور شدہ شیڈول درکار ہے۔"]],
  ["تجاوزت الدقائق رصيد الأسبوع أو حضور الفترة. حدّث التسوية.", ["Minutes exceed weekly balance or attendance. Refresh the settlement.", "منٹ ہفتہ وار بیلنس یا حاضری سے زیادہ ہیں۔ حساب تازہ کریں۔"]],
  ["سجل الحضور غير موجود", ["Attendance record not found.", "حاضری کا ریکارڈ نہیں ملا۔"]],
  ["سجل الحضور لا يخص العامل المحدد", ["The attendance record belongs to a different worker.", "حاضری کا ریکارڈ دوسرے کارکن کا ہے۔"]],
  ["تعذر قراءة برنامج البصمة. أعد المحاولة لاحقًا.", ["Could not read punches. Try again later.", "حاضری کا ریکارڈ نہیں مل سکا۔ بعد میں دوبارہ کوشش کریں۔"]],
]);

export function supervisorMessage(raw: string, language: Language): string {
  if (language === "ar") return raw;
  const message = raw.trim();
  const known = messages.get(message);
  if (known) return known[language === "en" ? 0 : 1];
  const overlap = /^تداخل فترات العامل يوم (\d{4}-\d{2}-\d{2})، بما فيها فترات المشرفين الآخرين$/.exec(message);
  if (overlap) return language === "en"
    ? `Shifts overlap on ${overlap[1]}. Check other supervisors’ shifts too.`
    : `${overlap[1]} کو شفٹیں متصادم ہیں۔ دوسرے نگرانوں کی شفٹیں بھی دیکھیں۔`;
  const rest = /^يوم (\d{4}-\d{2}-\d{2}) راحة أسبوعية. أكّد العمل في يوم الراحة قبل الحفظ\.$/.exec(message);
  if (rest) return language === "en"
    ? `${rest[1]} is a weekly rest day. Confirm rest-day work before saving.`
    : `${rest[1]} آرام کا دن ہے۔ محفوظ کرنے سے پہلے اس دن کام کی تصدیق کریں۔`;
  const suffix = ". تغيير بداية الفترة أو إلغاؤها يتطلب اعتماد الشؤون الإدارية مع توضيح السبب.";
  if (message.endsWith(suffix)) {
    const reason = message.slice(0, -suffix.length);
    const en = language === "en";
    const detail = reason === "سُجّلت بصمة حضور لهذه الفترة"
      ? en ? "A check-in is recorded." : "آمد درج ہو چکی ہے۔"
      : reason === "انتهى يوم العمل"
        ? en ? "The workday has ended." : "کام کا دن ختم ہو چکا ہے۔"
        : reason === "تعذر التأكد من بصمة الحضور. أعد المحاولة بعد اكتمال قراءة البصمات"
          ? en ? "Check-in could not be verified. Retry after punches load." : "آمد کی تصدیق نہیں ہوئی۔ ریکارڈ لوڈ ہونے کے بعد دوبارہ کوشش کریں۔"
          : reason;
    return detail + (en ? " Changing the start or cancelling the shift requires a reason and HR approval." : " شفٹ کا آغاز بدلنے یا اسے منسوخ کرنے کے لیے وجہ اور انتظامیہ کی منظوری درکار ہے۔");
  }
  return raw;
}
