import { and, eq, inArray, isNotNull, sql } from "drizzle-orm";
import {
  attendance,
  attendanceCorrections,
  auditLogs,
  shiftAssignments,
} from "../../../drizzle/schema";
import {
  operationalDate,
  operationalDayBounds,
} from "../../../shared/operational-day";
import { addCalendarDays } from "../../../shared/weekly-schedule";
import type {
  RestEvidence,
  RestEvidenceState,
} from "../../../shared/rest-attendance";
import {
  readShiftsBiometricEvidence,
  type ShiftsBiometricEvidence,
} from "../attendance/attendance.read-model";
import { shiftBounds } from "../shifts/shift-attendance.rules";
import type { PolicyClient } from "./policy-storage";

type Observations = Pick<
  ShiftsBiometricEvidence,
  "state" | "linkedEmployeeIds"
> & {
  items: Pick<
    ShiftsBiometricEvidence["items"][number],
    "id" | "employeeId" | "eventType" | "eventTimeUtc"
  >[];
};
type RecordPair = Pick<
  typeof attendance.$inferSelect,
  "id" | "status" | "checkInTime" | "checkOutTime"
>;
type Adjacent = { workDate: string; startTime: string; endTime: string };
type Worker = { id: number; employeeId: string };

/** Fetch from the external stream before acquiring any database locks. */
export async function readRestPunches(
  workerId: number,
  date: string,
  refresh = false,
): Promise<Observations | null> {
  if (date > operationalDate()) return null;
  try {
    return await readShiftsBiometricEvidence([workerId], date, date, {
      refresh,
    });
  } catch {
    return { state: "unavailable", items: [], linkedEmployeeIds: [] };
  }
}

function dayMovements(
  source: Observations | null,
  employeeId: string,
  date: string,
  now: number,
) {
  const { start, endExclusive } = operationalDayBounds(date);
  const seen = new Set<string>();
  return (source?.items ?? [])
    .filter((item) => {
      const time = Date.parse(item.eventTimeUtc);
      if (
        item.employeeId !== employeeId ||
        seen.has(item.id) ||
        !Number.isFinite(time) ||
        time < start.getTime() ||
        time >= endExclusive.getTime() ||
        time > now
      )
        return false;
      seen.add(item.id);
      return true;
    })
    .sort((a, b) => Date.parse(a.eventTimeUtc) - Date.parse(b.eventTimeUtc));
}

export function classifyRestAttendance(input: {
  date: string;
  employeeId: string;
  source: Observations | null;
  records: RecordPair[];
  correctedIds: Set<number>;
  adjacent: Adjacent[];
  now: number;
}): RestEvidence {
  const { date, employeeId, source, records, correctedIds, adjacent, now } =
    input;
  const punches = dayMovements(source, employeeId, date, now);
  const result = (state: RestEvidenceState): RestEvidence => ({
    state,
    checkedAt: new Date(now).toISOString(),
    entries: punches.filter((p) => p.eventType === "check_in").length,
    exits: punches.filter((p) => p.eventType === "check_out").length,
  });
  if (date > operationalDate(now)) return result("future");
  if (records.some((r) => r.status === "absent" || r.status === "excused"))
    return result("conflict");
  const verified = records.filter((r) => correctedIds.has(r.id));
  if (
    verified.length &&
    verified.length === records.length &&
    verified.every(
      (r) =>
        r.checkInTime &&
        r.checkOutTime &&
        r.checkInTime < r.checkOutTime &&
        r.checkOutTime.getTime() <= now &&
        operationalDate(r.checkInTime) === date &&
        r.checkOutTime.getTime() <=
          operationalDayBounds(date).endExclusive.getTime(),
    )
  )
    return result("corrected");
  if (
    !source ||
    source.state === "unavailable" ||
    source.state === "not_configured"
  )
    return result("unavailable");
  if (source.state === "partial") return result("partial");
  if (!source.linkedEmployeeIds.includes(employeeId)) return result("unlinked");
  if (!punches.length)
    return result(records.length ? "incomplete" : "no_punches");

  // A grace window around a neighbouring shift must not prove a second day's work.
  const neighbours = adjacent.map((p) => shiftBounds(p.workDate, p));
  let entry: number | null = null,
    lastExit = -1,
    breakStart: number | null = null;
  for (const p of punches) {
    const t = Date.parse(p.eventTimeUtc);
    if (
      neighbours.some((b) =>
        p.eventType === "check_in"
          ? t >= b.start - 120 * 60_000 && t < b.end
          : t > b.start && t <= b.end + 120 * 60_000,
      )
    )
      return result("conflict");
    if (p.eventType === "check_in") {
      if (entry !== null || t <= lastExit) return result("incomplete");
      entry = t;
    } else if (p.eventType === "check_out") {
      if (entry === null || t <= entry || breakStart !== null)
        return result("incomplete");
      entry = null;
      lastExit = t;
    } else if (p.eventType === "break_out") {
      if (entry === null || breakStart !== null || t <= entry)
        return result("incomplete");
      breakStart = t;
    } else if (p.eventType === "break_in") {
      if (breakStart === null || t <= breakStart) return result("incomplete");
      breakStart = null;
    } else {
      // Overtime-only scans require review, not an inferred normal workday.
      return result("incomplete");
    }
  }
  return result(entry === null && lastExit > 0 ? "worked" : "incomplete");
}

export async function restAttendance(
  db: PolicyClient,
  person: Worker,
  date: string,
  source: Observations | null,
) {
  const now = Date.now();
  const input = { date, employeeId: person.employeeId, source, now };
  if (date > operationalDate(now))
    return classifyRestAttendance({
      ...input,
      records: [],
      correctedIds: new Set(),
      adjacent: [],
    });
  const records = await db
    .select({
      id: attendance.id,
      status: attendance.status,
      checkInTime: attendance.checkInTime,
      checkOutTime: attendance.checkOutTime,
    })
    .from(attendance)
    .where(
      and(
        eq(attendance.workerId, person.id),
        sql`${attendance.attendanceDate} = ${date}`,
      ),
    );
  // Legacy approval timestamps are also written on rejection. Require the actual
  // approval action or the policy center's audited attendance correction.
  const corrections = records.length
    ? await db
        .select({
          attendanceId: attendanceCorrections.attendanceId,
          start: attendanceCorrections.correctedCheckIn,
          end: attendanceCorrections.correctedCheckOut,
          originalStart: attendanceCorrections.originalCheckIn,
          originalEnd: attendanceCorrections.originalCheckOut,
        })
        .from(attendanceCorrections)
        .where(
          and(
            inArray(
              attendanceCorrections.attendanceId,
              records.map((r) => r.id),
            ),
            isNotNull(attendanceCorrections.approvedAt),
            isNotNull(attendanceCorrections.approvedBy),
            sql`EXISTS (SELECT 1 FROM ${auditLogs}
      WHERE ${auditLogs.performedBy} = ${attendanceCorrections.approvedBy}
      AND ((${auditLogs.entityType} = 'attendance_corrections' AND ${auditLogs.entityId} = ${attendanceCorrections.id} AND ${auditLogs.action} = 'approve')
        OR (${auditLogs.entityType} = 'attendance' AND ${auditLogs.entityId} = ${attendanceCorrections.attendanceId}
          AND ${auditLogs.reason} = CONCAT('مركز السياسات: ', ${attendanceCorrections.reason})
          AND ${attendanceCorrections.approvedBy} = ${attendanceCorrections.correctedBy})))`,
          ),
        )
    : [];
  const correctedIds = new Set(
    records
      .filter((r) =>
        corrections.some(
          (c) =>
            c.attendanceId === r.id &&
            (c.start ?? c.originalStart)?.getTime() ===
              r.checkInTime?.getTime() &&
            (c.end ?? c.originalEnd)?.getTime() === r.checkOutTime?.getTime(),
        ),
      )
      .map((r) => r.id),
  );
  const neighbours = source?.items.length
    ? await db
        .select({
          workDate: shiftAssignments.workDate,
          startTime: shiftAssignments.startTime,
          endTime: shiftAssignments.endTime,
        })
        .from(shiftAssignments)
        .where(
          and(
            eq(shiftAssignments.workerId, person.id),
            inArray(shiftAssignments.status, [
              "planned",
              "confirmed",
              "completed",
            ]),
            sql`${shiftAssignments.workDate} IN (${addCalendarDays(date, -1)}, ${addCalendarDays(date, 1)})`,
          ),
        )
    : [];
  return classifyRestAttendance({
    ...input,
    records,
    correctedIds,
    adjacent: neighbours.map((p) => ({
      ...p,
      workDate: p.workDate.toISOString().slice(0, 10),
    })),
  });
}

export async function replacementHasAttendance(
  db: PolicyClient,
  person: Worker,
  date: string,
  source: Observations | null,
) {
  if (date > operationalDate()) return false;
  if (dayMovements(source, person.employeeId, date, Date.now()).length)
    return true;
  const [row] = await db
    .select({ id: attendance.id })
    .from(attendance)
    .where(
      and(
        eq(attendance.workerId, person.id),
        sql`${attendance.attendanceDate} = ${date}`,
        sql`(${attendance.checkInTime} IS NOT NULL OR ${attendance.checkOutTime} IS NOT NULL)`,
      ),
    )
    .limit(1);
  return Boolean(row);
}
