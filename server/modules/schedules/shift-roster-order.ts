import { sql } from "drizzle-orm";
import {
  departments,
  jobTitles,
  supervisorAssignments,
  users,
  workers,
} from "../../../drizzle/schema";
import type { ShiftsBoardInput, ShiftsWorkerView } from "../../../shared/shifts";

export type RosterLanguage = NonNullable<ShiftsBoardInput["language"]>;

/** SQL ordering for Shifts only. Rank the worker's own job, never a temporary assignment. */
export function shiftRosterOrder(
  language: RosterLanguage,
  weekStart: string,
  weekEnd: string,
) {
  // Match localizedName, including empty translations. Use the same collation
  // across deployments and a unique last key for names on a page boundary.
  const names = { ar: workers.nameAr, en: workers.nameEn, ur: workers.nameUr };
  const columns = [...new Set([names[language], names.ar, names.en, names.ur])];
  const displayName = sql`convert(coalesce(${sql.join(
    columns.map((column) => sql`nullif(trim(${column}), '')`),
    sql`, `,
  )}, '') using utf8mb4)`;
  // Arabic readers sort alef variants together, including in compound names.
  // Fold only the sort key, leaving the spelling on the card untouched.
  const sortName =
    language === "ar"
      ? sql`replace(replace(replace(${displayName}, 'أ', 'ا'), 'إ', 'ا'), 'آ', 'ا')`
      : displayName;

  const management = sql`(trim(${departments.nameAr}) in ('إدارة المطاعم', 'ادارة المطاعم')
    or lower(trim(${departments.nameEn})) = 'restaurant management')`;
  const title = sql`lower(concat_ws(' ', ${jobTitles.titleAr}, ${jobTitles.titleEn}))`;
  const manager = sql`${title} regexp '(^|[[:space:]])((ال)?مديرة?|manager)([[:space:]]|$)'`;
  const assistant = sql`${title} regexp '(^|[[:space:]])((ال)?مساعدة?|(ال)?نائبة?|assistant|asst[.]?|deputy)([[:space:]]|$)'`;
  const supervisor = sql`${title} regexp '(^|[[:space:]])((ال)?مشرفة?|supervisor)([[:space:]]|$)'`;

  // Supervision is separate from the job title. Legacy management cards may
  // lack userId. Only compare against their own active assigned supervisor.
  // This flag is for display only and never confers permissions.
  const leadsTeam = sql`exists (
    select 1 from ${supervisorAssignments}
    inner join ${users} on ${users.id} = ${supervisorAssignments.supervisorId}
    where ${supervisorAssignments.workerId} = ${workers.id}
      and ${supervisorAssignments.effectiveFrom} <= ${weekEnd}
      and (${supervisorAssignments.effectiveTo} is null or ${supervisorAssignments.effectiveTo} >= ${weekStart})
      and ${users.isActive} = 1 and ${users.role} = 'supervisor'
      and (${users.id} = ${workers.userId}
        or (${workers.userId} is null and ${management}
          and nullif(trim(${users.name}), '') in (trim(${workers.nameAr}), trim(${workers.nameEn}))))
  )`
    .mapWith(Number)
    .as("roster_supervisor");
  const priority = sql`case
    when ${sql.identifier(leadsTeam.fieldAlias)} or (${manager} and not (${assistant})) then 0
    when ${management} or ${manager} or ${supervisor} then 1
    else 2 end`;
  return {
    leadsTeam,
    exportGroup: sql<NonNullable<ShiftsWorkerView["rosterGroup"]>>`case
      when ${management} then 'management'
      when trim(${jobTitles.titleAr}) = 'عامل مطعم'
        or lower(trim(${jobTitles.titleEn})) = 'restaurant worker' then 'restaurant'
      else 'other' end`.as("roster_group"),
    order: [priority, sql`${sortName} collate utf8mb4_unicode_ci`, workers.id],
  };
}
