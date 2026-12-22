import { LEGACY_WEEKLY_MINUTES } from "../../../shared/worker-duty";
import { addCalendarDays, sundayOf } from "../../../shared/weekly-schedule";
import { operationalDate } from "../../../shared/operational-day";
import { and, eq, inArray, gte, lte } from "drizzle-orm";
import {
  branches,
  overtimes,
  workPolicyRestMoves,
  workPolicyReviews,
  overtimeReasons,
} from "../../../drizzle/schema";
import { getDb } from "../../shared/db";
import {
  evaluateWorkersForRange,
  type PolicyDayEvaluation,
} from "../policies/policy-evaluation";
import { calculatePolicyDay } from "../policies/policy-engine";
import {
  policyContentHash,
  reviewEvidenceHash,
} from "../policies/policy-storage";

export const isMalqa = (name?: string | null) =>
  /(?:^|\s)(?:الملقا|الملقى|malqa|almalqa)(?:$|\s)/i.test(name?.trim() ?? "");
type ReviewedBreak = Pick<
  typeof workPolicyReviews.$inferSelect,
  "workerId" | "workDate" | "periodId" | "kind" | "issueHash"
>;

/** Share the authoritative break credits with the read-only Shifts progress view. */
export function creditedPeriodMinutes(
  worker: number,
  d: PolicyDayEvaluation,
  p: PolicyDayEvaluation["result"]["periods"][number],
  reviews: readonly ReviewedBreak[],
) {
  if (p.actualMinutes === null) return 0;
  let paid = p.paidBreakMinutes ?? 0;
  for (const issue of d.result.issues) {
    if (
      issue.periodId !== p.id ||
      !["break_second", "break_unplanned", "break_excess"].includes(issue.kind)
    )
      continue;
    if (
      reviews.some(
        (r) =>
          r.workerId === worker &&
          r.workDate === d.input.workDate &&
          r.periodId === p.id &&
          r.kind === issue.kind &&
          r.issueHash === reviewEvidenceHash([issue], d.policy.id, p),
      )
    )
      paid += issue.minutes;
  }
  return Math.floor(p.actualMinutes + paid);
}

export function settlementDay(
  d: PolicyDayEvaluation,
  hasPolicy: boolean,
  comp: boolean,
  covered: boolean,
) {
  const paidDay = ["SICK_LEAVE", "ANNUAL_LEAVE"].includes(
    d.ledger?.calendar ?? "",
  );
  const rest =
    !!d.input.restDay || covered || comp || !!(d.ledger?.usualRest && paidDay);
  const partial = !!d.ledger?.partialSick;
  const leave = !partial && paidDay;
  const card =
    (hasPolicy ? d.ledger?.cardMinutes : undefined) ??
    d.input.baseRequiredMinutes ??
    0;
  return { rest, leave, partial, card };
}

type Day = {
  card: number;
  worked: number;
  closure?: number;
  leave?: boolean;
  partial?: boolean;
  comp?: boolean;
  rest?: boolean;
};
export function settleWeek(
  days: Day[],
  daily: number,
  target = LEGACY_WEEKLY_MINUTES,
) {
  let attendance = 0,
    closure = 0,
    leave = 0,
    compensation = 0;
  for (const d of days) {
    if (d.comp) {
      compensation += d.card;
      continue;
    }
    if (d.rest) continue;
    if (d.leave) {
      leave += d.card;
      continue;
    }
    attendance += d.worked;
    if (!d.partial) closure += d.closure ?? 0;
    if (d.partial) leave += Math.max(0, d.card - d.worked);
  }
  const total = attendance + leave + compensation - daily;
  const exempt = days.filter((d) => d.leave && !d.rest && !d.comp).length === 6;
  return {
    target,
    attendance,
    leave,
    compensation,
    daily,
    total,
    exempt,
    extra: exempt ? 0 : Math.max(0, total - target),
    // A closure can excuse a shortfall but cannot create overtime.
    deficit: exempt ? 0 : Math.max(0, target - total - closure),
  };
}
export type WeekSummary = ReturnType<typeof settleWeek> & {
  start: string;
  closed: boolean;
  blocked: boolean;
  remaining: number;
  reserved: number;
};
export type WeeklyEvidence = {
  part: "weekly" | "independent" | "covered";
  limit: number;
  fingerprint: string;
  summary: WeekSummary;
};
export async function weeklyEvaluations(
  ids: number[],
  from: string,
  to: string,
  ignoreId?: number,
) {
  const first = sundayOf(from),
    last = addCalendarDays(sundayOf(to), 6);
  const evaluations = await evaluateWorkersForRange(ids, first, last);
  const evidence = new Map<number, WeeklyEvidence>();
  const summaries = new Map<string, WeekSummary>();
  const output = { evaluations, evidence, summaries };
  if (
    !evaluations ||
    !Array.from(evaluations.values()).some((days) =>
      Array.from(days.values()).some((d) => d.ledger),
    )
  )
    return output;
  const db = await getDb();
  if (!db) throw new Error("Database unavailable");
  const centers = (await db.select().from(branches)).filter(
    (c) => isMalqa(c.nameAr) || isMalqa(c.nameEn) || isMalqa(c.code),
  );
  const matches = (v: string | null) =>
    isMalqa(v) ||
    centers.some((c) =>
      [String(c.id), c.code, c.nameAr, c.nameEn].some((n) => !!n && n === v),
    );
  const [reviews, moves, requests] = await Promise.all([
    db
      .select()
      .from(workPolicyReviews)
      .where(
        and(
          inArray(workPolicyReviews.workerId, ids),
          eq(workPolicyReviews.status, "resolved"),
          eq(workPolicyReviews.resolution, "excused"),
          gte(workPolicyReviews.workDate, first),
          lte(workPolicyReviews.workDate, last),
        ),
      ),
    db
      .select()
      .from(workPolicyRestMoves)
      .where(
        and(
          inArray(workPolicyRestMoves.workerId, ids),
          eq(workPolicyRestMoves.status, "approved"),
          lte(workPolicyRestMoves.originalDate, last),
          gte(workPolicyRestMoves.replacementDate, first),
        ),
      ),
    db
      .select({ row: overtimes, code: overtimeReasons.code })
      .from(overtimes)
      .leftJoin(overtimeReasons, eq(overtimeReasons.id, overtimes.reasonId))
      .where(
        and(
          inArray(overtimes.workerId, ids),
          eq(overtimes.overtimeKind, "actual"),
          gte(overtimes.overtimeDate, new Date(first)),
          lte(overtimes.overtimeDate, new Date(last)),
        ),
      ),
  ]);
  const today = operationalDate();
  for (const [worker, days] of evaluations) {
    for (let start = first; start <= last; start = addCalendarDays(start, 7)) {
      const dates = Array.from({ length: 7 }, (_, i) =>
        addCalendarDays(start, i),
      );
      const week = dates
        .map((d) => days.get(d))
        .filter((v): v is PolicyDayEvaluation => !!v);
      const policy = week[0]?.ledger?.overtime;
      const dailyOnly = policy?.mode === "daily";
      const local = (d: PolicyDayEvaluation, id: number) => {
        if (policy) return !dailyOnly;
        const center = d.ledger?.centers.get(id);
        return center == null
          ? matches(d.ledger?.branch ?? null)
          : centers.some((c) => c.id === center);
      };
      if (
        !policy &&
        !week.some(
          (d) =>
            d.result.periods.length ||
            d.input.fullDayLeave ||
            d.ledger?.partialSick ||
            compensatedDate(d.input.workDate),
        )
      )
        continue;
      function compensatedDate(date: string) {
        return moves.some(
          (m) =>
            m.workerId === worker &&
            m.replacementDate === date &&
            m.history.some((e) => e.compensation === true),
        );
      }
      if (
        !policy &&
        !week.some(
          (d) =>
            matches(d.ledger?.branch ?? null) ||
            d.result.periods.some((p) => local(d, p.id)),
        )
      )
        continue;
      const compensations = moves.filter(
        (m) =>
          m.workerId === worker &&
          m.history.some((e) => e.compensation === true),
      );
      const entries: Day[] = [];
      const periods = new Map<
        number,
        { part: WeeklyEvidence["part"] | "daily"; minutes: number }
      >();
      let blocked = week.length !== 7;
      for (const d of week) {
        const date = d.input.workDate;
        const comp = compensations.some((m) => m.replacementDate === date);
        const covered = compensations.some((m) => m.originalDate === date);
        const { rest, leave, partial, card } = settlementDay(
          d,
          !!policy,
          comp,
          covered,
        );
        const conflict = d.result.issues.some(
          (i) => i.code === "official_absence_conflict",
        );
        if (leave && d.input.periods.length && !conflict) {
          d.result = calculatePolicyDay({
            ...d.input,
            fullDayLeave: false,
            restDay: rest || leave,
          });
        }
        let worked = 0;
        if (
          conflict ||
          d.input.periods.some(p => p.approvedSchedule === false) ||
          d.result.missingAttendance ||
          d.result.issues.some((i) => i.kind === "missing_punch") ||
          ((leave || partial || comp) && !card)
        )
          blocked = true;
        for (const p of d.result.periods) {
          const minutes = creditedPeriodMinutes(worker, d, p, reviews);
          const part = covered
            ? "covered"
            : rest || leave
              ? "independent"
              : local(d, p.id)
                ? "weekly"
                : "daily";
          periods.set(p.id, { part, minutes });
          if (!p.excluded && !p.isTakeoverBackup) worked += minutes;
        }
        if (partial && !worked) blocked = true;
        const closure = d.result.periods.reduce((sum,p)=>sum+(p.closureMinutes??0),0);
        entries.push({ card, worked, leave, partial, comp, rest, ...(closure ? {closure}: {}) });
      }
      let daily = 0,
        reserved = 0;
      for (const { row, code } of requests) {
        if (
          row.workerId !== worker ||
          row.id === ignoreId ||
          row.status === "rejected" ||
          code === "WORKED_BREAK"
        )
          continue;
        const p = periods.get(row.assignmentId ?? -1);
        if (!p) continue;
        const minutes = Math.round(Number(row.hours) * 60);
        if (p.part === "daily") {
          if (row.status === "pending") blocked = true;
          else if (["approved", "paid"].includes(row.status)) daily += minutes;
        } else if (p.part === "weekly") reserved += minutes;
      }
      const totals = settleWeek(entries, daily, policy?.weeklyMinutes);
      if (reserved > totals.extra || daily > totals.attendance) blocked = true;
      const summary = {
        ...totals,
        start,
        reserved,
        closed: dates[6] < today,
        blocked,
        remaining: Math.max(0, totals.extra - reserved),
      };
      if (!dailyOnly) summaries.set(worker + ":" + start, summary);
      const fingerprint = policyContentHash({
        worker,
        start,
        // A closure excuses a deficit only. It does not alter earned OT.
        entries: entries.map(({closure: _closure,...entry})=>entry),
        ...(policy && { policy }),
        daily,
        periods: [...periods].sort(([a], [b]) => a - b),
      });
      for (const [id, p] of periods) {
        if (p.part === "daily") continue;
        const limit =
          p.part === "weekly"
            ? summary.closed && !blocked
              ? Math.min(summary.remaining, p.minutes)
              : 0
            : p.part === "covered"
              ? 0
              : p.minutes;
        evidence.set(id, {
          part: p.part,
          limit,
          fingerprint:
            p.part === "weekly"
              ? fingerprint
              : policyContentHash({ id, part: p.part, minutes: p.minutes }),
          summary,
        });
      }
    }
  }
  return output;
}
