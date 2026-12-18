import type { Request, Response } from "express";
import { inArray } from "drizzle-orm";
import { users } from "../../../drizzle/schema";
import { getDb } from "../../shared/db";
import { extractToken, verifyToken } from "./auth.service";

type Listener = { version: number; response: Response; close: () => void };
const listeners = new Map<number, Set<Listener>>();
let timer: NodeJS.Timeout | undefined;

/** The database version is authoritative. This notification only clears open screens. */
export function disconnectAccount(id: number, throughVersion: number) {
  for (const listener of listeners.get(id) ?? []) {
    if (listener.version <= throughVersion) listener.close();
  }
}

// One small query across all connected accounts also covers other server instances.
async function checkListeners() {
  const batch = Array.from(listeners, ([id, set]) => [id, [...set]] as const);
  try {
    if (!batch.length) return;
    const db = await getDb();
    if (!db) return;
    const rows = await db.select({ id: users.id, active: users.isActive, version: users.sessionVersion })
      .from(users).where(inArray(users.id, batch.map(([id]) => id)));
    const states = new Map(rows.map(row => [row.id, row]));
    for (const [id, clients] of batch) {
      const state = states.get(id);
      for (const client of clients) {
        if (!state?.active || state.version !== client.version) client.close();
        else if (!client.response.writableEnded) client.response.write(": keepalive\n\n");
      }
    }
  } catch {
    // A transient DB outage is not a revocation. API requests revalidate independently.
  } finally {
    timer = listeners.size ? setTimeout(checkListeners, 5_000).unref() : undefined;
  }
}

export async function sessionEvents(req: Request, res: Response) {
  try {
    const token = extractToken(req);
    const session = token && await verifyToken(token);
    if (!session || session.type !== "session" || !session.expiresAt) {
      res.sendStatus(401);
      return;
    }
    const { userId, sessionVersion, expiresAt } = session;
    const db = await getDb();
    if (!db) throw new Error();
    const [state] = await db.select({ active: users.isActive, version: users.sessionVersion })
      .from(users).where(inArray(users.id, [userId]));
    if (res.destroyed) return;
    if (!state?.active || state.version !== sessionVersion || expiresAt <= Date.now()) {
      res.sendStatus(401);
      return;
    }
    res.set({ "Content-Type": "text/event-stream", "Cache-Control": "no-store, no-transform", "X-Accel-Buffering": "no" });
    res.write("data: " + JSON.stringify({ userId, remaining: expiresAt - Date.now() }) + "\n\n");
    const clients = listeners.get(userId) ?? new Set<Listener>();
    const close = () => {
      if (!res.writableEnded && !res.destroyed) res.end("data: revoked\n\n");
    };
    const listener = { version: sessionVersion, response: res, close };
    clients.add(listener);
    listeners.set(userId, clients);
    const expiry = setTimeout(close, expiresAt - Date.now()).unref();
    res.once("close", () => {
      clearTimeout(expiry);
      clients.delete(listener);
      if (!clients.size) listeners.delete(userId);
    });
    timer ??= setTimeout(checkListeners, 5_000).unref();
  } catch {
    if (!res.headersSent) res.sendStatus(503);
    else res.end();
  }
}
