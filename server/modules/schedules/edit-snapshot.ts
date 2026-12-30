import {
  and,
  eq,
  getTableColumns,
  gte,
  inArray,
  isNull,
  lte,
  ne,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import type { MySqlTable } from "drizzle-orm/mysql-core";
import {
  branches,
  locations,
  departments,
  jobTitles,
  branchLocations,
  locationDepartments,
  workerScheduleSettings,
  workerInactivity,
  workerCalendar,
  dayTypes,
  shiftTemplates,
  workBreakDays,
  workBreakPolicies,
  workerPolicyHours,
  workerOvertimePolicies,
  workPolicyRestMoves,
  users,
  requests,
  supervisorAssignments,
} from "../../../drizzle/schema";
import { breakSlots } from "../../../shared/paid-breaks";
import { breakBook } from "../policies/break-plans";
import {
  isPolicySchemaMissing,
  type PolicyClient,
} from "../policies/policy-storage";
import { type StopInterval } from "../workers/inactivity";
import {
  calendarOnOrAfter,
  calendarOnOrBefore,
} from "../../shared/calendar-date-sql";

/** Pack independent read-only sets in one statement on the transaction's
 * connection. Each subquery is independent: no cross product or group_concat
 * truncation. Locks and all writes stay in the normal roster transaction. */
function rows<T extends MySqlTable>(table: T, where?: SQL) {
  const columns = Object.entries(getTableColumns(table));
  const fields = sql.join(
    columns.map(([, column]) => sql`${column}`),
    sql`, `,
  );
  const filter = where ? sql`where ${where}` : sql.empty();
  return sql`(select json_arrayagg(json_array(${fields})) from ${table} ${filter})`.mapWith(
    (value: unknown): T["$inferSelect"][] => {
      const list: unknown =
        typeof value === "string" ? JSON.parse(value) : value;
      if (!Array.isArray(list)) throw new Error("Invalid schedule read");
      return list.map((values) => {
        if (!Array.isArray(values) || values.length !== columns.length)
          throw new Error("Incomplete schedule read");
        return Object.fromEntries(
          columns.map(([name, column], i) => {
            const v = values[i];
            return [
              name,
              v == null || column.dataType === "json"
                ? v
                : column.mapFromDriverValue(v),
            ];
          }),
        ) as T["$inferSelect"];
      });
    },
  );
}

export async function readEditSnapshot(
  tx: PolicyClient,
  ownerId: number,
  people: { id: number; departmentId: number | null }[],
  first: string,
  last: string,
  starts: string[],
) {
  const ids = people.map((p) => p.id);
  try {
    const [result] = await tx
      .select({
        role: users.role,
        centers: rows(branches),
        locations: rows(locations),
        departments: rows(departments),
        jobTitles: rows(jobTitles),
        branchLocations: rows(branchLocations),
        locationDepartments: rows(locationDepartments),
        settings: rows(
          workerScheduleSettings,
          inArray(workerScheduleSettings.workerId, ids),
        ),
        stops: rows(
          workerInactivity,
          and(
            inArray(workerInactivity.workerId, ids),
            lte(workerInactivity.stoppedOn, last),
            or(
              isNull(workerInactivity.resumedOn),
              gte(workerInactivity.resumedOn, first),
            ),
          ),
        ),
        calendar: rows(
          workerCalendar,
          and(
            inArray(workerCalendar.workerId, ids),
            calendarOnOrAfter(workerCalendar.date, first),
            calendarOnOrBefore(workerCalendar.date, last),
          ),
        ),
        dayTypes: rows(dayTypes),
        templates: rows(
          shiftTemplates,
          and(
            eq(shiftTemplates.isActive, true),
            inArray(sql`left(${shiftTemplates.startTime}, 5)`, [
              ...new Set(starts),
            ]),
          ),
        ),
        relatedLinks: rows(
          supervisorAssignments,
          and(
            inArray(supervisorAssignments.workerId, ids),
            calendarOnOrBefore(supervisorAssignments.effectiveFrom, last),
            or(
              isNull(supervisorAssignments.effectiveTo),
              calendarOnOrAfter(supervisorAssignments.effectiveTo, first),
            ),
          ),
        ),
        rules: rows(
          workBreakPolicies,
          and(
            lte(workBreakPolicies.effectiveFrom, last),
            or(
              ne(workBreakPolicies.scope, "worker"),
              inArray(workBreakPolicies.targetId, ids),
            ),
          ),
        ),
        breaks: rows(
          workBreakDays,
          and(
            inArray(workBreakDays.workerId, ids),
            gte(workBreakDays.workDate, first),
            lte(workBreakDays.workDate, last),
          ),
        ),
        hours: rows(
          workerPolicyHours,
          and(
            inArray(workerPolicyHours.workerId, ids),
            lte(workerPolicyHours.effectiveFrom, last),
          ),
        ),
        overtime: rows(
          workerOvertimePolicies,
          and(
            inArray(workerOvertimePolicies.workerId, ids),
            lte(workerOvertimePolicies.effectiveFrom, last),
          ),
        ),
        moves: rows(
          workPolicyRestMoves,
          and(
            inArray(workPolicyRestMoves.workerId, ids),
            eq(workPolicyRestMoves.status, "approved"),
            gte(workPolicyRestMoves.replacementDate, first),
            lte(workPolicyRestMoves.replacementDate, last),
          ),
        ),
        hasApprovals: sql<number>`exists(select 1 from ${requests} where ${and(
          inArray(requests.workerId, ids),
          eq(requests.status, "approved"),
          calendarOnOrAfter(requests.startDate, first),
          calendarOnOrBefore(requests.startDate, last),
        )})`.mapWith(Number),
      })
      .from(users)
      .where(and(eq(users.id, ownerId), eq(users.isActive, true)));
    if (!result) return undefined;
    const stops = new Map<number, StopInterval[]>();
    for (const row of result.stops ?? []) {
      const group = stops.get(row.workerId) ?? [];
      group.push(row);
      stops.set(row.workerId, group);
    }
    const settings = result.settings ?? [];
    const centers = result.centers ?? [];
    const types = new Map((result.dayTypes ?? []).map((t) => [t.id, t]));
    const calendar = (result.calendar ?? []).flatMap((entry) => {
      const t = types.get(entry.dayTypeId);
      return t ? [{ entry, code: t.code, label: t.nameAr }] : [];
    });
    const profiles = people.map((p) => {
      const branch = settings.find((r) => r.workerId === p.id)?.branch;
      return {
        workerId: p.id,
        departmentId: p.departmentId,
        centerId: centers.find((c) =>
          [String(c.id), c.code, c.nameAr].includes(branch ?? ""),
        )?.id,
      };
    });
    const book = breakBook(
      (result.rules ?? []).map((r) => ({
        ...r,
        slots: breakSlots.nullable().parse(r.slots),
      })),
      result.breaks ?? [],
      profiles,
    );
    const order = (
      a: { id: number; effectiveFrom: string },
      b: { id: number; effectiveFrom: string },
    ) => a.effectiveFrom.localeCompare(b.effectiveFrom) || a.id - b.id;
    return {
      owner: { role: result.role },
      stops,
      settings,
      calendar,
      book,
      templates: result.templates ?? [],
      relatedLinks: result.relatedLinks ?? [],
      catalog: [
        centers,
        result.locations ?? [],
        result.departments ?? [],
        result.jobTitles ?? [],
        result.branchLocations ?? [],
        result.locationDepartments ?? [],
      ] as const,
      history: {
        hours: (result.hours ?? []).sort(order),
        overtime: (result.overtime ?? []).sort(order),
        moves: result.moves ?? [],
      },
      hasApprovals: result.hasApprovals !== 0,
    };
  } catch (error) {
    // Older schemas must go through the original migration-aware readers.
    if (isPolicySchemaMissing(error)) return undefined;
    throw error;
  }
}
