import { useId, useMemo, useState } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useLanguage } from "@/lib/i18n";
import { trpc } from "@/lib/trpc";
import { normalizeDigits } from "@shared/display-format";

const RESULT_BATCH_SIZE = 50;
const pinOrder = new Intl.Collator("en", { numeric: true, sensitivity: "base" });

export function WorkerBiometricStatus({
  check,
  linkedPin,
  legacyPin,
}: {
  check: "loading" | "ready" | "unavailable";
  linkedPin?: string;
  legacyPin?: string | null;
}) {
  const { language } = useLanguage();
  const text = (ar: string, en: string, ur: string) => ({ ar, en, ur })[language];
  const linked = check === "ready" && linkedPin !== undefined;
  const label = {
    unavailable: text("تعذّر التحقق", "Could not check", "تصدیق نہ ہو سکی"),
    loading: text("جارٍ التحقق…", "Checking…", "تصدیق ہو رہی ہے…"),
    ready: linked
      ? text("مرتبط", "Linked", "منسلک")
      : text("غير مرتبط", "Not linked", "منسلک نہیں"),
  }[check];

  return (
    <div className="flex min-w-max flex-wrap items-center gap-2">
      <Badge variant="outline" className={linked ? "status-success" : "status-neutral"}>
        {label}
      </Badge>
      {linked ? (
        <bdi dir="ltr" className="font-numeric text-[var(--brand-text-secondary)]">{normalizeDigits(linkedPin)}</bdi>
      ) : legacyPin ? (
        <span className="text-xs text-muted-foreground">
          {text("رقم يدوي", "Manual ID", "دستی نمبر")}{" "}
          <bdi dir="ltr" className="font-numeric">{normalizeDigits(legacyPin)}</bdi>
        </span>
      ) : null}
    </div>
  );
}

function IdentityDetails({
  name,
  pin,
  deviceName,
}: {
  name: string | null;
  pin?: string;
  deviceName: string;
}) {
  const { language } = useLanguage();
  return (
    <span className="block min-w-0 break-words text-sm">
      {pin !== undefined && (
        <>
          <bdi dir="ltr" className="font-numeric font-semibold">{normalizeDigits(pin)}</bdi>
          {" · "}
        </>
      )}
      <bdi>{name || { ar: "بلا اسم", en: "Unnamed", ur: "بے نام" }[language]}</bdi>
      <span className="block text-xs text-muted-foreground"><bdi>{deviceName}</bdi></span>
    </span>
  );
}

export function WorkerBiometricLink({ workerId }: { workerId: number }) {
  const { language } = useLanguage();
  const text = (ar: string, en: string, ur: string) => ({ ar, en, ur })[language];
  const headingId = useId();
  const searchId = useId();
  const utils = trpc.useUtils();
  const [pickerOpen, setPickerOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [visibleCount, setVisibleCount] = useState(RESULT_BATCH_SIZE);
  const [unlinkLinkId, setUnlinkLinkId] = useState<string | null>(null);

  const links = trpc.workers.biometric.links.useQuery({ workerIds: [workerId] }, { retry: false });
  const activeLink = links.data?.links.find(link => link.workerId === workerId);
  const showPicker = pickerOpen && links.isSuccess && !activeLink;
  const directory = trpc.workers.biometric.directory.useQuery(undefined, {
    enabled: showPicker,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const results = useMemo(() => {
    const phrase = normalizeDigits(search.trim()).toLowerCase();
    return (directory.data?.items ?? [])
      .filter(item => normalizeDigits(item.pin).toLowerCase().includes(phrase) ||
        item.name?.toLowerCase().includes(phrase))
      .sort((left, right) => pinOrder.compare(left.pin, right.pin));
  }, [directory.data, search]);
  const selected = results.find(item => item.identityId === selectedId);

  const refreshLinks = () => Promise.all([
    utils.workers.photos.list.reset(),
    utils.workers.biometric.links.invalidate(),
    utils.workers.biometric.directory.invalidate(),
    utils.attendance.biometricSourcePage.invalidate(),
  ]);
  const save = trpc.workers.biometric.link.useMutation({
    onSuccess: async () => {
      setPickerOpen(false);
      toast.success(text("تم ربط العامل بالبصمة", "Biometric user linked", "بایومیٹرک صارف منسلک ہو گیا"));
      await refreshLinks();
    },
    onError: async error => {
      toast.error(error.message);
      if (error.data?.code === "CONFLICT" || error.data?.code === "NOT_FOUND") await refreshLinks();
    },
  });
  const unlink = trpc.workers.biometric.unlink.useMutation({
    onSuccess: async () => {
      setUnlinkLinkId(null);
      toast.success(text("أُلغي ربط العامل بالبصمة", "Biometric link removed", "بایومیٹرک ربط ہٹا دیا گیا"));
      await refreshLinks();
    },
    onError: async error => {
      toast.error(error.message);
      if (error.data?.code === "CONFLICT") {
        setUnlinkLinkId(null);
        await refreshLinks();
      }
    },
  });
  const busy = save.isPending || unlink.isPending;
  const confirmingUnlink = activeLink && activeLink.linkId === unlinkLinkId;
  const canSave = selected && selected.linkedWorkerId === null && !busy &&
    links.isSuccess && !links.isFetching && !activeLink &&
    directory.isSuccess && !directory.isFetching;
  const openPicker = () => {
    setSearch("");
    setSelectedId(null);
    setVisibleCount(RESULT_BATCH_SIZE);
    setPickerOpen(true);
  };
  const check = links.isError ? "unavailable" : links.isPending ? "loading" : "ready";

  return (
    <section aria-labelledby={headingId} className="space-y-3 rounded-lg border border-border p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h3 id={headingId} className="text-sm font-semibold">
            {text("ربط البصمة", "Biometric link", "بایومیٹرک ربط")}
          </h3>
          <WorkerBiometricStatus check={check} linkedPin={activeLink?.pin} />
        </div>
        {links.isError ? (
          <Button type="button" size="sm" variant="outline" className="executive-button-secondary"
            disabled={links.isFetching} onClick={() => void links.refetch()}>
            {text("إعادة المحاولة", "Try again", "دوبارہ کوشش کریں")}
          </Button>
        ) : links.isSuccess && !activeLink && !showPicker ? (
          <Button type="button" size="sm" variant="outline" className="executive-button-secondary"
            disabled={busy || links.isFetching} onClick={openPicker}>
            {text("اختيار مستخدم البصمة", "Choose biometric user", "بایومیٹرک صارف منتخب کریں")}
          </Button>
        ) : null}
      </div>

      {links.isSuccess && activeLink && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <IdentityDetails name={activeLink.name} deviceName={activeLink.deviceName} />
          {!confirmingUnlink ? (
            <Button type="button" size="sm" variant="outline" className="executive-button-secondary"
              disabled={busy || links.isFetching} onClick={() => setUnlinkLinkId(activeLink.linkId)}>
              {text("إلغاء الربط", "Unlink", "ربط ہٹائیں")}
            </Button>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" size="sm" variant="destructive"
                disabled={busy || links.isFetching}
                onClick={() => unlink.mutate({ workerId, expectedLinkId: activeLink.linkId })}>
                {text("تأكيد إلغاء الربط", "Confirm unlink", "ربط ہٹانے کی تصدیق کریں")}
              </Button>
              <Button type="button" size="sm" variant="outline" className="executive-button-secondary"
                disabled={busy} onClick={() => setUnlinkLinkId(null)}>
                {text("رجوع", "Back", "واپس")}
              </Button>
            </div>
          )}
        </div>
      )}

      {showPicker && (
        <div className="space-y-3">
          {directory.isPending ? (
            <p role="status" className="text-sm text-muted-foreground">
              {text("جارٍ تحميل مستخدمي البصمة…", "Loading biometric users…", "بایومیٹرک صارفین لوڈ ہو رہے ہیں…")}
            </p>
          ) : directory.isError ? (
            <div className="flex flex-wrap items-center gap-2">
              <p role="alert" className="text-sm text-[var(--brand-gold-light)]">
                {text("تعذّر قراءة مستخدمي البصمة.", "Could not read biometric users.", "بایومیٹرک صارفین نہیں پڑھے جا سکے۔")}
              </p>
              <Button type="button" size="sm" variant="outline" className="executive-button-secondary"
                disabled={directory.isFetching} onClick={() => void directory.refetch()}>
                {text("إعادة المحاولة", "Try again", "دوبارہ کوشش کریں")}
              </Button>
            </div>
          ) : !directory.data?.configured ? (
            <p role="status" className="text-sm text-[var(--brand-gold-light)]">
              {text("الاتصال ببرنامج البصمة غير مهيأ.", "Biometric connection is not configured.", "بایومیٹرک کنکشن ترتیب نہیں دیا گیا۔")}
            </p>
          ) : (
            <>
              <Label htmlFor={searchId}>{text("البحث بالاسم أو الرقم", "Search by name or number", "نام یا نمبر سے تلاش کریں")}</Label>
              <Input id={searchId} type="search" value={search} disabled={busy}
                className="border-border bg-[var(--brand-surface)] text-foreground"
                onChange={event => {
                  setSearch(event.target.value);
                  setSelectedId(null);
                  setVisibleCount(RESULT_BATCH_SIZE);
                }} />
              {results.length === 0 ? (
                <p role="status" className="text-sm text-muted-foreground">
                  {text("لا توجد نتائج.", "No results.", "کوئی نتیجہ نہیں۔")}
                </p>
              ) : (
                <fieldset disabled={busy || directory.isFetching}
                  className="max-h-56 space-y-1 overflow-y-auto rounded-md border border-border p-2">
                  <legend className="sr-only">{text("مستخدم البصمة", "Biometric user", "بایومیٹرک صارف")}</legend>
                  {results.slice(0, visibleCount).map(item => {
                    const alreadyLinked = item.linkedWorkerId !== null;
                    return (
                      <label key={item.identityId}
                        className="flex items-center gap-3 rounded-md px-2 py-1.5 has-[:checked]:bg-muted has-[:disabled]:opacity-65">
                        <input type="radio" name={searchId} value={item.identityId}
                          disabled={alreadyLinked} checked={item.identityId === selectedId}
                          onChange={() => setSelectedId(item.identityId)} className="accent-[var(--brand-cyan)]" />
                        <IdentityDetails {...item} />
                        {alreadyLinked && <span className="ms-auto text-xs text-[var(--brand-gold-light)]">
                          {text("مرتبط بعامل", "Already linked", "پہلے سے منسلک")}
                        </span>}
                      </label>
                    );
                  })}
                </fieldset>
              )}
              {results.length > visibleCount && (
                <Button type="button" size="sm" variant="outline" className="executive-button-secondary"
                  disabled={busy} onClick={() => setVisibleCount(count => count + RESULT_BATCH_SIZE)}>
                  {text("عرض المزيد", "Show more", "مزید دکھائیں")}
                </Button>
              )}
            </>
          )}
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" className="executive-button-primary" disabled={!canSave}
              onClick={() => {
                if (!canSave) return;
                save.mutate({
                  workerId,
                  streamId: selected.streamId,
                  identityId: selected.identityId,
                  expectedLinkId: null,
                });
              }}>
              {text("حفظ الربط", "Save link", "ربط محفوظ کریں")}
            </Button>
            <Button type="button" size="sm" variant="outline" className="executive-button-secondary"
              disabled={busy} onClick={() => setPickerOpen(false)}>
              {text("إغلاق القائمة", "Close list", "فہرست بند کریں")}
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}
