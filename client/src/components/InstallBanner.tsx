import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Download, Share, X } from "lucide-react";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { useLanguage, type Language } from "@/lib/i18n";
import { createInstallController, installPlatform } from "@/lib/pwa-install";
import "./install-banner.css";

// Listen before React mounts, even when the first route is still loading.
const controller = createInstallController(window);
const stop = controller.start();
if (import.meta.hot) import.meta.hot.dispose(stop);

const messages = {
  ar: {
    title: "تطبيق وَرْدِيَة",
    caption: "افتح وَرْدِيَة مباشرة من جهازك",
    install: "تثبيت التطبيق",
    guide: "تثبيت وَرْدِيَة",
    close: "إغلاق",
    open: "فتح نافذة التثبيت",
    intro: "اتبع الخطوات على هذا الجهاز، ثم افتح وَرْدِيَة من الأيقونة الجديدة.",
    ios: [
      "افتح هذه الصفحة في سفاري واضغط على زر المشاركة.",
      "اختر «إضافة إلى الشاشة الرئيسية» من قائمة المشاركة.",
      "فعّل «فتح كتطبيق ويب» إذا ظهر، ثم اضغط «إضافة».",
    ],
    mac: [
      "افتح هذه الصفحة في سفاري على جهاز Mac.",
      "اختر «ملف» ثم «إضافة إلى شريط الأيقونات» (Add to Dock).",
      "اضغط «إضافة». إذا لم يظهر الخيار، افتح الصفحة في Chrome أو Edge.",
    ],
    android: [
      "افتح هذه الصفحة في Chrome واضغط على القائمة ⋮.",
      "اختر «تثبيت التطبيق» أو «إضافة إلى الشاشة الرئيسية».",
      "اختر «تثبيت» وأكّد الطلب.",
    ],
    desktop: [
      "افتح هذه الصفحة في Chrome أو Edge.",
      "اضغط رمز التثبيت في شريط العنوان، أو ابحث عن «تثبيت» أو «التطبيقات» في قائمة المتصفح.",
      "اختر تثبيت وَرْدِيَة وأكّد الطلب.",
    ],
    secure: "افتح رابط وَرْدِيَة الآمن عبر HTTPS لتتمكن من التثبيت.",
  },
  en: {
    title: "SAM app",
    caption: "Open SAM directly from your device",
    install: "Install app",
    guide: "Install SAM",
    close: "Close",
    open: "Open install prompt",
    intro: "Follow these steps on this device, then open SAM from its new icon.",
    ios: [
      "Open this page in Safari and tap Share.",
      "Select Add to Home Screen from the share menu.",
      "Enable Open as Web App if shown, then tap Add.",
    ],
    mac: [
      "Open this page in Safari on your Mac.",
      "Choose File, then Add to Dock.",
      "Click Add. If the option is missing, open this page in Chrome or Edge.",
    ],
    android: [
      "Open this page in Chrome and tap the ⋮ menu.",
      "Choose Install app or Add to Home screen.",
      "Select Install and confirm.",
    ],
    desktop: [
      "Open this page in Chrome or Edge.",
      "Select the install icon in the address bar, or find Install or Apps in the browser menu.",
      "Choose to install SAM and confirm.",
    ],
    secure: "Open the secure HTTPS link for SAM to install the app.",
  },
  ur: {
    title: "SAM ایپ",
    caption: "اپنے آلے سے براہ راست SAM کھولیں",
    install: "ایپ انسٹال کریں",
    guide: "SAM انسٹال کریں",
    close: "بند کریں",
    open: "انسٹالیشن کھولیں",
    intro: "اس آلے پر یہ مراحل مکمل کریں، پھر نئے آئیکن سے SAM کھولیں۔",
    ios: [
      "یہ صفحہ Safari میں کھولیں اور شیئر پر ٹیپ کریں۔",
      "شیئر مینو میں ہوم اسکرین پر شامل کریں کا انتخاب کریں۔",
      "اگر Open as Web App نظر آئے تو اسے فعال کریں اور Add دبائیں۔",
    ],
    mac: [
      "Mac پر یہ صفحہ Safari میں کھولیں۔",
      "File مینو سے Add to Dock منتخب کریں۔",
      "Add دبائیں۔ اگر یہ آپشن نہ ہو تو Chrome یا Edge میں صفحہ کھولیں۔",
    ],
    android: [
      "Chrome میں یہ صفحہ کھولیں اور ⋮ مینو دبائیں۔",
      "ایپ انسٹال کریں یا ہوم اسکرین پر شامل کریں منتخب کریں۔",
      "انسٹال کریں اور تصدیق کریں۔",
    ],
    desktop: [
      "یہ صفحہ Chrome یا Edge میں کھولیں۔",
      "ایڈریس بار میں انسٹال کا آئیکن دبائیں یا مینو میں Install یا Apps تلاش کریں۔",
      "SAM انسٹال کرنے کا انتخاب کریں اور تصدیق کریں۔",
    ],
    secure: "ایپ انسٹال کرنے کے لیے SAM کا محفوظ HTTPS لنک کھولیں۔",
  },
} satisfies Record<Language, Record<string, string | string[]>>;

export function InstallBanner() {
  const { language } = useLanguage();
  const copy = messages[language];
  const state = useSyncExternalStore(controller.subscribe, controller.snapshot);
  const [help, setHelp] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const platform = installPlatform(navigator);
  const dir = language === "en" ? "ltr" : "rtl";
  useEffect(() => {
    if (state === "hidden") setHelp(false);
  }, [state]);
  if (state === "hidden") return null;

  const install = async () => {
    const result = await controller.requestInstall();
    setHelp(result === "help");
  };
  return (
    <>
      <button
        type="button"
        ref={button}
        dir={dir}
        className="pwa-install-bar"
        aria-label={copy.guide}
        aria-haspopup="dialog"
        disabled={state === "busy"}
        aria-busy={state === "busy"}
        onClick={install}
      >
        <img src="/sam.svg" width="28" height="28" alt="" />
        <span className="pwa-caption">{copy.caption}</span>
        <span className="pwa-short">{copy.title}</span>
        <span className="pwa-action">
          <Download size={17} aria-hidden />
          {copy.install}
        </span>
      </button>
      <Dialog open={help} onOpenChange={setHelp}>
        <DialogContent
          className="pwa-guide"
          dir={dir}
          showCloseButton={false}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            button.current?.focus();
          }}
        >
          <div className="flex items-center gap-3">
            <img src="/sam.svg" width="36" height="36" alt="" />
            <DialogTitle>{copy.guide}</DialogTitle>
            <DialogClose className="ms-auto rounded-full p-2 hover:bg-muted" aria-label={copy.close}>
              <X size={18} aria-hidden />
            </DialogClose>
          </div>
          <DialogDescription>{window.isSecureContext ? copy.intro : copy.secure}</DialogDescription>
          {window.isSecureContext && (
            <ol>
              {copy[platform].map((step, index) => (
                <li key={index}>
                  <span aria-hidden>{index + 1}</span>
                  <div>
                    {step}
                    {platform === "ios" && !index && (
                      <Share size={19} className="mx-1 inline" aria-hidden />
                    )}
                  </div>
                </li>
              ))}
            </ol>
          )}
          {state === "native" && (
            <Button onClick={install}>
              <Download />
              {copy.open}
            </Button>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
