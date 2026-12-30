import { and, asc, eq, gte, inArray, lte } from "drizzle-orm";
import {
  workPolicyRestMoves,
  workerOvertimePolicies as table,
} from "../../../drizzle/schema";
import type { PolicyClient } from "./policy-storage";
import type { WorkerOvertimePolicy } from "../../../shared/worker-duty";
import { sundayOf } from "../../../shared/weekly-schedule";

export async function compensationDates(
  db: Pick<PolicyClient, "select">,
  ids: number[],
  first: string,
  last: string,
  preloaded?: (typeof workPolicyRestMoves.$inferSelect)[],
) {
  const dates = new Map<number, Set<string>>();
  if (!ids.length) return dates;
  const moves = preloaded?.filter(move => ids.includes(move.workerId)) ?? await db
    .select()
    .from(workPolicyRestMoves)
    .where(
      and(
        inArray(workPolicyRestMoves.workerId, ids),
        eq(workPolicyRestMoves.status, "approved"),
        gte(workPolicyRestMoves.replacementDate, first),
        lte(workPolicyRestMoves.replacementDate, last),
      ),
    );
  for (const move of moves) {
    if (!move.history.some((e) => e.compensation === true)) continue;
    const set = dates.get(move.workerId) ?? new Set<string>();
    set.add(move.replacementDate);
    dates.set(move.workerId, set);
  }
  return dates;
}

type Revision = WorkerOvertimePolicy & {
  effectiveFrom: string;
  workerId: number;
};

export async function overtimeHistory(
  db: Pick<PolicyClient, "select">,
  ids: number[],
  until?: string,
  preloaded?: Revision[],
) {
  const byWorker = new Map<number, Revision[]>();
  if (!ids.length) return byWorker;
  const rows = preloaded ?? await db
    .select({
      workerId: table.workerId,
      effectiveFrom: table.effectiveFrom,
      mode: table.mode,
      weeklyMinutes: table.weeklyMinutes,
    })
    .from(table)
    .where(
      and(
        inArray(table.workerId, ids),
        until ? lte(table.effectiveFrom, until) : undefined,
      ),
    )
    .orderBy(asc(table.workerId), asc(table.effectiveFrom), asc(table.id));
  for (const row of rows) {
    const list = byWorker.get(row.workerId) ?? [];
    if (list.at(-1)?.effectiveFrom === row.effectiveFrom) list.pop();
    list.push(row);
    byWorker.set(row.workerId, list);
  }
  return byWorker;
}

export function policyForWeek(
  rows: Revision[] | undefined,
  date: string,
): WorkerOvertimePolicy | undefined {
  const start = sundayOf(date);
  const row = rows?.filter((r) => r.effectiveFrom <= start).at(-1);
  return row && { mode: row.mode, weeklyMinutes: row.weeklyMinutes };
}
