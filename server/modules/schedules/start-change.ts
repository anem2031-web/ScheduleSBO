import { TRPCError } from "@trpc/server";
import { and, eq, inArray, isNotNull } from "drizzle-orm";
import { attendance } from "../../../drizzle/schema";
import { operationalDate } from "../../../shared/operational-day";
import { administrativeRole } from "../../../shared/policy-scheduling";
import {
  readShiftsBiometricEvidence,
  type ShiftsBiometricEvidence,
} from "../attendance/attendance.read-model";
import type { PolicyClient } from "../policies/policy-storage";
import { shiftBounds } from "../shifts/shift-attendance.rules";

type Interval = { startTime: string; endTime: string };
type Change = {
  workerId: number;
  workDate: string;
  before: Interval[];
  after: Interval[];
};
type Evidence = Pick<ShiftsBiometricEvidence, "state" | "linkedEmployeeIds"> & {
  items: Pick<
    ShiftsBiometricEvidence["items"][number],
    "employeeId" | "eventTimeUtc" | "eventType"
  >[];
};

// Read the external stream before taking write locks. Each save rechecks the
// actual stored starts under the roster lock, never a client-supplied original.
export async function readStartEvidence(
  cells: Pick<Change, "workerId" | "workDate">[],
) {
  const today = operationalDate();
  const ids = [
    ...new Set(
      cells.filter((c) => c.workDate === today).map((c) => c.workerId),
    ),
  ];
  return ids.length
    ? {
        date: today,
        source: await readShiftsBiometricEvidence(ids, today, today, {
          refresh: true,
        }),
      }
    : null;
}

export function changedStarts({
  before,
  after,
}: Pick<Change, "before" | "after">) {
  const removed = (a: Interval[], b: Interval[]) =>
    a.filter(
      (p) =>
        !b.some((q) => q.startTime.slice(0, 5) === p.startTime.slice(0, 5)),
    );
  return [...removed(before, after), ...removed(after, before)];
}

export function startRestriction(
  workDate: string,
  intervals: Interval[],
  employeeId: string,
  source: Evidence | null,
  recorded: Date[],
  now: number,
) {
  if (!intervals.length) return null;
  const today = operationalDate(now);
  if (workDate < today) return "past";
  if (workDate > today) return null;
  // Same two-hour early check-in window as the attendance matcher.
  const windows = intervals
    .map((p) => shiftBounds(workDate, p))
    .filter((p) => now >= p.start - 120 * 60_000);
  if (!windows.length) return null;
  const matches = (t: number) =>
    t <= now && windows.some((w) => t >= w.start - 120 * 60_000 && t < w.end);
  if (
    recorded.some((t) => matches(t.getTime())) ||
    source?.items.some(
      (p) =>
        p.employeeId === employeeId &&
        (p.eventType === "check_in" || p.eventType === "overtime_in") &&
        matches(Date.parse(p.eventTimeUtc)),
    )
  )
    return "checked_in";
  if (
    source?.state !== "ready" ||
    !source.linkedEmployeeIds.includes(employeeId)
  )
    return "unverified";
  return null;
}

export async function guardStartChanges(
  tx: PolicyClient,
  actorRole: string,
  reason: string | undefined,
  changes: Change[],
  people: { id: number; employeeId: string }[],
  evidence: Awaited<ReturnType<typeof readStartEvidence>>,
) {
  const now = Date.now(),
    today = operationalDate(now);
  const affected = changes.filter(
    (c) => c.workDate <= today && changedStarts(c).length,
  );
  if (!affected.length) return [];
  const ids = [
    ...new Set(
      affected.filter((c) => c.workDate === today).map((c) => c.workerId),
    ),
  ];
  const records = ids.length
    ? await tx
        .select({
          workerId: attendance.workerId,
          time: attendance.checkInTime,
        })
        .from(attendance)
        .where(
          and(
            inArray(attendance.workerId, ids),
            eq(attendance.attendanceDate, new Date(today + "T00:00:00Z")),
            isNotNull(attendance.checkInTime),
          ),
        )
        .for("update")
    : [];
  const approvals = [];
  for (const change of affected) {
    const { workerId, workDate } = change;
    const employee = people.find((p) => p.id === workerId);
    if (!employee)
      throw new TRPCError({
        code: "CONFLICT",
        message: "تعذر التحقق من العامل",
      });
    const restriction = startRestriction(
      workDate,
      changedStarts(change),
      employee.employeeId,
      evidence?.date === workDate ? evidence.source : null,
      records.filter((r) => r.workerId === workerId).map((r) => r.time!),
      now,
    );
    if (!restriction) continue;
    const detail =
      restriction === "checked_in"
        ? "سُجّلت بصمة حضور لهذه الفترة"
        : restriction === "past"
          ? "انتهى يوم العمل"
          : "تعذر التأكد من بصمة الحضور. أعد المحاولة بعد اكتمال قراءة البصمات";
    if (!administrativeRole(actorRole))
      throw new TRPCError({
        code: "FORBIDDEN",
        message: `${detail}. تغيير بداية الفترة أو إلغاؤها يتطلب اعتماد الشؤون الإدارية مع توضيح السبب.`,
      });
    if ((reason?.trim().length ?? 0) < 3)
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: `${detail}. اكتب سبب التصحيح لاعتماده إداريًا.`,
      });
    approvals.push({ workerId, workDate, restriction });
  }
  return approvals;
}
