import { overtimeHistory, policyForWeek } from "../policies/worker-overtime";
import { isMalqa } from "./malqa-week";
import { TRPCError } from "@trpc/server";
import { policyCalendarRest } from "../../../shared/policy-scheduling";
import {
  workerCalendar,
  dayTypes,
  workerOvertimePolicies,
} from "../../../drizzle/schema";
import { and, asc, desc, gt, gte, lt, eq, inArray, or } from "drizzle-orm";
import {
  auditLogs,
  branches,
  notifications,
  overtimes,
  overtimeReasons,
  shiftAssignments,
  users,
} from "../../../drizzle/schema";
import {
  type PolicyClient,
  policyContentHash,
  getEffectiveWorkerMinutesByDate,
  getWorkerSettingsByDate,
} from "../policies/policy-storage";
import { workerScheduleSettings } from "../../../drizzle/schema";
import { auditObject } from "./overtime-workflow";
import { shiftInstant } from "./overtime.rules";
import {
  allocateScheduleExcess,
  SCHEDULE_EXCESS,
} from "./schedule-excess.rules";
import { deriveMorningTakeover } from "../../../shared/work-policy";

type ExistingExcess = typeof overtimes.$inferSelect;
type ExcessDay = {
  assignments: (typeof shiftAssignments.$inferSelect)[];
  existing: ExistingExcess[];
  events: (typeof auditLogs.$inferSelect)[];
};

/** The roster writer holds the worker locks. Lock only overtime for the edited pairs. */
export async function readScheduleExcessBatch(
  tx: PolicyClient,
  changes: {workerId: number; workDate: string}[],
  assignments: ExcessDay["assignments"],
) {
  const days = new Map<string, ExcessDay>();
  const byDate = new Map<string, number[]>();
  const key = (workerId: number, day: Date) => workerId + ":" + day.toISOString().slice(0,10);
  for (const {workerId, workDate} of changes) {
    days.set(workerId + ":" + workDate, {assignments: [],existing: [],events: []});
    const ids = byDate.get(workDate) ?? [];
    ids.push(workerId);
    byDate.set(workDate, ids);
  }
  if (!days.size) return days;
  for (const p of assignments) days.get(key(p.workerId,p.workDate))?.assignments.push(p);
  const rows = await tx.select().from(overtimes).where(or(
    ...Array.from(byDate, ([day, ids]) => and(
      eq(overtimes.overtimeDate, new Date(day)), inArray(overtimes.workerId, ids),
    )),
  )).for("update");
  const owners = new Map<number,ExcessDay>();
  for (const row of rows) {
    const group = days.get(key(row.workerId,row.overtimeDate))!;
    group.existing.push(row);
    owners.set(row.id,group);
  }
  if (rows.length) {
    const events = await tx.select().from(auditLogs).where(and(
      eq(auditLogs.entityType, "overtime"), inArray(auditLogs.entityId, [...owners.keys()]),
    ));
    for (const event of events) owners.get(event.entityId!)?.events.push(event);
  }
  return days;
}

/** Called within the schedule transaction, after locking the worker. Never approves money. */
export async function syncScheduleExcess(
  tx: PolicyClient,
  input: {
    overtimeMode?: "weekly" | "daily";
    workerId: number;
    workDate: string;
    requiredMinutes: number;
    actorId: number;
    excludedIds?: number[];
    takeoverEnabled?: boolean;
    breakMinutes?: number;
  },
  batchDay?: ExcessDay,
) {
  const date = new Date(`${input.workDate}T00:00:00Z`);
  const all = batchDay?.assignments ?? await tx
    .select()
    .from(shiftAssignments)
    .where(
      and(
        eq(shiftAssignments.workerId, input.workerId),
        eq(shiftAssignments.workDate, date),
        inArray(shiftAssignments.status, ["planned", "confirmed", "completed"]),
      ),
    );
  const takeover = input.takeoverEnabled
    ? deriveMorningTakeover(
        all,
        input.requiredMinutes,
        input.breakMinutes ?? 30,
      )
    : null;
  const excludedIds =
    input.excludedIds ?? takeover?.backupEveningPeriodIds ?? [];
  const periods = all
    .filter((p) => !excludedIds.includes(p.id))
    .sort(
      (a, b) =>
        shiftInstant(input.workDate, a.startTime) -
          shiftInstant(input.workDate, b.startTime) || a.id - b.id,
    );
  const fingerprint = policyContentHash({
    ...(input.overtimeMode === "weekly" && { mode: "weekly" }),
    required: input.requiredMinutes,
    periods: periods.map((p) => [
      p.id,
      p.startTime,
      p.endTime,
      p.plannedMinutes,
      p.breakMinutes,
      p.supervisorId,
      p.costCenterId,
    ]),
  });
  const existing = batchDay?.existing ?? await tx
    .select()
    .from(overtimes)
    .where(
      and(
        eq(overtimes.workerId, input.workerId),
        eq(overtimes.overtimeDate, date),
      ),
    )
    .for("update");
  const events = batchDay?.events ?? (existing.length
    ? await tx
        .select()
        .from(auditLogs)
        .where(
          and(
            eq(auditLogs.entityType, "overtime"),
            inArray(
              auditLogs.entityId,
              existing.map((r) => r.id),
            ),
          ),
        )
    : []);
  const generated = existing.flatMap((row) => {
    const event = events.find(
      (e) =>
        e.entityId === row.id &&
        auditObject(e.newValues).origin === SCHEDULE_EXCESS,
    );
    return event ? [{ row, data: auditObject(event.newValues) }] : [];
  });
  for (const { row, data } of generated) {
    if (data.scheduleFingerprint === fingerprint) continue;
    if (["approved", "paid"].includes(row.status))
      throw new TRPCError({
        code: "CONFLICT",
        message:
          "تغير جدول مرتبط بزيادة معتمدة؛ راجع قرار الإضافي قبل تعديل فتراته",
      });
    if (row.status === "pending") {
      await tx
        .update(overtimes)
        .set({
          status: "rejected",
          decisionNote: "أُلغي الطلب لأن الجدول تغير؛ راجع طلب الزيادة المحدث",
        })
        .where(eq(overtimes.id, row.id));
      await tx.insert(auditLogs).values({
        entityType: "overtime",
        entityId: row.id,
        action: "reject",
        performedBy: input.actorId,
        oldValues: JSON.stringify(row),
        newValues: JSON.stringify({
          stage: "schedule_superseded",
          status: "rejected",
        }),
        reason: "تحديث الجدول",
      });
    }
  }
  if (input.overtimeMode === "weekly") return;
  const generatedIds = new Set(generated.map((x) => x.row.id));
  const approvedLegacy = existing
    .filter(
      (r) => !generatedIds.has(r.id) && ["approved", "paid"].includes(r.status),
    )
    .reduce((sum, r) => sum + Math.round(Number(r.hours) * 60), 0);
  const excess = allocateScheduleExcess(
    periods,
    input.requiredMinutes,
    approvedLegacy,
  );
  if (!excess.length) return;
  await tx
    .insert(overtimeReasons)
    .values({
      code: "SCHEDULE_EXCESS",
      reasonAr: "زيادة مخططة من الجدول تحتاج تبرير المشرف",
    })
    .onDuplicateKeyUpdate({
      set: { reasonAr: "زيادة مخططة من الجدول تحتاج تبرير المشرف" },
    });
  const [reason] = await tx
    .select()
    .from(overtimeReasons)
    .where(eq(overtimeReasons.code, "SCHEDULE_EXCESS"));
  for (const { period, minutes } of excess) {
    if (
      generated.some(
        (x) =>
          x.data.scheduleFingerprint === fingerprint &&
          x.row.assignmentId === period.id &&
          x.row.decisionNote !==
            "أُلغي الطلب لأن الجدول تغير؛ راجع طلب الزيادة المحدث",
      )
    )
      continue;
    const [center] =
      period.costCenterId == null
        ? []
        : await tx
            .select()
            .from(branches)
            .where(eq(branches.id, period.costCenterId));
    if (
      !input.overtimeMode &&
      (isMalqa(center?.nameAr) ||
        isMalqa(center?.nameEn) ||
        isMalqa(center?.code))
    )
      continue;
    if (!input.overtimeMode && period.costCenterId == null) {
      const [setting] = await tx
        .select()
        .from(workerScheduleSettings)
        .where(eq(workerScheduleSettings.workerId, input.workerId));
      if (isMalqa(setting?.branch)) continue;
    }
    const [supervisor] = await tx
      .select()
      .from(users)
      .where(eq(users.id, period.supervisorId));
    const values = {
      workerId: input.workerId,
      assignmentId: period.id,
      overtimeKind: "planned" as const,
      requestedBy: input.actorId,
      overtimeDate: date,
      requestedStartTime: period.startTime,
      requestedEndTime: period.endTime,
      originalEndTime: period.endTime,
      hours: (minutes / 60).toFixed(2),
      reasonId: reason.id,
      reasonText: "زيادة مرشحة من الجدول؛ بانتظار تبرير ومراجعة مشرف الفترة",
      hourlyRate: "0",
      totalAmount: "0",
      status: "pending" as const,
      reviewStatus: "pending" as const,
    };
    const [{ id }] = await tx.insert(overtimes).values(values).$returningId();
    await tx.insert(auditLogs).values({
      entityType: "overtime",
      entityId: id,
      action: "create",
      performedBy: input.actorId,
      newValues: JSON.stringify({
        ...values,
        stage: "request_created",
        origin: SCHEDULE_EXCESS,
        scheduleFingerprint: fingerprint,
        excludedIds,
        restDay: input.requiredMinutes === 0,
        periodSnapshot: {
          start: period.startTime,
          end: period.endTime,
          minutes: period.plannedMinutes,
          break: period.breakMinutes,
        },
        sourceSnapshot: {
          costCenterId: period.costCenterId,
          costCenterName: center?.nameAr ?? "مركز غير محدد",
          assignmentStartTime: period.startTime.slice(0, 5),
          assignmentEndTime: period.endTime.slice(0, 5),
          supervisorId: period.supervisorId,
          supervisorName: supervisor?.name ?? "المشرف",
        },
      }),
      reason: values.reasonText,
    });
    await tx.insert(notifications).values({
      userId: period.supervisorId,
      title: "زيادة مخططة تحتاج تبريرك واعتمادك",
      message: `العامل #${input.workerId} بتاريخ ${input.workDate}: ${minutes} دقيقة زائدة. راجع الطلب #${id}.`,
      actionUrl: "/overtime",
      type: "info",
    });
  }
}

/** The worker is already locked. Reconcile only planned shifts affected by this revision. */
export async function reconcileScheduledOvertime(
  tx: PolicyClient,
  settings: typeof workerScheduleSettings.$inferInsert,
  from: string,
  actorId: number,
) {
  const { workerId } = settings;
  const [next] = await tx
    .select({ date: workerOvertimePolicies.effectiveFrom })
    .from(workerOvertimePolicies)
    .where(
      and(
        eq(workerOvertimePolicies.workerId, workerId),
        gt(workerOvertimePolicies.effectiveFrom, from),
      ),
    )
    .orderBy(asc(workerOvertimePolicies.effectiveFrom))
    .limit(1);
  const dates = await tx
    .select({ date: shiftAssignments.workDate })
    .from(shiftAssignments)
    .where(
      and(
        eq(shiftAssignments.workerId, workerId),
        gte(shiftAssignments.workDate, new Date(from)),
        next ? lt(shiftAssignments.workDate, new Date(next.date)) : undefined,
        inArray(shiftAssignments.status, ["planned", "confirmed"]),
      ),
    )
    .groupBy(shiftAssignments.workDate);
  if (!dates.length) return;
  const days = dates.map((d) => d.date.toISOString().slice(0, 10));
  const effective = (
    await getWorkerSettingsByDate(
      tx,
      [
        {
          workerId,
          requiredMinutes: Math.round(
            Number(settings.requiredHoursPerDay) * 60,
          ),
          weeklyRestDay: settings.weeklyRestDay ?? null,
          breakMinutes: settings.breakMinutes ?? null,
        },
      ],
      days,
    )
  ).get(workerId)!;
  const calendar = await tx
    .select({ date: workerCalendar.date, code: dayTypes.code })
    .from(workerCalendar)
    .innerJoin(dayTypes, eq(dayTypes.id, workerCalendar.dayTypeId))
    .where(
      and(
        eq(workerCalendar.workerId, workerId),
        inArray(
          workerCalendar.date,
          dates.map((d) => d.date),
        ),
      ),
    )
    .orderBy(desc(workerCalendar.id));
  for (const workDate of days) {
    const code = calendar.find(
      (c) => c.date.toISOString().slice(0, 10) === workDate,
    )?.code;
    const rest = policyCalendarRest(
      workDate,
      effective.restDays.get(workDate),
      code,
    );
    await syncScheduleExcess(tx, {
      workerId,
      workDate,
      actorId,
      requiredMinutes: rest ? 0 : effective.required.get(workDate)!,
      overtimeMode: effective.overtime.get(workDate)?.mode,
      takeoverEnabled: !rest,
      breakMinutes: effective.breakOverrides.get(workDate) ?? 30,
    });
  }
}

export function scheduleExcessEvent(events: { newValues?: unknown }[]) {
  return events
    .map((e) => auditObject(e.newValues))
    .find((e) => e.origin === SCHEDULE_EXCESS);
}

/** Approval of an in-plan excess must never extend the schedule a second time. */
export async function validateScheduleExcess(
  tx: PolicyClient,
  row: typeof overtimes.$inferSelect,
  event: Record<string, any>,
) {
  const asDate = (value: string | Date) =>
    typeof value === "string"
      ? value.slice(0, 10)
      : value.toISOString().slice(0, 10);
  const workDate = asDate(row.overtimeDate);
  const policy = policyForWeek(
    (await overtimeHistory(tx, [row.workerId], workDate)).get(row.workerId),
    workDate,
  );
  if (policy?.mode === "weekly")
    throw new TRPCError({
      code: "CONFLICT",
      message:
        "تُسوّى زيادة هذا العامل أسبوعيًا. حدّث الجدول لإلغاء الطلب اليومي.",
    });
  const [settings] = await tx
    .select()
    .from(workerScheduleSettings)
    .where(eq(workerScheduleSettings.workerId, row.workerId));
  if (!settings)
    throw new TRPCError({
      code: "CONFLICT",
      message: "إعداد العامل غير مكتمل",
    });
  const required = event.restDay
    ? 0
    : (
        await getEffectiveWorkerMinutesByDate(
          row.workerId,
          [workDate],
          Math.round(Number(settings.requiredHoursPerDay) * 60),
          tx,
        )
      ).get(workDate)!;
  const periods = (
    await tx
      .select()
      .from(shiftAssignments)
      .where(
        and(
          eq(shiftAssignments.workerId, row.workerId),
          eq(shiftAssignments.workDate, row.overtimeDate),
          inArray(shiftAssignments.status, [
            "planned",
            "confirmed",
            "completed",
          ]),
        ),
      )
  )
    .filter((p) => !(event.excludedIds ?? []).includes(p.id))
    .sort(
      (a, b) =>
        shiftInstant(workDate, a.startTime) -
          shiftInstant(workDate, b.startTime) || a.id - b.id,
    );
  const fingerprint = policyContentHash({
    required,
    periods: periods.map((p) => [
      p.id,
      p.startTime,
      p.endTime,
      p.plannedMinutes,
      p.breakMinutes,
      p.supervisorId,
      p.costCenterId,
    ]),
  });
  if (fingerprint !== event.scheduleFingerprint)
    throw new TRPCError({
      code: "CONFLICT",
      message:
        "تغير الجدول أو ساعات العامل؛ احفظ الجدول مجددًا لتحديث طلب الزيادة",
    });
}
