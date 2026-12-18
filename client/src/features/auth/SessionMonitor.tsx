import { useEffect } from "react";
import { nextSessionDeadline } from "@shared/session-deadline";
import { trpc } from "@/lib/trpc";
import { returnToLogin, sessionHeaders } from "@/lib/session";

/** Observe the existing login cache without starting a second account query. */
export function SessionMonitor() {
  const { data: account } = trpc.auth.me.useQuery(undefined, { enabled: false });
  const userId = account?.id;
  useEffect(() => {
    if (!userId) return;
    let current: AbortController | undefined;
    let retry: number | undefined;
    let deadline = nextSessionDeadline();
    let expiry = window.setTimeout(returnToLogin, deadline - Date.now());
    async function connect() {
      current?.abort();
      clearTimeout(retry);
      if (Date.now() >= deadline) return returnToLogin();
      current = new AbortController();
      const { signal } = current;
      try {
        const response = await fetch("/api/session/events", {
          signal, headers: sessionHeaders(), cache: "no-store", credentials: "include",
        });
        if (signal.aborted) return;
        if (response.status === 401) return returnToLogin();
        if (!response.ok || !response.body ||
          !response.headers.get("Content-Type")?.startsWith("text/event-stream")) return;
        const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
        let buffer = "";
        while (!signal.aborted) {
          const { value, done } = await reader.read();
          if (done || signal.aborted) break;
          const lines = (buffer + value).split("\n");
          buffer = lines.pop() ?? "";
          for (const line of lines) {
            if (!line.startsWith("data: ")) continue;
            if (line === "data: revoked") return returnToLogin();
            const info = JSON.parse(line.slice(6));
            if (info.userId !== userId || info.remaining <= 0) return returnToLogin();
            // Use the server clock even if the phone's date or zone is wrong.
            deadline = Date.now() + info.remaining;
            clearTimeout(expiry);
            expiry = window.setTimeout(returnToLogin, info.remaining);
          }
        }
      } catch {
        // Network interruptions alone should not invalidate the user's session.
      } finally {
        if (!signal.aborted) retry = window.setTimeout(connect, 5000);
      }
    }
    const resume = () => { if (!document.hidden) void connect(); };
    void connect();
    document.addEventListener("visibilitychange", resume);
    window.addEventListener("online", resume);
    window.addEventListener("pageshow", resume);
    return () => {
      current?.abort();
      clearTimeout(retry);
      clearTimeout(expiry);
      document.removeEventListener("visibilitychange", resume);
      window.removeEventListener("online", resume);
      window.removeEventListener("pageshow", resume);
    };
  }, [userId]);
  return null;
}
