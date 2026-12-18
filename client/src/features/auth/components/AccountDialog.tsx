import { useId, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { MIN_PASSWORD_LENGTH, normalizeUsername, USERNAME_PATTERN } from "@shared/access-control";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useLanguage } from "@/lib/i18n";
import { returnToLogin } from "@/lib/session";
import { trpc } from "@/lib/trpc";

export type AccountProfile = {
  id: number;
  name: string | null;
  email: string | null;
  username: string | null;
};

type Props = {
  account?: AccountProfile;
  isSelf?: boolean;
  onClose: () => void;
};

export function AccountDialog({ account, isSelf, onClose }: Props) {
  const { language } = useLanguage();
  const t = (ar: string, en: string, ur: string) => ({ ar, en, ur })[language];
  const id = useId();
  const utils = trpc.useUtils();
  const [error, setError] = useState("");
  const [reset, setReset] = useState(false);
  const edit = trpc.auth.editAccount.useMutation({
    gcTime: 0,
    onError: err => setError(err.message),
    onSuccess: () => {
      void utils.users.invalidate();
      void utils.schedules.getWeeklyBoard.invalidate();
      void utils.shifts.invalidate();
      if (isSelf) void utils.auth.me.invalidate();
      toast.success(t("تم تحديث الحساب", "Account updated", "اکاؤنٹ اپ ڈیٹ ہو گیا"));
      onClose();
    },
  });
  const change = trpc.auth.changePassword.useMutation({
    gcTime: 0,
    onError: err => setError(err.message),
    onSuccess: returnToLogin,
  });
  const pending = edit.isPending || change.isPending;
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending) return;
    setError("");
    const values = new FormData(event.currentTarget);
    const read = (field: string) => String(values.get(field) ?? "");
    const newPassword = read("newPassword");
    const confirmPassword = read("confirmPassword");
    if (newPassword !== confirmPassword) {
      return setError(t("كلمتا المرور غير متطابقتين", "Passwords do not match", "پاس ورڈ مختلف ہیں"));
    }
    if ((!account || newPassword) && (!newPassword.trim() || newPassword.length < MIN_PASSWORD_LENGTH ||
        new TextEncoder().encode(newPassword).length > 72)) {
      return setError(t("استخدم 7 خانات على الأقل وبحد أقصى 72 بايت", "Use at least 7 characters and at most 72 bytes", "کم از کم 7 حروف اور زیادہ سے زیادہ 72 بائٹس استعمال کریں"));
    }
    if (!account) {
      change.mutate({ currentPassword: read("currentPassword"), newPassword, confirmPassword });
      return;
    }
    const username = normalizeUsername(read("username"));
    const email = read("email").trim();
    if ((username || account.username || !email) && !USERNAME_PATTERN.test(username)) {
      return setError(t("أدخل اسم دخول صالحًا من 2 إلى 64 خانة", "Enter a valid username of 2 to 64 characters", "2 سے 64 حروف کا درست صارف نام درج کریں"));
    }
    edit.mutate({
      userId: account.id, name: read("name").trim(), username, email,
      ...(newPassword && { newPassword, confirmPassword }),
    });
  };
  const passwordField = (field: string, label: string) => (
    <div className="space-y-1.5">
      <Label htmlFor={id + field}>{label}</Label>
      <Input id={id + field} name={field} dir="ltr" type="password" required={!account}
        autoComplete={field === "currentPassword" ? "current-password" : "new-password"}
        minLength={MIN_PASSWORD_LENGTH} />
    </div>
  );
  return (
    <Dialog open onOpenChange={open => { if (!open && !pending) onClose(); }}>
      <DialogContent dir={language === "en" ? "ltr" : "rtl"} showCloseButton={!pending}
        className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader className="text-start sm:text-start">
          <DialogTitle>{account ? t("تعديل الحساب", "Edit account", "اکاؤنٹ میں تبدیلی") :
            t("تغيير كلمة المرور", "Change password", "پاس ورڈ تبدیل کریں")}</DialogTitle>
          <DialogDescription>{account ? <bdi>{account.name || account.username || account.email}</bdi> :
            t("بعد الحفظ ستُسجّل خروجك من جميع الأجهزة.", "Saving signs you out on all devices.", "محفوظ کرنے پر آپ تمام آلات سے سائن آؤٹ ہو جائیں گے۔")}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-4">
          {account ? <>
            <div className="space-y-1.5">
              <Label htmlFor={id + "name"}>{t("الاسم", "Name", "نام")}</Label>
              <Input id={id + "name"} name="name" defaultValue={account.name ?? ""} required minLength={2} maxLength={255} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={id + "username"}>{t("اسم الدخول", "Username", "صارف نام")}</Label>
              <Input id={id + "username"} name="username" dir="auto" defaultValue={account.username ?? ""}
                autoComplete="off" autoCapitalize="none" spellCheck={false} required={!!account.username} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={id + "email"}>{t("البريد الإلكتروني (اختياري)", "Email (optional)", "ای میل (اختیاری)")}</Label>
              <Input id={id + "email"} name="email" dir="ltr" type="email" defaultValue={account.email ?? ""} maxLength={320} />
            </div>
            {isSelf ? <p className="text-xs text-muted-foreground">
              {t("لتغيير كلمة مرورك افتح «حسابي».", "Change your password from My account.", "پاس ورڈ تبدیل کرنے کے لیے میرا اکاؤنٹ کھولیں۔")}
            </p> : <Button type="button" variant="outline" aria-expanded={reset}
              onClick={() => { setReset(!reset); setError(""); }}>
              {reset ? t("إلغاء تغيير كلمة المرور", "Cancel password reset", "پاس ورڈ کی تبدیلی منسوخ کریں") :
                t("إعادة تعيين كلمة المرور", "Reset password", "پاس ورڈ دوبارہ مقرر کریں")}
            </Button>}
          </> : passwordField("currentPassword", t("كلمة المرور الحالية", "Current password", "موجودہ پاس ورڈ"))}
          {(reset || !account) && <>
            {reset && <p className="text-sm text-muted-foreground">
              {t("اترك الحقلين فارغين للإبقاء على كلمة المرور. تغييرها يسجّل خروج المستخدم من جميع الأجهزة.",
                "Leave both fields blank to keep the password. Changing it signs the user out on all devices.",
                "پاس ورڈ برقرار رکھنے کے لیے دونوں خانے خالی چھوڑیں۔ تبدیلی پر صارف تمام آلات سے سائن آؤٹ ہو جائے گا۔")}
            </p>}
            {passwordField("newPassword", t("كلمة المرور الجديدة (7 خانات على الأقل)", "New password (at least 7 characters)", "نیا پاس ورڈ (کم از کم 7 حروف)"))}
            {passwordField("confirmPassword", t("تأكيد كلمة المرور الجديدة", "Confirm new password", "نئے پاس ورڈ کی تصدیق"))}
          </>}
          {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={pending} onClick={onClose}>{t("إلغاء", "Cancel", "منسوخ")}</Button>
            <Button type="submit" disabled={pending}>{pending ? t("جارٍ الحفظ…", "Saving…", "محفوظ ہو رہا ہے…") :
              account ? t("حفظ التعديلات", "Save changes", "تبدیلیاں محفوظ کریں") :
              t("حفظ وتسجيل الخروج", "Save and sign out", "محفوظ کریں اور سائن آؤٹ کریں")}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
