import { useState, type ReactNode } from "react";
import { AccountDialog } from "@/features/auth/components/AccountDialog";
import "./supervisor-navigation.css";
import {ManagementNav,ManagementTools,ManagementTabs} from "./ManagementNav";
import {ManagementProvider} from "./ManagementQueue";
import { useLocation, useSearch } from "wouter";
import {
  CalendarDays,
  ChartNoAxesColumn,
  CalendarCheck2,
  Coffee,
  CheckSquare,
  ClipboardCheck,
  Clock3,
  Fingerprint,
  Timer,
  LogOut,
  KeyRound,
  MessageCircle,
  MoreHorizontal,
  UserRound,
  Settings,
  Users,
} from "lucide-react";
import { useAuth } from "@/_core/hooks/useAuth";
import { DashboardLayoutSkeleton } from "./DashboardLayoutSkeleton";
import { Button } from "./ui/button";
import { useIsMobile } from "@/hooks/useMobile";
import { navigationForUser, isNavigationActive } from "@shared/navigation";
import { PERMISSION_CATALOG, permits } from "@shared/access-control";
import { normalizeDigits } from "@shared/display-format";
import { ProductBrand } from "./ProductBrand";
import { LanguageSwitcher } from "./LanguageSwitcher";
import { useLanguage, type Language } from "@/lib/i18n";
import { permissionLabel } from "@/lib/permission-labels";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";
import {
  DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem,
} from "./ui/dropdown-menu";

const icons = {
  today: Clock3,
  workers: Users,
  attendance: ClipboardCheck,
  biometricAttendance: Fingerprint,
  schedule: CalendarDays,
  shifts: CalendarDays,
  breaks: Coffee,
  whatsappDelivery: MessageCircle,
  overtime: Timer,
  reviews: CheckSquare,
  policyReviews: ClipboardCheck,
  policies: Settings,
  setup: Settings,
};
const roleLabels: Record<string, Record<Language, string>> = {
  admin: { ar: "مدير النظام", en: "Administrator", ur: "سسٹم ایڈمنسٹریٹر" },
  hr_admin: { ar: "الشؤون الإدارية", en: "Administration", ur: "انتظامیہ" },
  supervisor: { ar: "مشرف", en: "Supervisor", ur: "سپروائزر" },
  guard: { ar: "الحضور", en: "Attendance", ur: "حاضری" },
  worker: { ar: "عامل", en: "Worker", ur: "کارکن" },
  financial_reviewer: { ar: "المراجع المالي", en: "Financial reviewer", ur: "مالیاتی جائزہ کار" },
  finance: { ar: "المالية", en: "Finance", ur: "مالیات" },
  accounting_head: { ar: "رئيس الحسابات", en: "Head of accounts", ur: "سربراہ حسابات" },
  modifier: { ar: "مسؤول التعديلات", en: "Schedule editor", ur: "شیڈول ایڈیٹر" },
};

const navigationLabels: Record<string, Record<Language, string>> = {
  today: { ar: "اليوم", en: "Today", ur: "آج" },
  workers: { ar: "العمال", en: "Workers", ur: "کارکنان" },
  attendance: { ar: "الحضور والانصراف", en: "Attendance", ur: "حاضری اور روانگی" },
  biometricAttendance: { ar: "حركات البصمة", en: "Biometric movements", ur: "بایومیٹرک اندراجات" },
  schedule: { ar: "الجدول الأسبوعي", en: "Weekly schedule", ur: "ہفتہ وار شیڈول" },
  breaks: { ar: "الاستراحات", en: "Breaks", ur: "وقفے" },
  shifts: { ar: "شفتات", en: "Shifts", ur: "شفٹیں" },
  whatsappDelivery: { ar: "متابعة رسائل واتساب", en: "WhatsApp delivery", ur: "واٹس ایپ پیغامات" },
  overtime: { ar: "العمل الإضافي", en: "Overtime", ur: "اضافی کام" },
  reviews: { ar: "المراجعات والاعتمادات", en: "Reviews and approvals", ur: "جائزے اور منظوری" },
  policyReviews: { ar: "تحتاج إلى تفسيرك", en: "Needs your explanation", ur: "آپ کی وضاحت درکار ہے" },
  policies: { ar: "مركز السياسات", en: "Policy center", ur: "پالیسی مرکز" },
  setup: { ar: "التهيئة", en: "Setup", ur: "ترتیبات" },
};

export function DashboardLayout({ children }: { children: ReactNode }) {
  const { loading, user } = useAuth();
  const { language } = useLanguage();
  const text = (ar: string, en: string, ur: string) => ({ ar, en, ur })[language];
  if (loading) return <DashboardLayoutSkeleton />;
  if (!user)
    return (
      <div
        dir={language === "en" ? "ltr" : "rtl"}
        className="flex min-h-screen items-center justify-center bg-background p-6 text-foreground"
      >
        <div className="space-y-4 text-center">
          <h1 className="text-xl font-bold">{text("سجّل الدخول للمتابعة", "Sign in to continue", "جاری رکھنے کے لیے سائن ان کریں")}</h1>
          <Button onClick={() => window.location.assign("/login")}>
            {text("تسجيل الدخول", "Sign in", "سائن ان")}
          </Button>
        </div>
      </div>
    );
  return <WorkspaceLayout user={user}>{children}</WorkspaceLayout>;
}

function WorkspaceLayout({
  children,
  user,
}: {
  children: ReactNode;
  user: { name?: string | null; role: string; permissions?: string[]; accessScope?: { costCenterIds: number[] } | null };
}) {
  const [location, navigate] = useLocation();
  const search = useSearch();
  const navigationLocation = search ? `${location}?${search}` : location;
  const isMobile = useIsMobile();
  const { logout } = useAuth();
  const [accountOpen, setAccountOpen] = useState(false);
  const [passwordOpen, setPasswordOpen] = useState(false);
  const { language } = useLanguage();
  const text = (ar: string, en: string, ur: string) => ({ ar, en, ur })[language];
  const roleLabel = roleLabels[user.role]?.[language] ?? user.role;
  const navLabel = (key: string, fallback: string) => key === "workers" && user.role === "supervisor"
    ? text("عمالي", "My workers", "میرے کارکنان")
    : navigationLabels[key]?.[language] ?? fallback;
  const management=user.role==="admin"||user.role==="hr_admin";
  const items = navigationForUser(user);
  const supervisor = user.role === "supervisor" && items.some(item => item.key === "shifts");
  const reports = location === "/shifts" && new URLSearchParams(search).get("view") === "reports";
  const teamLinks = items.filter(item => !["today", "workers", "shifts"].includes(item.key));
  const active = items.find((item) => isNavigationActive(navigationLocation, item.path));
  const props={items,active,navLabel};
  const primaryKeys: string[] = isMobile
    ? ["today", "workers", "shifts", "attendance"]
    : ["today", "workers", "schedule", "shifts", "attendance", "overtime", "reviews"];
  // Partition the authorized list, including permission-specific navigation entries.
  const visible = items.filter(item => primaryKeys.includes(item.key))
    .sort((a, b) => primaryKeys.indexOf(a.key) - primaryKeys.indexOf(b.key));
  const more = items.filter(item => !visible.includes(item));
  const captions: Record<string, string> = {
    schedule: text("الجداول", "Schedules", "شیڈول"),
    attendance: text("الحضور", "Attendance", "حاضری"),
    overtime: text("الإضافي", "Overtime", "اوور ٹائم"),
    reviews: text("الطلبات", "Requests", "درخواستیں"),
  };
  const signOut = async () => {
    await logout();
    window.location.assign("/login");
  };
  const account = (
    <div className="space-y-1 break-words text-xs text-muted-foreground">
      <p className="text-sm font-semibold text-foreground">{normalizeDigits(user.name || roleLabel)}</p>
      <p>{roleLabel}</p>
      {user.accessScope && <p>{text("نطاق العمل", "Work scope", "کام کا دائرہ")}: {user.accessScope.costCenterIds.length} {text("مركز تكلفة", "cost centers", "لاگت کے مراکز")}</p>}
      <details className="mt-2">
        <summary className="cursor-pointer">{text("صلاحياتي", "My permissions", "میری اجازتیں")}</summary>
        <div className="mt-2 max-h-44 space-y-1 overflow-y-auto">
          {user.permissions?.includes("*") ? text("جميع الصلاحيات", "All permissions", "تمام اجازتیں")
            : PERMISSION_CATALOG.filter(([code]) => user.permissions?.includes(code))
                .map(([code, , label]) => <p key={code}>{permissionLabel(code, label, language)}</p>)}
        </div>
      </details>
    </div>
  );

  return (
    <ManagementProvider enabled={management}>
    <main
      dir={language === "en" ? "ltr" : "rtl"}
      data-management={management||undefined}
      data-supervisor={supervisor||undefined}
      className="executive-theme relative flex min-h-svh w-full flex-col text-foreground"
    >
      <header className="wardia-head">
        <button className="wardia-wordmark" onClick={() => navigate(supervisor ? "/shifts" : "/dashboard")}>
          {supervisor ? <CalendarCheck2 aria-hidden="true" /> : <CalendarDays aria-hidden="true" />}<ProductBrand compact />
        </button>
        {management?<ManagementNav {...props}/>:supervisor ? (
          <nav className="wardia-nav" aria-label={text("القائمة الرئيسية","Main navigation","مرکزی مینو")}>
            <button aria-current={location==="/shifts"&&!reports?"page":undefined} onClick={()=>navigate("/shifts")}><CalendarDays/>{navigationLabels.shifts[language]}</button>
            {items.some(item=>item.key==="workers") && <button aria-current={active?.key==="workers"?"page":undefined} onClick={()=>navigate("/workers")}><Users/>{navLabel("workers","")}</button>}
            {permits(user.permissions??[],"attendance:read") && <button aria-current={reports||location==="/attendance"?"page":undefined} onClick={()=>navigate("/shifts?view=reports")}><ChartNoAxesColumn/>{text("التقارير","Reports","رپورٹس")}</button>}
          </nav>
        ):<nav className="wardia-nav" aria-label={text("القائمة الرئيسية", "Main navigation", "مرکزی مینو")}>
          {visible.map(item => {
            const Icon = icons[item.key];
            const label = navLabel(item.key, item.label);
            return (
              <button key={item.key} aria-current={active === item ? "page" : undefined}
                title={label} onClick={() => navigate(item.path)}>
                <Icon aria-hidden="true" />{captions[item.key] ?? label}
              </button>
            );
          })}
          {more.length > 0 && (
            <DropdownMenu dir={language === "en" ? "ltr" : "rtl"}>
              <DropdownMenuTrigger data-selected={active && more.includes(active)}>
                <MoreHorizontal aria-hidden="true" />{text("المزيد", "More", "مزید")}
              </DropdownMenuTrigger>
              <DropdownMenuContent className="wardia-overflow" align="end" collisionPadding={12}>
                {more.map(item => {
                  const Icon = icons[item.key];
                  return <DropdownMenuItem key={item.key} aria-current={active === item ? "page" : undefined}
                    onSelect={() => navigate(item.path)}>
                    <Icon aria-hidden="true" />{navLabel(item.key, item.label)}
                  </DropdownMenuItem>;
                })}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </nav>}
        <div className="wardia-tools">
          {management&&<ManagementTools {...props} roleLabel={roleLabel}/>}
          <LanguageSwitcher />
          <Popover open={accountOpen} onOpenChange={setAccountOpen}>
            <PopoverTrigger asChild>
              <Button variant="ghost" size="icon" aria-label={text("حسابي", "My account", "میرا اکاؤنٹ")}>
                <UserRound />
              </Button>
            </PopoverTrigger>
            <PopoverContent align="end" collisionPadding={12} className="wardia-account max-h-[80dvh] overflow-auto">
              {account}
              {supervisor && <div className="mt-3 grid gap-1 border-t pt-2">
                <a className="rounded-lg p-2 text-sm hover:bg-muted" href="/dashboard?view=daily">{text("ملخص اليوم","Daily overview","روزانہ خلاصہ")}</a>
                {teamLinks.map(item=><a key={item.key} className="rounded-lg p-2 text-sm hover:bg-muted" href={item.path}>{navLabel(item.key,item.label)}</a>)}
              </div>}
              <Button variant="outline" className="mt-4 w-full" onClick={() => {
                setAccountOpen(false);
                setPasswordOpen(true);
              }}>
                <KeyRound />{text("تغيير كلمة المرور", "Change password", "پاس ورڈ تبدیل کریں")}
              </Button>
              <Button variant="secondary" className="mt-2 w-full" onClick={signOut}>
                <LogOut />{text("تسجيل الخروج", "Sign out", "سائن آؤٹ")}
              </Button>
            </PopoverContent>
          </Popover>
        </div>
      </header>
      {passwordOpen && <AccountDialog onClose={() => setPasswordOpen(false)} />}
      <div className="executive-page mx-auto w-full max-w-[1600px] min-w-0 p-4 pb-12 lg:p-6">
        {management&&<ManagementTabs {...props}/>}
        {children}
        <footer className="product-footer"><ProductBrand compact /></footer>
      </div>
    </main></ManagementProvider>
  );
}
