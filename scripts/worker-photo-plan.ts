import { createHash } from "node:crypto";
import { z } from "zod";

const pin = z.string().regex(/^\d{1,20}$/);
export const importRequest = z.object({
  photos: z.array(z.object({
    pin, name: z.string().trim().min(1).max(255),
    sha: z.string().regex(/^[a-f0-9]{64}$/),
    jpeg: z.string().max(32000).regex(/^\/9j\/[a-zA-Z0-9+/]+=*$/).refine(value => {
      const bytes = Buffer.from(value, "base64");
      return bytes.length >= 100 && bytes.toString("base64") === value &&
        bytes.readUInt16BE(bytes.length - 2) === 0xffd9;
    }),
  })).min(1).max(500),
  confirmed: z.array(z.string().regex(/^\d{1,20}:\d{1,20}$/)),
  apply: z.string().regex(/^(?:[a-f0-9]{64})?$/),
});
type Request = z.infer<typeof importRequest>;
export type Card = {
  workerId: number; employeeId: string; fingerprintId: string | null;
  isActive: number; status: string; linkId: string | null;
  devicePin: string | null; deviceName: string | null;
};
export type Stored = {
  workerId: number; employeeId: string; pin: string; linkId: string | null; sha: string;
};
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
function matchesName(name: string, deviceName: string | null) {
  const key = (s: string) => s.trim().replace(/\s+/g, " ").toUpperCase();
  const a = key(name);
  const b = key(deviceName ?? "");
  // Some exports truncate the final surname at the device's character limit.
  return a === b || (a.length >= 20 && b.startsWith(a));
}

export function photoPlan(request: Request, cards: Card[], existing: Stored[]) {
  const confirmed = new Map<string, string>();
  for (const pair of request.confirmed) {
    const [source, employee] = pair.split(":");
    if (confirmed.has(source)) throw Error("Duplicate mapping");
    confirmed.set(source, employee);
  }
  const used = new Set<number>();
  const inserts: (Stored & { jpeg: string })[] = [];
  const skipped: string[] = [];
  const seen = new Set<string>();
  const digests = new Set<string>();
  for (const photo of request.photos) {
    const { pin, sha, jpeg } = photo;
    if (seen.has(pin) || digests.has(sha)) throw Error("Duplicate PIN or image");
    seen.add(pin);
    digests.add(sha);
    const manual = confirmed.has(pin);
    const target = confirmed.get(pin) ?? pin;
    const owners = cards.filter(c => c.employeeId === target || c.fingerprintId === pin ||
      c.employeeId === pin || c.devicePin === pin);
    const card = owners[0];
    const eligible = owners.length === 1 && card.employeeId === target &&
      card.fingerprintId === target && card.isActive === 1 && ["active","on_leave"].includes(card.status);
    const matched = eligible && (manual
      ? card.linkId === null && card.devicePin === null
      : !!card.linkId && card.devicePin === pin && matchesName(photo.name, card.deviceName));
    if (!matched) {
      if (manual) throw Error("Conflicting manual mapping");
      skipped.push(pin);
      continue;
    }
    if (used.has(card.workerId)) throw Error("Duplicate card");
    used.add(card.workerId);
    const { workerId, employeeId, linkId } = card;
    const saved = existing.find(item => item.workerId === workerId || item.pin === pin || item.sha === sha);
    if (saved) {
      if (saved.workerId !== workerId || saved.employeeId !== employeeId ||
        saved.pin !== pin || saved.sha !== sha || saved.linkId !== linkId) {
        throw Error("Existing photo conflict");
      }
      continue;
    }
    inserts.push({ workerId, employeeId, pin, linkId, sha, jpeg });
  }
  if (request.confirmed.some(pair => !seen.has(pair.split(":")[0]))) throw Error("Unknown source PIN");
  const digest = hash(JSON.stringify({ inserts, skipped }));
  return { inserts, skipped, digest, unchanged: used.size - inserts.length };
}
