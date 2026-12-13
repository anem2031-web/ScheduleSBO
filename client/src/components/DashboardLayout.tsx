import type { CSSProperties, ReactNode } from "react";
import { useLocation, useSearch } from "wouter";
import {
  CalendarDays,
  CheckSquare,
  ClipboardCheck,
  Clock3,
  Fingerprint,
  Timer,
  LogOut,
  MessageCircle,
  MoreHorizontal,
  Sun,
  Moon,
  UserRound,
  Settings,
  Users,
  X,
} from "lucide-react";
import { useAuth } from "@/_core/hooks/useAuth";
import { DashboardLayoutSkeleton } from "./DashboardLayoutSkeleton";
import { Button } from "./ui/button";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarTrigger,
  useSidebar,
} from "./ui/sidebar";
import { navigationForUser, isNavigationActive } from "@shared/navigation";
import { PERMISSION_CATALOG } from "@shared/access-control";
import { normalizeDigits } from "@shared/display-format";
import { ProductBrand } from "./ProductBrand";
import { LanguageSwitcher } from "./LanguageSwitcher";
import { useLanguage, type Language } from "@/lib/i18n";
import { permissionLabel } from "@/lib/permission-labels";
import { useTheme } from "@/contexts/ThemeContext";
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
  return (
    <SidebarProvider
      style={
        {
          "--sidebar-width": "15rem",
          "--sidebar-width-icon": "3.5rem",
        } as CSSProperties
      }
    >
      <WorkspaceLayout user={user}>{children}</WorkspaceLayout>
    </SidebarProvider>
  );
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
  const { state, isMobile, setOpenMobile } = useSidebar();
  const { theme, toggleTheme } = useTheme();
  const daylight = theme === "light";
  const { logout } = useAuth();
  const { language } = useLanguage();
  const text = (ar: string, en: string, ur: string) => ({ ar, en, ur })[language];
  const roleLabel = roleLabels[user.role]?.[language] ?? user.role;
  const navLabel = (key: string, fallback: string) => key === "workers" && user.role === "supervisor"
    ? text("عمالي", "My workers", "میرے کارکنان")
    : navigationLabels[key]?.[language] ?? fallback;
  const expanded = state !== "collapsed" || isMobile;
  const items = navigationForUser(user);
  const active = items.find((item) => isNavigationActive(navigationLocation, item.path));
  const go = (path: string) => {
    navigate(path);
    if (isMobile) setOpenMobile(false);
  };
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
  const appearanceLabel = daylight
    ? text("المظهر السابق", "Classic appearance", "پرانا انداز")
    : text("المظهر الفاتح", "Light appearance", "روشن انداز");
  const appearanceButton = (
    <Button variant="ghost" size="icon" onClick={toggleTheme}
      aria-label={appearanceLabel} title={appearanceLabel}>
      {daylight ? <Moon /> : <Sun />}
    </Button>
  );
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
    <div
      dir={language === "en" ? "ltr" : "rtl"}
      className="executive-theme flex min-h-screen w-full bg-background text-foreground"
    >
      {!daylight && <Sidebar
        side={language === "en" ? "left" : "right"}
        collapsible="icon"
        className="border-l border-border"
      >
        <SidebarHeader className="border-b border-border p-4">
          <div className="flex items-center gap-3">
            <CalendarDays className="h-7 w-7 shrink-0 text-primary" />
            {expanded && (
              <div className="min-w-0 flex-1">
                <ProductBrand compact />
              </div>
            )}
            {isMobile && (
              <Button
                variant="ghost"
                size="icon"
                aria-label={text("إغلاق القائمة", "Close menu", "مینو بند کریں")}
                onClick={() => setOpenMobile(false)}
              >
                <X className="h-4 w-4" />
              </Button>
            )}
          </div>
        </SidebarHeader>
        <SidebarContent className="px-2 py-4">
          <SidebarMenu className="gap-2">
            {items.map((item) => {
              const Icon = icons[item.key];
              const selected = isNavigationActive(navigationLocation, item.path);
              return (
                <SidebarMenuItem key={item.key}>
                  <SidebarMenuButton
                    isActive={selected}
                    tooltip={navLabel(item.key, item.label)}
                    onClick={() => go(item.path)}
                    aria-current={selected ? "page" : undefined}
                    className="h-12 gap-3 rounded-xl px-3 text-sm"
                  >
                    <Icon className="h-5 w-5 shrink-0" />
                    <span>
                      {navLabel(item.key, item.label)}
                    </span>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              );
            })}
          </SidebarMenu>
        </SidebarContent>
        <SidebarFooter className="border-t border-border p-3">
          {expanded && <div className="mb-3 px-2">{account}</div>}
          <SidebarMenuButton
            tooltip={text("تسجيل الخروج", "Sign out", "سائن آؤٹ")}
            onClick={signOut}
            className="h-10"
          >
            <LogOut className="h-4 w-4" />
            <span>{text("تسجيل الخروج", "Sign out", "سائن آؤٹ")}</span>
          </SidebarMenuButton>
        </SidebarFooter>
      </Sidebar>}
      <SidebarInset className="min-w-0 bg-background">
        {daylight ? (
          <header className="wardia-head">
            <button className="wardia-wordmark" onClick={() => go("/dashboard")}>
              <CalendarDays aria-hidden="true" /><ProductBrand compact />
            </button>
            <nav className="wardia-nav" aria-label={text("القائمة الرئيسية", "Main navigation", "مرکزی مینو")}>
              {visible.map(item => {
                const Icon = icons[item.key];
                const label = navLabel(item.key, item.label);
                return (
                  <button key={item.key} aria-current={active === item ? "page" : undefined}
                    title={label} onClick={() => go(item.path)}>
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
                        onSelect={() => go(item.path)}>
                        <Icon aria-hidden="true" />{navLabel(item.key, item.label)}
                      </DropdownMenuItem>;
                    })}
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
            </nav>
            <div className="wardia-tools">
              <LanguageSwitcher />
              {appearanceButton}
              <Popover>
                <PopoverTrigger asChild>
                  <Button variant="ghost" size="icon" aria-label={text("حسابي", "My account", "میرا اکاؤنٹ")}>
                    <UserRound />
                  </Button>
                </PopoverTrigger>
                <PopoverContent align="end" collisionPadding={12} className="wardia-account">
                  {account}
                  <Button variant="secondary" className="mt-4 w-full" onClick={signOut}>
                    <LogOut />{text("تسجيل الخروج", "Sign out", "سائن آؤٹ")}
                  </Button>
                </PopoverContent>
              </Popover>
            </div>
          </header>
        ) : <header className="sticky top-0 z-30 flex min-h-16 items-center justify-between gap-3 border-b border-border bg-background/95 px-4 backdrop-blur lg:px-6">
          <div className="flex min-w-0 items-center gap-3">
            <SidebarTrigger aria-label={text("فتح أو إغلاق القائمة", "Toggle menu", "مینو کھولیں یا بند کریں")} />
            <p className="truncate text-sm font-semibold">
              {active ? navLabel(active.key, active.label) : text("إدارة الدوام", "Schedule management", "شیڈول کا انتظام")}
            </p>
          </div>
          <span className="truncate text-xs text-muted-foreground">
            {roleLabel}
          </span>
          {appearanceButton}
          <LanguageSwitcher />
        </header>}
        <div className="executive-page mx-auto w-full max-w-[1600px] min-w-0 p-4 pb-12 lg:p-6">
          {children}
          <footer className="product-footer"><ProductBrand compact /></footer>
        </div>
      </SidebarInset>
    </div>
  );
}
