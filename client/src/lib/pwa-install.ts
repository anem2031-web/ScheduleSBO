interface InstallPrompt extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

interface RelatedApp {
  platform: string;
  id?: string;
  url?: string;
}

type AppNavigator = Navigator & {
  standalone?: boolean;
  getInstalledRelatedApps?: () => Promise<RelatedApp[]>;
};

type InstallState = "hidden" | "native" | "manual" | "busy";
const marker = "wardia.pwa.installed";

export function installPlatform(nav: Pick<Navigator, "userAgent" | "maxTouchPoints">) {
  const ua = nav.userAgent;
  if (/iPhone|iPod|iPad/i.test(ua) || (/Macintosh/i.test(ua) && nav.maxTouchPoints > 1)) return "ios";
  if (/Android/i.test(ua)) return "android";
  if (/Macintosh/i.test(ua) && /Safari/i.test(ua) && !/Chrome|Chromium|Edg|OPR/i.test(ua)) return "mac";
  return "desktop";
}

function isWardia(app: RelatedApp, origin: string) {
  if (app.platform !== "webapp") return false;
  try {
    if (app.id) return new URL(app.id, origin).href === origin + "/";
    return !!app.url && new URL(app.url, origin).href === origin + "/manifest.webmanifest";
  } catch {
    return false;
  }
}

// One controller per document. An install prompt is single-use and must survive SPA route changes.
export function createInstallController(win: Window) {
  const nav: AppNavigator = win.navigator;
  const mode = win.matchMedia(
    "(display-mode: standalone), (display-mode: minimal-ui), (display-mode: window-controls-overlay)",
  );
  const standalone = () => mode.matches || nav.standalone === true;
  const subscribers = new Set<() => void>();
  let prompt: InstallPrompt | undefined;
  let busy = false;
  let probe = 0;
  let installed = false;
  try {
    installed = win.localStorage.getItem(marker) === "yes";
  } catch {
    // Storage is optional in private windows.
  }

  const snapshot = (): InstallState =>
    standalone() || installed ? "hidden" : busy ? "busy" : prompt ? "native" : "manual";
  const notify = () => subscribers.forEach((fn) => fn());
  function setInstalled(value: boolean, persist = true) {
    probe++;
    installed = value;
    if (value) prompt = undefined;
    if (persist) {
      try {
        if (value) win.localStorage.setItem(marker, "yes");
        else win.localStorage.removeItem(marker);
      } catch {
        // Keep the in-memory result for this tab.
      }
    }
    notify();
  }

  const onPrompt = (event: Event) => {
    if (standalone()) return;
    event.preventDefault();
    prompt = event as InstallPrompt;
    // A new browser invitation supersedes a local marker left behind after uninstall.
    setInstalled(false);
  };
  const onInstalled = () => setInstalled(true);
  const onStorage = (event: StorageEvent) => {
    if (event.key === marker) setInstalled(event.newValue === "yes", false);
  };

  async function refresh() {
    if (standalone()) {
      setInstalled(true);
      return;
    }
    notify();
    if (!nav.getInstalledRelatedApps || win.document.hidden || busy) return;
    const request = ++probe;
    try {
      const apps = await nav.getInstalledRelatedApps();
      if (request !== probe || standalone()) return;
      const found = apps.some((app) => isWardia(app, win.location.origin));
      // Older desktop Chromium builds expose this API but cannot list same-site PWAs.
      const version = /(?:Chrome|Chromium)\/(\d+)/.exec(nav.userAgent)?.[1];
      if (!found && version && Number(version) < 140 && installPlatform(nav) !== "android") return;
      if (installed !== found) setInstalled(found);
    } catch {
      // Missing browser support must not hide a manual installation guide.
    }
  }

  async function requestInstall(): Promise<"help" | "handled"> {
    if (standalone() || installed || busy) return "handled";
    if (!prompt) return "help";
    const invitation = prompt;
    prompt = undefined;
    probe++;
    busy = true;
    notify();
    try {
      // Invoke synchronously during the user's click, before awaiting anything else.
      await invitation.prompt();
      await invitation.userChoice;
      // Only appinstalled, standalone launch, or a positive lookup confirms installation.
      return "handled";
    } catch {
      return installed ? "handled" : "help";
    } finally {
      busy = false;
      notify();
      if (!installed) void refresh();
    }
  }

  function start() {
    win.addEventListener("beforeinstallprompt", onPrompt);
    win.addEventListener("appinstalled", onInstalled);
    win.addEventListener("storage", onStorage);
    win.addEventListener("pageshow", refresh);
    win.addEventListener("focus", refresh);
    win.document.addEventListener("visibilitychange", refresh);
    if (mode.addEventListener) mode.addEventListener("change", refresh);
    else mode.addListener(refresh);
    void refresh();
    const timer = win.setInterval(() => {
      if (installed && !standalone() && !win.document.hidden && nav.getInstalledRelatedApps)
        void refresh();
    }, 60000);
    return () => {
      probe++;
      win.clearInterval(timer);
      win.removeEventListener("beforeinstallprompt", onPrompt);
      win.removeEventListener("appinstalled", onInstalled);
      win.removeEventListener("storage", onStorage);
      win.removeEventListener("pageshow", refresh);
      win.removeEventListener("focus", refresh);
      win.document.removeEventListener("visibilitychange", refresh);
      if (mode.removeEventListener) mode.removeEventListener("change", refresh);
      else mode.removeListener(refresh);
    };
  }

  return {
    start,
    snapshot,
    requestInstall,
    subscribe(fn: () => void) {
      subscribers.add(fn);
      return () => {
        subscribers.delete(fn);
      };
    },
  };
}
