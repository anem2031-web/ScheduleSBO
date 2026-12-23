import { useState } from "react";
import { Coffee } from "lucide-react";
import { toast } from "sonner";
import { Link } from "wouter";
import { operationalDate } from "@shared/operational-day";
import { addCalendarDays } from "@shared/weekly-schedule";
import type { BreakRule } from "@shared/paid-breaks";
import { trpc } from "@/lib/trpc";
import { localizedWorkerName } from "@/lib/localized-data";
import { useLanguage } from "@/lib/i18n";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { pickCopy } from "./policy-ui";

export function BreakPolicySettings() {
  const { language } = useLanguage();
  const t = (ar: string, en: string, ur: string) =>
    pickCopy(language, [ar, en, ur]);
  const [open, setOpen] = useState(() => window.location.hash === "#breaks");
  const [scope, setScope] = useState<BreakRule["scope"]>("organization");
  const [target, setTarget] = useState(0);
  const tomorrow = addCalendarDays(operationalDate(), 1);
  const [date, setDate] = useState(tomorrow);
  const [reason, setReason] = useState("");
  const [slots, setSlots] = useState<number[]>([30]);
  const [inherit, setInherit] = useState(false);
  const [grace, setGrace] = useState(5);
  const config = trpc.policies.breakConfiguration.useQuery(undefined, {
    enabled: open,
    staleTime: 60_000,
    retry: false,
  });
  const utils = trpc.useUtils();
  const save = trpc.policies.saveBreakPolicy.useMutation({
    onSuccess: () => {
      setReason("");
      toast.success(
        t(
          "حُفظ إصدار السياسة",
          "Break policy saved",
          "وقفے کی پالیسی محفوظ ہو گئی",
        ),
      );
      void utils.policies.breakConfiguration.invalidate();
      void utils.schedules.getWeeklyBoardPage.invalidate();
      void utils.shifts.board.invalidate();
      void utils.policies.breakReport.invalidate();
    },
    onError: (e) => toast.error(e.message),
  });
  const names = {
    organization: t("المؤسسة", "Organization", "ادارہ"),
    center: t("مركز التكلفة", "Cost center", "لاگت کا مرکز"),
    department: t("القسم", "Department", "شعبہ"),
    worker: t("العامل", "Worker", "کارکن"),
  };
  const targets =
    scope === "worker"
      ? config.data?.workers.map((w) => ({
          id: w.id,
          name: w.employeeId + " · " + localizedWorkerName(w, language),
        }))
      : scope === "center"
        ? config.data?.centers
        : config.data?.departments;
  const history =
    config.data?.rules.filter(
      (r) => r.scope === scope && r.targetId === target,
    ) ?? [];
  const select = "block mt-1 w-full rounded-xl border bg-background px-3 h-10";
  const label = "block text-sm space-y-1";
  const reset = () => {
    setSlots([30]);
    setGrace(5);
    setReason("");
    setInherit(false);
  };
  const inherited = t("توريث السياسة", "Use inherited policy", "موروثی پالیسی");
  const disabled = t("بدون استراحة", "No break", "بغیر وقفے");
  return (
    <details
      id="breaks"
      open={open}
      onToggle={(e) => setOpen(e.currentTarget.open)}
      className="rounded-2xl border bg-card p-4"
    >
      <summary className="cursor-pointer font-semibold">
        <Coffee className="inline size-5 mx-2" />
        {t(
          "تهيئة الاستراحات المدفوعة",
          "Paid break settings",
          "بااجرت وقفے کی ترتیب",
        )}
      </summary>
      {open && (
        <div className="mt-4 space-y-4">
          <p className="text-sm leading-6 text-muted-foreground">
            {t(
              "الافتراضي استراحة واحدة 30 دقيقة لكل عامل في اليوم الوظيفي. الأولوية للعامل ثم قسمه ثم مركزه الأساسي ثم المؤسسة. كل استراحة تخص فترة واحدة، ويثبت الاستحقاق عند أول اعتماد لليوم. تبقى مدة بطاقة العامل مخصصة للاستراحة الأولى ما لم تُحدد له سياسة فردية.",
              "Default is one 30-minute break per workday. Priority runs from worker to department, home center and organization. Each break belongs to one shift. First approval locks the day. A worker card duration overrides the first allowance unless an individual policy applies.",
              "روزانہ ایک 30 منٹ کا وقفہ ہے۔ ترتیب کارکن، شعبہ، بنیادی مرکز اور ادارہ ہے۔ ہر وقفہ ایک شفٹ کے لیے ہے۔ پہلی منظوری پر دن کی پالیسی محفوظ ہوتی ہے۔ انفرادی پالیسی کے بغیر پہلے وقفے کی مدت کارکن کے کارڈ کے مطابق ہے۔",
            )}
          </p>
          <Link href="/breaks" className="text-sm underline">
            {t("متابعة الاستراحات", "Break report", "وقفوں کی رپورٹ")}
          </Link>
          {config.isLoading ? (
            <p role="status">…</p>
          ) : config.error ? (
            <p role="alert">{config.error.message}</p>
          ) : (
            config.data && (
              <>
                <form
                  className="space-y-4"
                  onSubmit={(e) => {
                    e.preventDefault();
                    save.mutate({
                      scope,
                      targetId: target,
                      effectiveFrom: date,
                      slots: inherit ? null : slots,
                      graceMinutes: grace,
                      reason,
                    });
                  }}
                >
                  <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                    <label className={label}>
                      {t("نطاق التطبيق", "Scope", "دائرہ")}
                      <select
                        className={select}
                        value={scope}
                        onChange={(e) => {
                          setScope(e.target.value as BreakRule["scope"]);
                          setTarget(0);
                          reset();
                        }}
                      >
                        {Object.entries(names).map(([k, v]) => (
                          <option key={k} value={k}>
                            {v}
                          </option>
                        ))}
                      </select>
                    </label>
                    {scope !== "organization" && (
                      <label className={label}>
                        {names[scope]}
                        <select
                          className={select}
                          required
                          value={target || ""}
                          onChange={(e) => {
                            setTarget(Number(e.target.value));
                            reset();
                          }}
                        >
                          <option value="">—</option>
                          {targets?.map((r) => (
                            <option key={r.id} value={r.id}>
                              {r.name}
                            </option>
                          ))}
                        </select>
                      </label>
                    )}
                    <label className={label}>
                      {t("السريان من", "Effective from", "نفاذ کی تاریخ")}
                      <Input
                        type="date"
                        min={tomorrow}
                        required
                        value={date}
                        onChange={(e) => setDate(e.target.value)}
                      />
                    </label>
                    <label className={label}>
                      {t(
                        "عدد الاستراحات اليومية",
                        "Breaks per day",
                        "روزانہ وقفوں کی تعداد",
                      )}
                      <select
                        className={select}
                        value={inherit ? -1 : slots.length}
                        onChange={(e) => {
                          const n = Number(e.target.value);
                          setInherit(n === -1);
                          if (n >= 0)
                            setSlots(
                              Array.from(
                                { length: n },
                                (_, i) => slots[i] ?? 30,
                              ),
                            );
                        }}
                      >
                        <option value={-1}>{inherited}</option>
                        <option value={0}>{disabled}</option>
                        {[1, 2, 3, 4, 5, 6].map((n) => (
                          <option key={n} value={n}>
                            {n}
                          </option>
                        ))}
                      </select>
                    </label>
                    {!inherit &&
                      slots.map((v, i) => (
                        <label className={label} key={i}>
                          {t(
                            "مدة الاستراحة بالدقائق",
                            "Break minutes",
                            "وقفے کے منٹ",
                          )}{" "}
                          {i + 1}
                          <Input
                            type="number"
                            min={1}
                            max={120}
                            required
                            value={v || ""}
                            onChange={(e) =>
                              setSlots(
                                slots.map((x, j) =>
                                  i === j ? Number(e.target.value) : x,
                                ),
                              )
                            }
                          />
                        </label>
                      ))}
                    {!inherit && !!slots.length && (
                      <label className={label}>
                        {t(
                          "سماح التجاوز بالدقائق",
                          "Grace in minutes",
                          "رعایت کے منٹ",
                        )}
                        <Input
                          type="number"
                          min={0}
                          max={60}
                          required
                          value={grace}
                          onChange={(e) => setGrace(Number(e.target.value))}
                        />
                      </label>
                    )}
                  </div>
                  <label className={label}>
                    {t("سبب التغيير", "Reason for change", "تبدیلی کی وجہ")}
                    <Input
                      required
                      minLength={3}
                      maxLength={1000}
                      value={reason}
                      onChange={(e) => setReason(e.target.value)}
                    />
                  </label>
                  <Button
                    type="submit"
                    disabled={
                      save.isPending ||
                      reason.trim().length < 3 ||
                      (scope !== "organization" && !target)
                    }
                  >
                    {t(
                      "حفظ إصدار جديد",
                      "Save new version",
                      "نیا ورژن محفوظ کریں",
                    )}
                  </Button>
                </form>
                <h3 className="font-semibold">
                  {t(
                    "سجل النطاق المحدد",
                    "Versions for this scope",
                    "منتخب پالیسی کے ورژن",
                  )}
                </h3>
                {!history.length && (
                  <p className="text-sm">
                    {t(
                      "لا توجد إصدارات مخصصة لهذا النطاق.",
                      "No custom versions for this scope.",
                      "کوئی مخصوص ورژن نہیں۔",
                    )}
                  </p>
                )}
                {history.map((r) => (
                  <div
                    key={r.id}
                    className="flex flex-wrap gap-3 text-sm border-t pt-2"
                  >
                    <strong>{r.effectiveFrom}</strong>
                    <span>
                      {r.slots === null
                        ? inherited
                        : r.slots.length
                          ? r.slots.join(" + ") + " " + t("دقيقة", "min", "منٹ")
                          : disabled}
                    </span>
                    {!!r.slots?.length && (
                      <span>
                        {t("سماح", "Grace", "رعایت")} {r.graceMinutes}
                      </span>
                    )}
                    <span>{r.reason}</span>
                    <span className="text-muted-foreground">
                      {t("بواسطة", "By", "بذریعہ")} #{r.createdBy}
                    </span>
                  </div>
                ))}
              </>
            )
          )}
        </div>
      )}
    </details>
  );
}
