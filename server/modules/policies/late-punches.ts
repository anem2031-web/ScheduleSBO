import { and, eq, inArray } from "drizzle-orm";
import {
  systemSettings,
  workPolicyReviews,
  shiftAssignments,
} from "../../../drizzle/schema";
import { operationalDate } from "../../../shared/operational-day";
import { addCalendarDays } from "../../../shared/weekly-schedule";
import {
  readBiometricSourcePage,
  type BiometricSourcePage,
} from "../attendance/biometric-source-reader";
import { listBiometricWorkerLinks } from "../attendance/attendance.repository";
import { queuePolicyAction, type PolicyDatabase } from "./policy-storage";

// Source IDs advance in arrival order. A punch received today can belong to
// an older operational day, including the previous day's overnight shift.
export function latePunchTargets(
  items: BiometricSourcePage["items"],
  ids: Map<string, number>,
  today: string,
) {
  const targets = new Map<string, { workerId: number; workDate: string }>();
  for (const event of items) {
    const workerId = ids.get(event.employeeId);
    if (!workerId) continue;
    const day = operationalDate(event.eventTimeUtc);
    for (const offset of [-1, 0, 1]) {
      const workDate = addCalendarDays(day, offset);
      if (workDate >= addCalendarDays(today, -1)) continue;
      targets.set(workerId + ":" + workDate, { workerId, workDate });
    }
  }
  return targets;
}

// Save the cursor and the jobs in one transaction. No raw punches or tokens
// are written here. A restart resumes from the last committed source page.
export async function scanLatePunches(db: PolicyDatabase, today: string) {
  const stream = process.env.BIOMETRIC_SOURCE_STREAM_ID?.toLowerCase();
  if (!stream || !process.env.BIOMETRIC_SOURCE_API_TOKEN) return;
  const links = await listBiometricWorkerLinks(stream);
  if (!links.length) return;
  const settingKey = "wardia.punch.cursor." + stream;
  const readCursor = () =>
    db
      .select()
      .from(systemSettings)
      .where(eq(systemSettings.settingKey, settingKey))
      .limit(1);
  const [checkpoint] = await readCursor();
  const previous =
    checkpoint?.settingValue ?? '{"cursor":"0","initialized":false}';
  const { cursor, initialized } = JSON.parse(previous) as {
    cursor: string;
    initialized: boolean;
  };
  const page = await readBiometricSourcePage(
    { afterId: cursor },
    {
      resolveLinks: async (id) => (id === stream ? links : []),
      collectPages: true,
      maxScanPages: 4,
      timeoutMs: 8000,
    },
  );
  if (!page.configured || (initialized && page.nextCursor === cursor)) return;
  const targets = latePunchTargets(
    page.items,
    new Map(links.map((l) => [l.employeeId, l.workerId])),
    today,
  );
  const dates = [...new Set([...targets.values()].map((t) => t.workDate))];
  // Initial history only repairs unresolved cases. Subsequent arrivals also
  // detect late break movements and newly conflicting evidence on closed days.
  const affected =
    dates.length === 0
      ? []
      : !initialized
        ? await db
            .selectDistinct({
              id: workPolicyReviews.workerId,
              date: workPolicyReviews.workDate,
            })
            .from(workPolicyReviews)
            .where(
              and(
                inArray(workPolicyReviews.workDate, dates),
                inArray(workPolicyReviews.status, [
                  "awaiting_explanation",
                  "awaiting_hr",
                  "awaiting_settlement",
                ]),
                inArray(workPolicyReviews.kind, [
                  "missing_punch",
                  "possible_absence",
                  "break_issue",
                ]),
              ),
            )
        : await db
            .selectDistinct({
              id: shiftAssignments.workerId,
              date: shiftAssignments.workDate,
            })
            .from(shiftAssignments)
            .where(
              and(
                inArray(
                  shiftAssignments.workDate,
                  dates.map((d) => new Date(d)),
                ),
                inArray(shiftAssignments.status, [
                  "confirmed",
                  "planned",
                  "completed",
                ]),
              ),
            );
  await db.transaction(async (tx) => {
    await tx
      .insert(systemSettings)
      .values({ settingKey, settingValue: previous, dataType: "json" })
      .onDuplicateKeyUpdate({ set: { settingKey } });
    const [locked] = await tx
      .select()
      .from(systemSettings)
      .where(eq(systemSettings.settingKey, settingKey))
      .for("update");
    if (locked.settingValue !== previous) return;
    for (const row of affected) {
      const date =
        row.date instanceof Date
          ? row.date.toISOString().slice(0, 10)
          : row.date;
      if (!targets.has(row.id + ":" + date)) continue;
      await queuePolicyAction(
        {
          workerId: row.id,
          workDate: date,
          action: "refresh_worker_balances",
          eventKey: ["late_punch", stream, page.nextCursor, row.id, date].join(
            "/",
          ),
          payload: { dates: [date], source: "late_punch" },
        },
        tx,
      );
    }
    await tx
      .update(systemSettings)
      .set({
        settingValue: JSON.stringify({
          cursor: page.nextCursor,
          initialized: initialized || !page.hasMore,
        }),
      })
      .where(eq(systemSettings.settingKey, settingKey));
  });
}
