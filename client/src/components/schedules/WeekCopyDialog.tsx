import { useState } from "react";
import { CalendarDays, Copy } from "lucide-react";
import { addCalendarDays } from "@shared/weekly-schedule";
import { Button } from "@/components/ui/button";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { shiftDateLabel, shiftText } from "@/features/shifts/shifts-format";
import type { Language } from "@/lib/i18n";
import type { WeekCopyMode } from "./copy-week";

type Props = {
  language: Language;
  sourceWeek: string;
  targetWeek: string;
  onCancel: () => void;
  onCopy: (mode: WeekCopyMode) => void;
};

export function WeekCopyDialog({ language, sourceWeek, targetWeek, onCancel, onCopy }: Props) {
  const [mode, setMode] = useState<WeekCopyMode>("card");
  const t = (ar: string, en: string, ur: string) => shiftText(language, ar, en, ur);
  const date = (day: string) => shiftDateLabel(day, language, { year: "numeric", month: "long" });
  const range = (start: string) => {
    const from = date(start), to = date(addCalendarDays(start, 6));
    return t(`من ${from} إلى ${to}`, `From ${from} to ${to}`, `${from} سے ${to} تک`);
  };
  const source = range(sourceWeek);
  const choices: { value: WeekCopyMode; label: string; description: string }[] = [
    {
      value: "as-is",
      label: t("نسخ كما هو", "Copy as is", "جوں کا توں نقل کریں"),
      description: t(
        "نسخ أوقات الدوام والفترات كما هي، بما فيها الزيادة والنقصان.",
        "Keep all shift times, including any extra or reduced hours.",
        "اضافی یا کم گھنٹوں سمیت تمام شفٹوں کے اوقات برقرار رکھیں۔",
      ),
    },
    {
      value: "card",
      label: t("نسخ حسب بطاقة العامل", "Use worker card hours", "ملازم کے کارڈ کے مطابق نقل کریں"),
      description: t(
        "الاحتفاظ بأوقات بداية الدوام وضبط مدة العمل حسب الساعات الرسمية لكل عامل.",
        "Keep start times and adjust the last shift to match each worker’s daily hours.",
        "شروع کے اوقات برقرار رکھیں اور آخری شفٹ کو ہر ملازم کے روزانہ کے مقررہ گھنٹوں کے مطابق کریں۔",
      ),
    },
  ];

  return (
    <Dialog open onOpenChange={open => { if (!open) onCancel(); }}>
      <DialogContent dir={language === "en" ? "ltr" : "rtl"}
        showCloseButton={false} className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader className="text-start sm:text-start">
          <DialogTitle>{t("كيف تريد نسخ الجدول؟", "How do you want to copy the schedule?", "شیڈول کیسے نقل کرنا چاہتے ہیں؟")}</DialogTitle>
          <DialogDescription>
            {t("الأسبوع المستهدف", "Target week", "نیا ہفتہ")} · {range(targetWeek)}
          </DialogDescription>
        </DialogHeader>
        <fieldset className="grid gap-3">
          <legend className="sr-only">{t("طريقة النسخ", "Copy method", "نقل کا طریقہ")}</legend>
          {choices.map(choice => (
            <label key={choice.value} className={`flex cursor-pointer items-start gap-3 rounded-xl border p-4 text-start focus-within:ring-2 focus-within:ring-ring ${mode === choice.value ? "border-primary bg-primary/5" : "hover:bg-muted/50"}`}>
              <input type="radio" name="week-copy-mode" className="mt-1 size-4 shrink-0 accent-primary"
                value={choice.value} checked={mode === choice.value} onChange={() => setMode(choice.value)} />
              <span className="grid gap-1">
                <strong className="text-sm">{choice.label}</strong>
                <span className="text-sm leading-relaxed">{choice.description}</span>
                <span className="mt-1 flex items-center gap-2 text-xs text-muted-foreground">
                  <CalendarDays aria-hidden="true" className="size-4 shrink-0" />
                  {source}
                </span>
              </span>
            </label>
          ))}
        </fieldset>
        <DialogFooter>
          <Button variant="outline" onClick={onCancel}>{t("إلغاء", "Cancel", "منسوخ کریں")}</Button>
          <Button onClick={() => onCopy(mode)}>
            <Copy aria-hidden="true" className="size-4" />
            {t("نسخ الجدول", "Copy schedule", "شیڈول نقل کریں")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
