import { and, eq, gte, lte, inArray } from "drizzle-orm";
import { workPolicyReviews } from "../../../drizzle/schema";
import { operationalDate } from "../../../shared/operational-day";
import { getShiftBreakHistory } from "../../../shared/shift-break-history";
import {
  hasOperationalPunch,
  isOperationalPeriod,
} from "../../../shared/shifts";
import type {
  ShiftDayView,
  ShiftOperationalBalance,
  ShiftsBoardView,
  ShiftWeekView,
} from "../../../shared/shifts";
import type { WorkerOvertimePolicy } from "../../../shared/worker-duty";
import { countedDifference } from "../../../shared/work-policy";
import { getDb } from "../../shared/db";
import {
  creditedPeriodMinutes,
  settlementDay,
  settleWeek,
} from "../overtime/malqa-week";
import type { PolicyDayEvaluation } from "../policies/policy-evaluation";
import { shiftBounds } from "./shift-attendance.rules";

type Reviews = Parameters<typeof creditedPeriodMinutes>[3];
type Evaluations = ReadonlyMap<string, PolicyDayEvaluation>;
const hasReviewableBreak = (d: PolicyDayEvaluation) =>
  d.result.issues.some(
    (i) =>
      i.kind === "break_excess" ||
      i.kind === "break_second" ||
      i.kind === "break_unplanned",
  );

/** One optional read per page. Never reload schedules, absence history or attendance here. */
export async function readShiftBreakCredits(
  ids: number[],
  evaluations: ReadonlyMap<number, Evaluations>,
  from: string,
  to: string,
): Promise<Reviews> {
  const workers = ids.filter((id) =>
    Array.from(evaluations.get(id)?.values() ?? []).some(hasReviewableBreak),
  );
  if (!workers.length) return [];
  const db = await getDb();
  if (!db) throw new Error("Database unavailable");
  const { workerId, workDate, periodId, kind, issueHash, status, resolution } =
    workPolicyReviews;
  return db
    .select({ workerId, workDate, periodId, kind, issueHash })
    .from(workPolicyReviews)
    .where(
      and(
        inArray(workerId, workers),
        gte(workDate, from),
        lte(workDate, to),
        eq(status, "resolved"),
        eq(resolution, "excused"),
        inArray(kind, ["break_excess", "break_second", "break_unplanned"]),
      ),
    );
}

type WeekInput = {
  workerId: number;
  policy: WorkerOvertimePolicy;
  days: ShiftDayView[];
  compensation: ReadonlySet<string>;
  evaluations?: Evaluations;
  reviews?: Reviews;
  sources: ShiftsBoardView["sources"];
  now: number;
};

// Use the whole authorized week, before narrowing the visible cells by site.
// A single movement covers the scheduled work date, never a second copy of a
// period. No operational value is passed to settlement or stored as attendance.
function operationalBalance(
  { days, compensation, evaluations, sources, now, policy }: WeekInput,
  today: string,
): ShiftOperationalBalance {
  let attendedDays = 0,
    scheduledDays = 0,
    reviewDays = 0;
  let remainingScheduledMinutes = 0;
  let provisional = false;
  let partial =
    days.length !== 7 ||
    sources.biometric !== "ready" ||
    !!sources.policyUnavailable;
  const entries: Parameters<typeof settleWeek>[0] = [];
  for (const day of days) {
    const d = evaluations?.get(day.date);
    const comp = compensation.has(day.date);
    const calendar = d && settlementDay(d, true, comp, false);
    if (comp || calendar?.leave || (!d && day.kind === "leave")) {
      if (day.date <= today) {
        if (!calendar?.card) partial = true;
        else entries.push({ ...calendar, comp, worked: 0 });
      }
      continue;
    }
    if (day.kind !== "work" || calendar?.rest) continue;
    const periods = day.periods.filter(isOperationalPeriod);
    if (!periods.length) continue;
    if (periods.some(p => p.status === "planned")) provisional = true;
    scheduledDays++;
    const started = day.date <= today;
    const punched =
      started &&
      (sources.biometric === "ready" || sources.biometric === "partial") &&
      hasOperationalPunch(day, now);
    let minutes = 0;
    for (const p of periods) {
      const { start, end } = shiftBounds(day.date, p);
      const span = (end - start) / 60_000;
      minutes += span;
      if (!punched && end > now) remainingScheduledMinutes += span;
    }
    if (!started) continue;
    if (
      !d ||
      day.biometricLinked === false ||
      (calendar?.partial && !calendar.card)
    )
      partial = true;
    if (!punched) continue;
    attendedDays++;
    entries.push({
      card: calendar?.card ?? 0,
      partial: calendar?.partial,
      worked: minutes,
    });
    if (
      day.unmatchedPunches ||
      d?.result.unmatchedPunches ||
      d?.officialAbsent ||
      d?.result.missingAttendance ||
      periods.some(
        ({ attendance: a }) =>
          a.status === "needs_review" ||
          a.status === "incomplete" ||
          a.status === "not_recorded" ||
          a.status === "unavailable",
      )
    )
      reviewDays++;
  }
  const total = settleWeek(entries, 0, policy.weeklyMinutes);
  return {
    attendedDays,
    scheduledDays,
    ...(provisional && { provisional: true }),
    creditedMinutes: total.total,
    remainingMinutes: total.deficit,
    remainingScheduledMinutes,
    reviewDays,
    partial,
  };
}

/** Weekly progress is informational. Only closed attendance contributes to settlements.
 * During a shift the board includes elapsed time up to the planned end as a live estimate. */
export function shiftWeek(input: WeekInput): ShiftWeekView {
  const {
    workerId,
    policy,
    days,
    compensation,
    evaluations,
    reviews,
    sources,
    now,
  } = input;
  const { mode, weeklyMinutes: targetMinutes } = policy;
  const today = operationalDate(now);
  const planned: Parameters<typeof settleWeek>[0] = [],
    observed: Parameters<typeof settleWeek>[0] = [];
  let incomplete = days.length !== 7,
    known = false,
    late = 0,
    completePlan = true;
  for (const day of days) {
    const d = evaluations?.get(day.date);
    const comp = compensation.has(day.date);
    const { rest, leave, partial, card } = d
      ? settlementDay(d, true, comp, false)
      : {
          rest: day.kind === "weekly_rest",
          leave: day.kind === "leave",
          partial: false,
          card: 0,
        };
    const scheduled = day.periods.reduce((sum, p) => {
      const evaluated = d?.result.periods.find((q) => q.id === p.id);
      if (evaluated?.excluded || p.attendance.isTakeoverBackup) return sum;
      const { start, end } = shiftBounds(day.date, p);
      return sum + (end - start) / 60000;
    }, 0);
    planned.push({ card, comp, rest, leave, partial, worked: scheduled });
    if (!d || ((leave || comp || partial) && !card)) {
      incomplete = true;
      completePlan = false;
      continue;
    }
    if (day.date > today) continue;
    if (d.result.issues.some((i) => i.code === "official_absence_conflict")) {
      incomplete = true;
      continue;
    }
    if (
      d.result.missingAttendance ||
      d.result.unmatchedPunches ||
      (!reviews && hasReviewableBreak(d))
    )
      incomplete = true;
    let worked = 0,
      open = false;
    if (!d.officialAbsent && !rest && !leave && !comp) {
      for (const p of d.result.periods) {
        if (p.excluded || p.isTakeoverBackup) continue;
        const { start, end } = shiftBounds(day.date, p);
        // Preserve known minutes from a valid manual record during a source
        // outage, but never turn that subtotal into a final weekly balance.
        if (
          now >= start &&
          (d.input.biometricComplete === false ||
            d.input.attendanceAvailable === false ||
            p.status === "needs_review" ||
            p.status === "incomplete")
        )
          incomplete = true;
        if (
          p.status === "active" &&
          p.checkInUtc &&
          !p.checkOutUtc &&
          now < end
        ) {
          open = true;
          const arrived = Date.parse(p.checkInUtc);
          const history = getShiftBreakHistory(day, sources, now);
          if (history?.status === "incomplete") incomplete = true;
          const grace =
            d.input.rules?.breakGraceMinutes ??
            d.policy.rules.breakGraceMinutes;
          const excess =
            history?.entries.reduce((sum, b) => {
              if (b.periodId !== p.id) return sum;
              // A second or unplanned break has no grace allowance of its own.
              return (
                sum +
                (b.allowedMinutes === 0
                  ? b.excessMinutes
                  : countedDifference(b.excessMinutes, grace))
              );
            }, 0) ?? 0;
          worked += Math.max(
            0,
            Math.floor((now - Math.max(arrived, start)) / 60000 - excess),
          );
          late += Math.max(0, Math.floor((arrived - start) / 60000));
          known = true;
        } else if (p.actualMinutes !== null && p.checkInUtc && p.checkOutUtc) {
          worked += creditedPeriodMinutes(workerId, d, p, reviews ?? []);
          late += p.lateMinutes ?? 0;
          known = true;
        } else if (
          now >= start &&
          p.status !== "scheduled" &&
          !d.result.cancelEveningPeriodIds.includes(p.id)
        ) {
          incomplete = true;
        }
      }
    }
    if (comp || leave || d.officialAbsent) known = true;
    if (partial && !worked && !open) incomplete = true;
    observed.push({
      card,
      comp,
      rest,
      leave,
      partial: partial && worked > 0 && !open && !d.result.missingAttendance,
      worked,
    });
  }
  const estimated = settleWeek(planned, 0, targetMinutes);
  const total = settleWeek(observed, 0, targetMinutes);
  const unavailable = incomplete && !known;
  const balanced = mode === "weekly" && !incomplete;
  return {
    mode,
    targetMinutes,
    ...(mode === "weekly" && { operational: operationalBalance(input, today) }),
    plannedMinutes: estimated.attendance,
    plannedExtraMinutes:
      mode === "weekly" && completePlan ? estimated.extra : null,
    creditedMinutes: unavailable ? null : total.total,
    actualMinutes: unavailable ? null : total.attendance,
    leaveMinutes: unavailable ? null : total.leave,
    compensationMinutes: unavailable ? null : total.compensation,
    remainingMinutes: balanced ? total.deficit : null,
    extraMinutes: balanced ? total.extra : null,
    lateMinutes: unavailable ? null : Math.floor(late),
    status: unavailable
      ? "unavailable"
      : incomplete
        ? "partial"
        : days[6].date < today
          ? "closed"
          : "live",
    asOfUtc: new Date(now).toISOString(),
  };
}
