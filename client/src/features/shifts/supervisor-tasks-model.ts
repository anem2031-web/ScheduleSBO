import { localizedName } from "@/lib/localized-data";
import type { Language } from "@/lib/i18n";
import type { inferRouterOutputs } from "@trpc/server";
import type { AppRouter } from "../../../../server/routers";
import type { OvertimeRow } from "@/components/overtime/overtime-model";
import { permits } from "@shared/access-control";
import { operationalDate } from "@shared/operational-day";
import { sundayOf, addCalendarDays } from "@shared/weekly-schedule";

type Policies = inferRouterOutputs<AppRouter>["policies"];
export type Explanation = Policies["reviews"]["items"][number];
export type RestMove = Policies["rest"]["list"]["items"][number];

type TaskBase = {
  key: string;
  workerId: number;
  name: string;
  employeeId: string;
  workDate: string;
  dates: string[];
};
export type SupervisorTask = TaskBase &
  (
    | { type: "explain"; row: Explanation }
    | { type: "rest"; row: RestMove }
    | { type: "overtime"; rows: OvertimeRow[] }
  );

export function taskSources(
  enabled: boolean,
  user?: { role: string; permissions?: readonly string[] | null } | null,
) {
  const can = (permission: string) =>
    Boolean(
      enabled &&
      user?.role === "supervisor" &&
      permits(user.permissions ?? [], permission),
    );
  const reviews = can("schedule:read") || can("attendance:read");
  const rest = reviews && can("schedule:update");
  const overtime =
    can("overtime:read") && (can("overtime:create") || can("overtime:review"));
  return { reviews, rest, overtime, active: reviews || overtime };
}

export function taskWindow(date = operationalDate()) {
  const week = sundayOf(date);
  return {
    fromDate: addCalendarDays(week, -21),
    toDate: addCalendarDays(week, 13),
  };
}

export function tasksInWeek(items: SupervisorTask[], date: string) {
  const from = sundayOf(date);
  const to = addCalendarDays(from, 6);
  // A rest transfer can affect either week, but is still one decision.
  return items.filter(item => item.dates.some(day => day >= from && day <= to));
}

function worker({
  workerId,
  name, nameEn, nameUr,
  employeeId,
}: Pick<TaskBase, "workerId" | "name" | "employeeId"> & { nameEn?: string | null; nameUr?: string | null }, language: Language) {
  return { workerId, name: localizedName({ nameAr: name, nameEn, nameUr }, language), employeeId };
}

export function buildTasks(
  reviews:
    Pick<Policies["reviews"], "items" | "ready" | "canExplain"> | undefined,
  rest: Pick<Policies["rest"]["list"], "items" | "ready"> | undefined,
  overtime: OvertimeRow[],
  corrections: readonly { assignmentId: number | null; status: string }[] = [],
  language: Language = "ar",
) {
  const tasks = new Map<string, SupervisorTask>();
  const pending = new Set(
    corrections
      .filter((row) => row.status === "pending")
      .map((row) => row.assignmentId),
  );
  if (reviews?.ready && reviews.canExplain)
    for (const row of reviews.items) {
      if (row.status !== "awaiting_explanation") continue;
      if (row.makeup && pending.has(row.makeup.id)) continue;
      const key = "explain:" + row.id;
      tasks.set(key, {
        type: "explain",
        key,
        row,
        ...worker(row, language),
        workDate: row.workDate,
        dates: [row.workDate],
      });
    }
  if (rest?.ready)
    for (const row of rest.items) {
      if (
        row.stage !== "supervisor" ||
        !row.canReview ||
        row.status !== "pending"
      )
        continue;
      const key = "rest:" + row.id;
      tasks.set(key, {
        type: "rest",
        key,
        row,
        ...worker(row, language),
        workDate: row.originalDate,
        dates: [row.originalDate, row.replacementDate],
      });
    }
  for (const row of overtime) {
    if (
      row.status !== "pending" ||
      row.reviewStatus !== "pending" ||
      !(row.canReview || row.canSubmit)
    )
      continue;
    if (
      row.id === null &&
      (!row.assignmentId || (!row.attendanceId && !row.settlementPart))
    )
      continue;
    // Weekly candidates present several choices for the same balance.
    // Existing requests and rest-day work remain individual decisions.
    const key =
      row.id === null && row.settlementPart === "weekly"
        ? "weekly:" + row.workerId + ":" + sundayOf(row.workDate)
        : "overtime:" + row.key;
    const existing = tasks.get(key);
    if (existing?.type === "overtime") {
      if (!existing.rows.some((choice) => choice.key === row.key))
        existing.rows.push(row);
      if (!existing.dates.includes(row.workDate))
        existing.dates.push(row.workDate);
    } else {
      tasks.set(key, {
        type: "overtime",
        key,
        rows: [row],
        ...worker(row, language),
        workDate: row.workDate,
        dates: [row.workDate],
      });
    }
  }
  const items = [...tasks.values()].sort(
    (a, b) =>
      b.workDate.localeCompare(a.workDate) ||
      a.employeeId.localeCompare(b.employeeId) ||
      a.key.localeCompare(b.key),
  );
  const workerIds = new Set(items.map((task) => task.workerId));
  const dates = new Set(
    items.flatMap((task) =>
      task.dates.map((date) => task.workerId + ":" + date),
    ),
  );
  return {
    items,
    workerIds,
    hasDay: (workerId: number, date: string) =>
      dates.has(workerId + ":" + date),
  };
}
