import { weeklyPlan } from "../../../shared/weekly-planning";
import { visibleDuring, readStops, isStopped } from "../workers/inactivity";
import { readBreakBook } from "../policies/break-plans";
import { TRPCError } from "@trpc/server";
import {
  and,
  count,
  eq,
  gte,
  inArray,
  isNull,
  lte,
  ne,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import {
  branches,
  branchLocations,
  dayTypes,
  departments,
  jobTitles,
  locationDepartments,
  locations,
  requests,
  schedulePeriods,
  shiftAssignments,
  supervisorAssignments,
  translations,
  users,
  workerCalendar,
  workers,
  workerScheduleSettings,
} from "../../../drizzle/schema";
import {
  addCalendarDays,
  isCalendarDate,
  sundayOf,
} from "../../../shared/weekly-schedule";
import { getDb } from "../../shared/db";
import * as rbac from "../../shared/rbac";
import {
  approvedAbsencesForWorkers,
  type ApprovedAbsence,
} from "../leaves/approved-absence";
import {
  authorizedDestinations,
  centerMatches,
  destinationLabels,
  primaryDestination,
  resolveStoredDestination,
  type DestinationCatalog,
} from "./work-destination";
import { enrichAnnualLeaveCalendar } from "../leaves/annual-leave-display";
import { alias } from "drizzle-orm/mysql-core";
import {
  getWorkerSettingsByDate,
  getPolicyForDate,
} from "../policies/policy-storage";
import { operationalDate } from "../../../shared/operational-day";
import { directRestSwap, temporaryPunchEdit } from "./punch-edit-window";
import { deriveMorningTakeover } from "../../../shared/work-policy";
import { policyCalendarRest } from "../../../shared/policy-scheduling";
import { SHIFTS_PAGE_SIZE } from "../../../shared/shifts";
import { rosterLabels } from "../shifts/roster-labels";
import { shiftRosterOrder, type RosterLanguage } from "./shift-roster-order";

type Actor = Pick<
  rbac.AuthorizedUser,
  "id" | "role" | "permissions" | "accessScope"
>;
type CostCenter = Pick<typeof branches.$inferSelect, "id" | "code" | "nameAr">;
export type WeeklyBoardPageInput = {
  sortLanguage?: RosterLanguage;
  displayLanguage?: RosterLanguage;
  center?: string;
  search?: string;
  offset?: number;
  limit?: number;
  workerIds?: number[];
  /** Optional operational-view filters, applied before pagination. */
  bulkPreview?: boolean;
  locationId?: number;
  departmentId?: number;
};
const blockingCodes = new Set([
  "EMERGENCY_LEAVE",
  "LEAVE",
  "ANNUAL_LEAVE",
  "SICK_LEAVE",
  "UNPAID_LEAVE",
  "REST",
  "REST_DAY",
  "WEEKLY_REST",
  "HOLIDAY",
  "PUBLIC_HOLIDAY",
]);
const date = (value: string) => new Date(`${value}T00:00:00Z`);
const dateString = (value: string | Date) =>
  typeof value === "string"
    ? value.slice(0, 10)
    : value.toISOString().slice(0, 10);
const centerKeys = (center: CostCenter) => [
  String(center.id),
  center.code,
  center.nameAr,
];
const centerLabel = (value: string | null, centers: CostCenter[]) =>
  centers.find((center) => centerKeys(center).includes(value ?? ""))?.nameAr ??
  value ??
  "مركز غير محدد";

export function normalizeWeeklyPage(input: WeeklyBoardPageInput = {}) {
  const offset = input.offset ?? 0,
    limit = input.limit ?? 32;
  if (
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 100
  )
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "اختر عددًا من 1 إلى 100 عامل في الصفحة ورقم بداية صالحًا",
    });
  const search = input.search?.trim() ?? "",
    center = input.center?.trim() ?? "";
  if (search.length > 100 || center.length > 255)
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "نص البحث أو اسم المركز أطول من المسموح",
    });
  if (
    input.workerIds !== undefined &&
    (!Array.isArray(input.workerIds) ||
      input.workerIds.length > 100 ||
      input.workerIds.some((id) => !Number.isSafeInteger(id) || id < 1))
  )
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "حدد حتى 100 رقم عامل صالح",
    });
  for (const id of [input.locationId, input.departmentId])
    if (id !== undefined && (!Number.isSafeInteger(id) || id < 1))
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "اختر موقعًا وقسمًا صالحين",
      });
  return {
    offset,
    limit,
    search,
    center,
    ...(input.workerIds === undefined
      ? {}
      : { workerIds: Array.from(new Set(input.workerIds)) }),
    ...(input.locationId === undefined ? {} : { locationId: input.locationId }),
    ...(input.departmentId === undefined
      ? {}
      : { departmentId: input.departmentId }),
  };
}

/** The very same SQL scope is applied to counts, pages and metadata, before any weekly data is read. */
export function weeklyWorkerScopeCondition(
  actor: Actor,
  centers: CostCenter[],
  weekStart: string,
  weekEnd: string,
) {
  // Workers on leave stay visible so their V day counters can be followed across weeks.
  const clauses: SQL[] = [
    visibleDuring(weekStart,weekEnd),
  ];
  if (actor.role !== "admin" && actor.accessScope != null) {
    const allowed = centers
      .filter((center) => actor.accessScope!.costCenterIds.includes(center.id))
      .flatMap(centerKeys);
    if (!allowed.length) clauses.push(sql`1 = 0`);
    else if (actor.role !== "supervisor")
      clauses.push(
        or(
          inArray(workerScheduleSettings.branch, allowed),
          sql`exists (select 1 from ${shiftAssignments} where ${shiftAssignments.workerId} = ${workers.id}
        and ${shiftAssignments.workDate} >= ${weekStart} and ${shiftAssignments.workDate} <= ${weekEnd}
        and ${shiftAssignments.status} in ('planned','confirmed','completed')
        and ${inArray(shiftAssignments.costCenterId, actor.accessScope!.costCenterIds)})`,
        )!,
      );
  }
  if (actor.role === "supervisor") {
    clauses.push(sql`exists (select 1 from ${supervisorAssignments}
      where ${supervisorAssignments.workerId} = ${workers.id}
      and ${supervisorAssignments.supervisorId} = ${actor.id}
      and ${supervisorAssignments.effectiveFrom} <= ${weekEnd}
      and (${supervisorAssignments.effectiveTo} is null or ${supervisorAssignments.effectiveTo} >= ${weekStart}))`);
  } else if (actor.role === "worker") {
    clauses.push(eq(workers.userId, actor.id));
  }
  return and(...clauses)!;
}

export function weeklyWorkerFilterCondition(
  input: Pick<
    WeeklyBoardPageInput,
    "center" | "search" | "workerIds" | "locationId" | "departmentId"
  >,
  centers: CostCenter[],
  weekStart?: string,
  weekEnd?: string,
  mode: "planning" | "export" | "operational" = "planning",
  includeLinkedCandidates = false,
) {
  const clauses: SQL[] = [];
  if (input.workerIds !== undefined)
    clauses.push(
      input.workerIds.length
        ? inArray(workers.id, input.workerIds)
        : sql`1 = 0`,
    );
  // A supervisor's already-linked workers remain candidates for their first shift
  // in the selected authorized center. The separate SQL scope still enforces links.
  if (
    mode === "operational" &&
    weekStart &&
    weekEnd &&
    (input.center || input.locationId || input.departmentId)
  ) {
    const center = centers.find((item) =>
      centerKeys(item).includes(input.center ?? ""),
    );
    const primaryCenter = !input.center
      ? undefined
      : center
        ? inArray(workerScheduleSettings.branch, centerKeys(center))
        : eq(workerScheduleSettings.branch, input.center);
    // Exactly mirror primaryDestination: explicit site, otherwise the single site
    // shared by the primary department and center. Legacy rows often have no site ID.
    const primaryCenterId = centers.length
      ? sql`case ${sql.join(
          centers.map(
            (item) =>
              sql`when ${inArray(workerScheduleSettings.branch, centerKeys(item))} then ${item.id}`,
          ),
          sql` `,
        )} else null end`
      : sql`null`;
    const siteName = "shifts_filter_site",
      departmentName = "shifts_filter_department",
      branchName = "shifts_filter_branch";
    const site = alias(locations, siteName),
      department = alias(locationDepartments, departmentName),
      branch = alias(branchLocations, branchName);
    const inferredSite = sql`(select case when count(*) = 1 then min(${site.id}) else null end from ${locations} as ${sql.identifier(siteName)}
      where exists (select 1 from ${locationDepartments} as ${sql.identifier(departmentName)} where ${department.locationId} = ${site.id} and ${department.departmentId} = ${workers.departmentId})
      and (${primaryCenterId} is null or exists (select 1 from ${branchLocations} as ${sql.identifier(branchName)} where ${branch.locationId} = ${site.id} and ${branch.branchId} = ${primaryCenterId})))`;
    const primaryLocation = sql`coalesce(${workers.locationId}, ${inferredSite})`;
    const primary = and(
      primaryCenter,
      input.locationId
        ? sql`${primaryLocation} = ${input.locationId}`
        : undefined,
      input.departmentId
        ? eq(workers.departmentId, input.departmentId)
        : undefined,
    );
    const destination = and(
      input.center
        ? or(
            center ? eq(shiftAssignments.costCenterId, center.id) : sql`1 = 0`,
            and(isNull(shiftAssignments.costCenterId), primaryCenter),
          )
        : undefined,
      input.locationId
        ? sql`coalesce(${shiftAssignments.locationId}, ${primaryLocation}) = ${input.locationId}`
        : undefined,
      input.departmentId
        ? sql`coalesce(${shiftAssignments.departmentId}, ${workers.departmentId}) = ${input.departmentId}`
        : undefined,
    );
    clauses.push(
      or(
        sql`exists (select 1 from ${shiftAssignments} where ${shiftAssignments.workerId} = ${workers.id}
      and ${shiftAssignments.workDate} >= ${weekStart} and ${shiftAssignments.workDate} <= ${weekEnd}
      and ${shiftAssignments.status} in ('planned','confirmed','completed') and ${destination})`,
        and(
          primary,
          sql`not exists (select 1 from ${shiftAssignments} where ${shiftAssignments.workerId} = ${workers.id}
        and ${shiftAssignments.workDate} >= ${weekStart} and ${shiftAssignments.workDate} <= ${weekEnd}
        and ${shiftAssignments.status} in ('planned','confirmed','completed'))`,
        ),
      )!,
    );
  } else if (
    input.center &&
    !(mode === "planning" && includeLinkedCandidates)
  ) {
    const center = centers.find((item) =>
      centerKeys(item).includes(input.center!),
    );
    const primary = center
      ? inArray(workerScheduleSettings.branch, centerKeys(center))
      : input.center === "مركز غير محدد"
        ? isNull(workerScheduleSettings.branch)
        : eq(workerScheduleSettings.branch, input.center);
    if (weekStart && weekEnd) {
      const matchingDestination = center
        ? or(
            eq(shiftAssignments.costCenterId, center.id),
            and(isNull(shiftAssignments.costCenterId), primary),
          )!
        : and(isNull(shiftAssignments.costCenterId), primary)!;
      clauses.push(
        or(
          sql`exists (select 1 from ${shiftAssignments} where ${shiftAssignments.workerId} = ${workers.id}
          and ${shiftAssignments.workDate} >= ${weekStart} and ${shiftAssignments.workDate} <= ${weekEnd}
          and ${shiftAssignments.status} in ('planned','confirmed','completed') and ${matchingDestination})`,
          mode === "planning"
            ? primary
            : and(
                primary,
                sql`not exists (select 1 from ${shiftAssignments} where ${shiftAssignments.workerId} = ${workers.id}
          and ${shiftAssignments.workDate} >= ${weekStart} and ${shiftAssignments.workDate} <= ${weekEnd}
          and ${shiftAssignments.status} in ('planned','confirmed','completed'))`,
              ),
        )!,
      );
    } else clauses.push(primary);
  }
  if (input.search) {
    // LOCATE treats %, _ and backslashes as literal text rather than SQL wildcard syntax.
    const search = input.search.toLowerCase();
    clauses.push(
      or(
        ...[
          workers.nameAr,
          workers.nameEn,
          workers.nameUr,
          workers.employeeId,
          departments.nameAr,
          ...(mode === "operational" ? [departments.nameEn, departments.nameUr] : []),
        ].map((column) => sql`locate(${search}, lower(${column})) > 0`),
      )!,
    );
  }
  return clauses.length ? and(...clauses) : undefined;
}

export async function getWeeklyBoardPage(
  actor: Actor,
  weekStart: string,
  input: WeeklyBoardPageInput = {},
) {
  return loadWeeklyBoard(actor, weekStart, input, false);
}
/** Public read model for Shifts; existing planning/export response behavior stays unchanged. */
export async function getOperationalShiftsPage(
  actor: Actor,
  weekStart: string,
  input: WeeklyBoardPageInput & { language?: RosterLanguage } = {},
  exportAll = false,
) {
  if (exportAll && !rbac.hasPermission(actor, rbac.SCHEDULE_EXPORT))
    throw new TRPCError({ code: "FORBIDDEN", message: "ليس لديك صلاحية تصدير الجداول" });
  return loadWeeklyBoard(
    actor,
    weekStart,
    { ...input, limit: input.limit ?? SHIFTS_PAGE_SIZE },
    exportAll,
    input.language ?? "ar",
  );
}
/** Legacy full-board read shares exactly the paged board's scope and destination resolution. */
export async function getWeeklyBoardComplete(actor: Actor, weekStart: string) {
  return loadWeeklyBoard(actor, weekStart, {}, true);
}

/** Explicit export is the only new path that loads an entire center. Paging and UI search never truncate it. */
export async function getWeeklyBoardExport(
  actor: Actor,
  weekStart: string,
  input: Pick<WeeklyBoardPageInput, "center" | "displayLanguage"> = {},
) {
  if (!rbac.hasPermission(actor, rbac.SCHEDULE_EXPORT))
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "ليس لديك صلاحية تصدير الجدول الأسبوعي",
    });
  if (!input.center?.trim())
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "اختر مركز تكلفة واحدًا لتصدير جدوله",
    });
  return loadWeeklyBoard(
    actor,
    weekStart,
    { center: input.center.trim(), displayLanguage: input.displayLanguage },
    true,
  );
}

async function loadWeeklyBoard(
  actor: Actor,
  weekStart: string,
  input: WeeklyBoardPageInput,
  exporting: boolean,
  rosterLanguage?: RosterLanguage,
) {
  const operational = rosterLanguage !== undefined;
  if (!rbac.hasPermission(actor, rbac.SCHEDULE_READ))
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "ليس لديك صلاحية عرض الجدول الأسبوعي",
    });
  if (!isCalendarDate(weekStart) || sundayOf(weekStart) !== weekStart)
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "اختر أسبوعًا يبدأ يوم الأحد",
    });
  const options = normalizeWeeklyPage(input);
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const weekEnd = addCalendarDays(weekStart, 6);
  const orgBranches = await db.select().from(branches);
  if (
    exporting &&
    options.center &&
    !orgBranches.some((center) => centerMatches(center, options.center))
  )
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "اختر مركز تكلفة موجودًا لتصدير الجدول",
    });
  if (options.center && actor.role !== "admin" && actor.accessScope != null) {
    const requestedCenter = orgBranches.find((center) =>
      centerMatches(center, options.center),
    );
    if (
      !requestedCenter ||
      !rbac.isCostCenterAllowed(actor, requestedCenter.id)
    )
      throw new TRPCError({
        code: "FORBIDDEN",
        message: "مركز الجدول المطلوب خارج نطاق صلاحيات حسابك",
      });
  }
  const scope = weeklyWorkerScopeCondition(
    actor,
    orgBranches,
    weekStart,
    weekEnd,
  );
  const filteredScope = and(
    scope,
    weeklyWorkerFilterCondition(
      options,
      orgBranches,
      weekStart,
      weekEnd,
      operational || input.bulkPreview ? "operational" : exporting ? "export" : "planning",
      !exporting && actor.role === "supervisor",
    ),
  );
  // Use the shifts order before pagination, retaining the planner's full data
  // and destination permissions. Exports keep their existing grouping.
  const plannerLanguage = !exporting && !operational && actor.role === "supervisor"
    ? input.sortLanguage : undefined;
  // Switching labels must not change the current page, filters, draft or ownership.
  const displayLanguage = operational ? undefined : input.displayLanguage ?? plannerLanguage;
  const labelLanguage = rosterLanguage ?? displayLanguage;
  const sortLanguage = rosterLanguage ?? plannerLanguage;
  const roster = sortLanguage && shiftRosterOrder(sortLanguage, weekStart, weekEnd);
  const scopedWorkers = db
    .select({
      worker: workers,
      settings: workerScheduleSettings,
      departmentName: departments.nameAr,
      ...(roster && { leadsTeam: roster.leadsTeam }),
      ...(operational && exporting && roster && { rosterGroup: roster.exportGroup }),
    })
    .from(workers)
    .leftJoin(
      workerScheduleSettings,
      eq(workerScheduleSettings.workerId, workers.id),
    )
    .leftJoin(departments, eq(departments.id, workers.departmentId))
    .where(filteredScope)
    .$dynamic();
  const workerQuery = roster
    ? scopedWorkers
        .leftJoin(jobTitles, eq(jobTitles.id, workers.jobTitleId))
        .orderBy(...roster.order)
    : scopedWorkers
        .leftJoin(locations, eq(locations.id, workers.locationId))
        .orderBy(
          workerScheduleSettings.branch,
          locations.nameAr,
          departments.nameAr,
          workers.nameAr,
          workers.id,
        );
  const [selectedWorkers, totals, centerRows, supervisors, periods] =
    await Promise.all([
      exporting
        ? workerQuery
        : workerQuery.limit(options.limit).offset(options.offset),
      db
        .select({ count: count() })
        .from(workers)
        .leftJoin(
          workerScheduleSettings,
          eq(workerScheduleSettings.workerId, workers.id),
        )
        .leftJoin(departments, eq(departments.id, workers.departmentId))
        .where(filteredScope),
      // Shifts already loads its scoped destinations and assigned supervisors.
      // Only the planner and export use these three additional lists.
      operational ? [] : db
        .selectDistinct({ branch: workerScheduleSettings.branch })
        .from(workers)
        .leftJoin(
          workerScheduleSettings,
          eq(workerScheduleSettings.workerId, workers.id),
        )
        .where(scope),
      operational ? [] : db
        .selectDistinct({
          id: users.id,
          name: users.name,
          isActive: users.isActive,
        })
        .from(supervisorAssignments)
        .innerJoin(workers, eq(workers.id, supervisorAssignments.workerId))
        .leftJoin(
          workerScheduleSettings,
          eq(workerScheduleSettings.workerId, workers.id),
        )
        .innerJoin(users, eq(users.id, supervisorAssignments.supervisorId))
        .where(
          and(
            scope,
            lte(supervisorAssignments.effectiveFrom, date(weekEnd)),
            or(
              isNull(supervisorAssignments.effectiveTo),
              gte(supervisorAssignments.effectiveTo, date(weekStart)),
            ),
          ),
        )
        .orderBy(users.name, users.id),
      operational ? [] : db
        .select()
        .from(schedulePeriods)
        .where(
          and(
            lte(schedulePeriods.startDate, date(weekEnd)),
            gte(schedulePeriods.endDate, date(weekStart)),
            ne(schedulePeriods.status, "cancelled"),
          ),
        ),
    ]);
  const ids = selectedWorkers.map(({ worker }) => worker.id);
  const stops = await readStops(db,ids,weekStart,weekEnd);
  const policyDates = Array.from({ length: 7 }, (_, index) =>
    addCalendarDays(weekStart, index),
  );
  const [
    links,
    assignments,
    calendarRows,
    orgLocations,
    orgBranchLocations,
    orgLocationDepartments,
    absences,
    orgDepartments,
    orgJobTitles,
    rosterAliases,
    datedPolicies,
    settingsByWorker,
    breakBook,
  ] = await Promise.all([
    ids.length
      ? db
          .select({
            link: supervisorAssignments,
            name: users.name,
            isActive: users.isActive,
          })
          .from(supervisorAssignments)
          .innerJoin(users, eq(users.id, supervisorAssignments.supervisorId))
          .where(
            and(
              inArray(supervisorAssignments.workerId, ids),
              lte(supervisorAssignments.effectiveFrom, date(weekEnd)),
              or(
                isNull(supervisorAssignments.effectiveTo),
                gte(supervisorAssignments.effectiveTo, date(weekStart)),
              ),
            ),
          )
      : [],
    // Include all supervisors' periods for these workers so cross-center budgets and overlap checks stay correct.
    ids.length
      ? db
          .select()
          .from(shiftAssignments)
          .where(
            and(
              inArray(shiftAssignments.workerId, ids),
              gte(shiftAssignments.workDate, date(weekStart)),
              lte(shiftAssignments.workDate, date(weekEnd)),
              inArray(shiftAssignments.status, [
                "planned",
                "confirmed",
                "completed",
              ]),
            ),
          )
      : [],
    ids.length
      ? db
          .select({
            entry: workerCalendar,
            code: dayTypes.code,
            label: dayTypes.nameAr,
          })
          .from(workerCalendar)
          .innerJoin(dayTypes, eq(dayTypes.id, workerCalendar.dayTypeId))
          .where(
            and(
              inArray(workerCalendar.workerId, ids),
              gte(workerCalendar.date, date(weekStart)),
              lte(workerCalendar.date, date(weekEnd)),
            ),
          )
      : [],
    db.select().from(locations),
    db.select().from(branchLocations),
    db.select().from(locationDepartments),
    ids.length
      ? approvedAbsencesForWorkers(ids, weekStart, weekEnd)
      : new Map<number, ApprovedAbsence>(),
    db.select().from(departments),
    db.select().from(jobTitles),
    labelLanguage && labelLanguage !== "ar"
      ? db.select().from(translations).where(and(
          eq(translations.language, labelLanguage),
          inArray(translations.entityType, ["shift_center", "shift_location", "shift_supervisor"]),
        ))
      : [],
    Promise.all((ids.length ? policyDates : []).map(
      async day => [day, await getPolicyForDate(day)] as const,
    )).then(rows => new Map(rows)),
    getWorkerSettingsByDate(
      db,
      selectedWorkers.map(({ worker, settings }) => ({
        workerId: worker.id,
        requiredMinutes: Math.round(Number(settings?.requiredHoursPerDay ?? 0) * 60),
        weeklyRestDay: settings?.weeklyRestDay ?? null,
        breakMinutes: settings?.breakMinutes ?? null,
      })),
      policyDates,
    ),
    readBreakBook(db, ids, weekStart, weekEnd),
  ]);
  // Calendar changes append history. Only the latest dated decision is operative.
  const latestCalendar = new Map<string, (typeof calendarRows)[number]>();
  for (const row of calendarRows) {
    const key = `${row.entry.workerId}:${dateString(row.entry.date)}`;
    if (
      !latestCalendar.has(key) ||
      (latestCalendar.get(key)!.entry.id ?? 0) <= (row.entry.id ?? 0)
    )
      latestCalendar.set(key, row);
  }
  const calendar = [...latestCalendar.values()];
  const policyActiveDates = policyDates.filter(
    (day) => !!datedPolicies.get(day),
  );
  const today = operationalDate();
  const policyControlsActive =
    ids.length > 0 &&
    !!(datedPolicies.has(today)
      ? datedPolicies.get(today)
      : await getPolicyForDate(today));
  const slotsByWorker = new Map<number, Record<string, number[]>>();
  const requiredByWorker = new Map<number, Map<string, number>>();
  const restDaysByWorker = new Map<number, Map<string, number | null>>();
  const breakMinutesByWorker = new Map<number, Record<string, number>>();
  for (const { worker, settings } of selectedWorkers) {
    const { required, restDays, breakOverrides } = settingsByWorker.get(worker.id)!;
    if (settings) {
      requiredByWorker.set(worker.id, required);
      restDaysByWorker.set(worker.id, restDays);
    }
    const slots = Object.fromEntries(policyActiveDates.map(day => [
      day, breakBook.plan(worker.id,day,breakOverrides.get(day),datedPolicies.get(day)!.rules).slots,
    ]));
    slotsByWorker.set(worker.id, slots);
    breakMinutesByWorker.set(worker.id, Object.fromEntries(
      policyActiveDates.map(day => [day, slots[day][0] ?? 0]),
    ));
  }
  const backupPeriodIds = new Set<number>();
  for (const { worker, settings } of selectedWorkers)
    for (const day of policyDates) {
      const policy = datedPolicies.get(day);
      const calendarCode = calendar.find(
        (entry) =>
          entry.entry.workerId === worker.id &&
          dateString(entry.entry.date) === day,
      )?.code;
      const restDays = restDaysByWorker.get(worker.id);
      const usualRestDay = restDays?.has(day)
        ? restDays.get(day)
        : settings?.weeklyRestDay;
      if (
        !policy ||
        policyCalendarRest(day, usualRestDay, calendarCode) ||
        /LEAVE|HOLIDAY/.test(calendarCode?.toUpperCase() ?? "")
      )
        continue;
      const takeover = deriveMorningTakeover(
        assignments.filter(
          (assignment) =>
            assignment.workerId === worker.id &&
            dateString(assignment.workDate) === day,
        ),
        requiredByWorker.get(worker.id)?.get(day) ?? 0,
        breakMinutesByWorker.get(worker.id)![day],
      );
      for (const id of takeover?.backupEveningPeriodIds ?? [])
        backupPeriodIds.add(id);
    }
  const catalog: DestinationCatalog = {
    centers: orgBranches,
    locations: orgLocations,
    departments: orgDepartments,
    jobTitles: orgJobTitles,
    branchLocations: orgBranchLocations,
    locationDepartments: orgLocationDepartments,
  };
  const scoped = authorizedDestinations(actor, catalog);
  const labels = displayLanguage && displayLanguage !== "ar"
    ? rosterLabels(scoped, displayLanguage, rosterAliases) : undefined;
  const supervisorLabel = (id: number, name?: string | null) => {
    const source = name ?? `مشرف ${id}`;
    return labels?.supervisor(id, source) ?? source;
  };
  const primariesByWorker = new Map(
    selectedWorkers.map(({ worker, settings }) => [
      worker.id,
      primaryDestination(worker, settings?.branch, catalog),
    ]),
  );
  const supervisorNames = new Map(
    links.map(({ link, name }) => [link.supervisorId, name]),
  );
  const annualRequestIds = Array.from(
    new Set(
      calendar
        .filter((row) => row.code.toUpperCase() === "ANNUAL_LEAVE")
        .map((row) => row.entry.requestId)
        .filter((id): id is number => id != null),
    ),
  );
  const annualRequests = annualRequestIds.length
    ? await db
        .select()
        .from(requests)
        .where(
          and(
            inArray(requests.id, annualRequestIds),
            inArray(requests.workerId, ids),
            eq(requests.leaveKind, "annual"),
            eq(requests.status, "approved"),
          ),
        )
    : [];
  const enrichedCalendar = enrichAnnualLeaveCalendar(
    calendar.map(({ entry, code, label }) => ({
      workerId: entry.workerId,
      requestId: entry.requestId,
      date: dateString(entry.date),
      code,
      label,
    })),
    annualRequests,
  );
  const linksByWorker = Map.groupBy(links, ({ link }) => link.workerId);
  const calendarByWorker = Map.groupBy(
    enrichedCalendar,
    (entry) => entry.workerId,
  );
  const locationsById = new Map(
    orgLocations.map((location) => [location.id, location]),
  );
  return {
    // Internal only: Shifts projects its own response and can evaluate this
    // same authorized week without reloading the plan or its dated settings.
    ...(operational ? {
      rosterAliases,
      evaluationInputs: {
        people: selectedWorkers.map(({ worker }) => ({ id: worker.id, employeeId: worker.employeeId })),
        policies: datedPolicies,
        effective: settingsByWorker,
        breakBook,
        calendarHistory: calendarRows,
        absences,
      },
    } : {}),
    policyControlsActive,
    temporaryPunchEdit: temporaryPunchEdit(actor.role, weekStart, today) &&
      !periods.some(p => p.status === "locked" || p.status === "archived"),
    directRestSwap: directRestSwap(weekStart, today) &&
      !periods.some(p => p.status === "locked" || p.status === "archived"),
    weekStart,
    weekEnd,
    periods,
    totalWorkers: Number(totals[0]?.count ?? 0),
    offset: exporting ? 0 : options.offset,
    limit: exporting ? ids.length : options.limit,
    centers: Array.from(
      new Set([
        ...orgBranches
          .filter((item) => rbac.isCostCenterAllowed(actor, item.id))
          .map((item) => item.nameAr),
        ...centerRows
          .map(({ branch }) => centerLabel(branch, orgBranches))
          .filter(
            (label) =>
              actor.role === "admin" ||
              actor.accessScope == null ||
              orgBranches.some(
                (center) =>
                  center.nameAr === label &&
                  actor.accessScope!.costCenterIds.includes(center.id),
              ),
          ),
      ]),
    ).sort((a, b) => a.localeCompare(b, "ar")),
    destinations: scoped,
    // Only authorized catalog entries are exposed. Center filter values stay canonical.
    ...(labels && { displayLabels: {
      centers: Object.fromEntries(labels.centers),
      departments: Object.fromEntries(labels.departments),
      locations: Object.fromEntries(labels.locations),
      jobs: Object.fromEntries(labels.jobs),
    }}),
    supervisors,
    workers: selectedWorkers.map(({ worker, settings, departmentName, leadsTeam, rosterGroup }) => {
      const job = orgJobTitles.find((item) => item.id === worker.jobTitleId);
      const translatedTitle =
        labelLanguage === "en" ? job?.titleEn : labelLanguage === "ur" ? job?.titleUr : null;
      const center = orgBranches.find((item) =>
        centerKeys(item).includes(settings?.branch ?? ""),
      );
      const departmentLocations = orgLocationDepartments
        .filter((link) => link.departmentId === worker.departmentId)
        .map((link) => link.locationId);
      const centerLocations = center
        ? orgBranchLocations
            .filter((link) => link.branchId === center.id)
            .map((link) => link.locationId)
        : [];
      const inferredLocations = orgLocations.filter(
        (site) =>
          departmentLocations.includes(site.id) &&
          (!center || centerLocations.includes(site.id)),
      );
      const explicitLocation = worker.locationId
        ? locationsById.get(worker.locationId)
        : undefined;
      return {
        id: worker.id,
        employeeId: worker.employeeId,
        ...(rosterGroup && { rosterGroup }),
        status: worker.status,
        ...(stops.has(worker.id) && {inactiveDates:policyDates.filter(day=>isStopped(stops.get(worker.id),day))}),
        name: (displayLanguage === "en" ? worker.nameEn?.trim() : displayLanguage === "ur" ? worker.nameUr?.trim() : null) || worker.nameAr,
        ...(operational
          ? { nameEn: worker.nameEn, nameUr: worker.nameUr, rosterSupervisor: leadsTeam === 1 }
          : {}),
        departmentId: worker.departmentId,
        departmentName: labels?.departments.get(worker.departmentId ?? 0) ?? departmentName ?? labels?.fallback("قسم غير محدد") ?? "قسم غير محدد",
        costCenterId: center?.id ?? null,
        locationId: primariesByWorker.get(worker.id)!.locationId,
        jobTitleId: worker.jobTitleId,
        jobTitleName: translatedTitle?.trim() || job?.titleAr || labels?.fallback("مهمة غير محددة") || "مهمة غير محددة",
        costCenter: labels?.centers.get(center?.id ?? 0) ?? centerLabel(settings?.branch ?? null, orgBranches),
        locationName:
          labels?.locations.get(explicitLocation?.id ?? 0) ?? explicitLocation?.nameAr ??
          (inferredLocations.length === 1
            ? labels?.locations.get(inferredLocations[0].id) ?? inferredLocations[0].nameAr
            : inferredLocations.length
              ? labels?.fallback("مواقع متعددة — يلزم تحديد الموقع") ?? "مواقع متعددة — يلزم تحديد الموقع"
              : labels?.fallback("موقع غير محدد") ?? "موقع غير محدد"),
        weeklyPlan:weeklyPlan(policyDates,settingsByWorker.get(worker.id)!,day=>
          calendarByWorker.get(worker.id)?.find(e=>dateString(e.date)===day)?.code),
        requiredDailyMinutes: settings
          ? (requiredByWorker.get(worker.id)?.get(weekStart) ??
            Math.round(Number(settings.requiredHoursPerDay) * 60))
          : null,
        requiredMinutesByDate: Object.fromEntries(
          requiredByWorker.get(worker.id) ?? [],
        ),
        // null means net hours. A numeric value (including zero) is already
        // part of the duration entered on the card, unlike optional break slots.
        cardBreakMinutesByDate: Object.fromEntries(
          settingsByWorker.get(worker.id)!.breakOverrides,
        ),
        policyActiveDates,
        policyControlsActive,
        policyBreakSlotsByDate: slotsByWorker.get(worker.id) ?? {},
        policyBreakMinutesByDate: breakMinutesByWorker.get(worker.id) ?? {},
        weeklyRestDay: restDaysByWorker.get(worker.id)?.has(weekStart)
          ? restDaysByWorker.get(worker.id)!.get(weekStart)!
          : (settings?.weeklyRestDay ?? null),
        weeklyRestDaysByDate: Object.fromEntries(
          restDaysByWorker.get(worker.id) ?? [],
        ),
        permissions: absences.get(worker.id)?.permissions ?? [],
        supervisors: (linksByWorker.get(worker.id) ?? []).map(
          ({ link, name, isActive }) => ({
            id: link.supervisorId,
            name: supervisorLabel(link.supervisorId, name),
            isActive,
            effectiveFrom: dateString(link.effectiveFrom),
            effectiveTo: link.effectiveTo ? dateString(link.effectiveTo) : null,
          }),
        ),
        calendar: (calendarByWorker.get(worker.id) ?? [])
          .filter(
            (row) =>
              blockingCodes.has(row.code.toUpperCase()) ||
              row.code.toUpperCase() === "WORKDAY_OVERRIDE",
          )
          .map((row) => ({
            date: dateString(row.date),
            ...(operational || policyActiveDates.includes(row.date) ||
              ["REST", "REST_DAY", "WEEKLY_REST", "WORKDAY_OVERRIDE"].includes(row.code.toUpperCase())
              ? { code: row.code }
              : {}),
            label: row.label,
            annualLeaveStartDate: row.annualLeaveStartDate,
            annualLeaveDay: row.annualLeaveDay,
          })),
      };
    }),
    assignments: assignments
      .filter(a=>!isStopped(stops.get(a.workerId),dateString(a.workDate)))
      .map((assignment) => {
        const destination = destinationLabels(
          resolveStoredDestination(assignment, primariesByWorker.get(assignment.workerId)!),
          catalog,
        );
        return {
          ...assignment,
          takeoverBackup: backupPeriodIds.has(assignment.id),
          ...destination,
          ...(labels && {
            costCenter: labels.centers.get(destination.costCenterId ?? 0) ?? labels.fallback(destination.costCenter),
            locationName: labels.locations.get(destination.locationId ?? 0) ?? labels.fallback(destination.locationName),
            departmentName: labels.departments.get(destination.departmentId ?? 0) ?? labels.fallback(destination.departmentName),
            jobTitleName: labels.jobs.get(destination.jobTitleId ?? 0) ?? labels.fallback(destination.jobTitleName),
          }),
          supervisorName: supervisorLabel(assignment.supervisorId, supervisorNames.get(assignment.supervisorId)),
          workDate: dateString(assignment.workDate),
          startTime: assignment.startTime.slice(0, 5),
          endTime: assignment.endTime.slice(0, 5),
        };
      })
      .filter(
        (assignment) =>
          !exporting ||
          !options.center ||
          orgBranches.find((center) => centerMatches(center, options.center))
            ?.id === assignment.costCenterId ||
          (options.center === "مركز غير محدد" &&
            assignment.costCenterId == null),
      ),
  };
}
