import { afterEach, describe, expect, it, vi } from "vitest";
import { createInstallController, installPlatform } from "./pwa-install";

const origin = "https://wardia.example";
const installedApp = { platform: "webapp", id: origin + "/" };
const cleanup: Array<() => void> = [];
afterEach(() => {
  cleanup.splice(0).forEach((stop) => stop());
});

function setup({
  display = false,
  standalone = false,
  marker = false,
  lookup,
}: {
  display?: boolean;
  standalone?: boolean;
  marker?: boolean;
  lookup?: () => Promise<object[]>;
} = {}) {
  const media = Object.assign(new EventTarget(), { matches: display });
  const storage = Object.assign(new Map<string, string>(), {
    getItem(key: string) {
      return this.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      this.set(key, value);
    },
    removeItem(key: string) {
      this.delete(key);
    },
  });
  if (marker) storage.setItem("wardia.pwa.installed", "yes");
  const win = Object.assign(new EventTarget(), {
    location: { origin },
    navigator: { standalone, userAgent: "Chrome/145", getInstalledRelatedApps: lookup },
    document: Object.assign(new EventTarget(), { hidden: false }),
    matchMedia: () => media,
    localStorage: storage,
    setInterval: vi.fn(),
    clearInterval: vi.fn(),
  });
  const app = createInstallController(win as unknown as Window);
  cleanup.push(app.start());
  function offer(choice = "dismissed") {
    const event = Object.assign(new Event("beforeinstallprompt", { cancelable: true }), {
      prompt: vi.fn(async () => {}),
      userChoice: Promise.resolve({ outcome: choice }),
    });
    win.dispatchEvent(event);
    return event;
  }
  return { app, win, offer, media };
}

describe("Wardia PWA installation", () => {
  it("keeps the invitation after cancellation and never reuses a consumed prompt", async () => {
    const { app, offer } = setup();
    expect(await app.requestInstall()).toBe("help");
    const invitation = offer();
    expect(invitation.defaultPrevented).toBe(true);
    const pending = app.requestInstall();
    expect(app.snapshot()).toBe("busy");
    await app.requestInstall();
    await pending;
    expect(app.snapshot()).toBe("manual");
    expect(await app.requestInstall()).toBe("help");
    expect(invitation.prompt).toHaveBeenCalledTimes(1);
    offer();
    expect(app.snapshot()).toBe("native");
  });

  it("waits for installation and returns after a new browser invitation", async () => {
    const { app, offer, win } = setup();
    offer("accepted");
    await app.requestInstall();
    expect(app.snapshot()).not.toBe("hidden");
    win.dispatchEvent(new Event("appinstalled"));
    expect(app.snapshot()).toBe("hidden");
    expect(win.localStorage.getItem("wardia.pwa.installed")).toBe("yes");
    offer();
    expect(app.snapshot()).toBe("native");
    expect(win.localStorage.size).toBe(0);
  });

  it("hides for installed windows including iOS and responds to display changes", () => {
    expect(setup({ standalone: true }).app.snapshot()).toBe("hidden");
    expect(setup({ display: true }).app.snapshot()).toBe("hidden");
    const { app, media } = setup();
    media.matches = true;
    media.dispatchEvent(new Event("change"));
    expect(app.snapshot()).toBe("hidden");
  });

  it("rechecks the matching app on focus and detects removal", async () => {
    const lookup = vi.fn().mockResolvedValueOnce([installedApp]).mockResolvedValueOnce([]);
    const { app, win } = setup({ lookup });
    await Promise.resolve();
    expect(app.snapshot()).toBe("hidden");
    win.dispatchEvent(new Event("focus"));
    await Promise.resolve();
    expect(app.snapshot()).toBe("manual");
    expect(win.localStorage.size).toBe(0);
  });

  it("does not mistake unrelated apps for this site", async () => {
    const { app } = setup({
      marker: true,
      lookup: async () => [
        { platform: "webapp", id: origin + "/another" },
        { platform: "play", url: origin },
      ],
    });
    await Promise.resolve();
    expect(app.snapshot()).toBe("manual");
  });

  it("ignores stale asynchronous lookup results", async () => {
    const { app, offer } = setup({ lookup: async () => [installedApp] });
    offer();
    await Promise.resolve();
    expect(app.snapshot()).toBe("native");
    const fresh = setup({ lookup: async () => [] });
    fresh.win.dispatchEvent(new Event("appinstalled"));
    await Promise.resolve();
    expect(fresh.app.snapshot()).toBe("hidden");
  });

  it("recovers from a failed prompt and does not hide on lookup errors", async () => {
    const { app, offer } = setup({
      lookup: async () => {
        throw new Error("unavailable");
      },
    });
    offer().prompt.mockRejectedValueOnce(new Error("expired"));
    expect(await app.requestInstall()).toBe("help");
    expect(app.snapshot()).toBe("manual");
  });

  it("supports same-site install changes in a second tab", () => {
    const { win, app } = setup();
    for (const newValue of ["yes", null]) {
      win.dispatchEvent(Object.assign(new Event("storage"), { key: "wardia.pwa.installed", newValue }));
      expect(app.snapshot()).toBe(newValue ? "hidden" : "manual");
    }
  });

  it("chooses guidance for touch iPads, Safari, desktop Chrome and Android", () => {
    const platform = (userAgent: string, maxTouchPoints = 0) =>
      installPlatform({ userAgent, maxTouchPoints });
    expect(platform("Macintosh Safari", 5)).toBe("ios");
    expect(platform("iPhone Safari")).toBe("ios");
    expect(platform("Macintosh Safari")).toBe("mac");
    expect(platform("Macintosh Chrome/145 Safari")).toBe("desktop");
    expect(platform("Android Chrome/145", 5)).toBe("android");
  });
});
