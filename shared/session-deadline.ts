import { riyadhParts } from "./operational-day";

/** The 06:00 sign-in boundary is independent of the attendance workday. */
export function nextSessionDeadline(now = Date.now()): number {
  const today = Date.parse(riyadhParts(now).date + "T06:00:00+03:00");
  return now < today ? today : today + 86_400_000;
}
