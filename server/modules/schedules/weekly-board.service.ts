import { readStops, isStopped } from "../workers/inactivity";
import { readEditSnapshot } from "./edit-snapshot";
import { readRestPunches } from "../policies/rest-attendance";
import { weeklyPlan } from "../../../shared/weekly-planning";
import { readBreakBook } from "../policies/break-plans";
import { guardStartChanges, readStartEvidence } from "./start-change";
import { temporaryPunchEdit } from "./punch-edit-window";
import { bulkTimes, type BulkTime } from "../../../shared/bulk-shift";
import { readShiftsBiometricEvidence } from "../attendance/attendance.read-model";
import { shiftBounds } from "../shifts/shift-attendance.rules";
import { finishCorrection, prepareApproval, type CorrectionApproval } from "./shift-corrections";
import { allowedIntervalBreak, remainingBreaks, breakConflict } from "../../../shared/paid-breaks";
import { TRPCError } from "@trpc/server";
import { randomUUID } from "node:crypto";
import { and, eq, gte, inArray, isNull, lte, ne, or } from "drizzle-orm";
import {
  attendance,
  auditLogs,
  branches,
  branchLocations,
  departments,
  dayTypes,
  jobTitles,
  locationDepartments,
  locations,
  notifications,
  requests,
  schedulePeriods,
  shiftAssignments,
  shiftTemplates,
  supervisorAssignments,
  timeBalances,
  users,
  workerCalendar,
  workers,
  workerScheduleSettings,
} from "../../../drizzle/schema";
import {
  activeSupervisorLink,
  addCalendarDays,
  directIntervalMinutes,
  intervalWorkMinutes,
  assertOperationalInterval,
  isCalendarDate,
  sundayOf,
  type DirectInterval,
} from "../../../shared/weekly-schedule";
import { getDb } from "../../shared/db";
import { findConflict } from "./assignments.conflict";
import * as rbac from "../../shared/rbac";
import {
  approvedAbsenceForRange,
  type ApprovedAbsence,
  approvedAbsencesForWorkers,
  assertNoPermissionOverlap,
  permissionOverlapMinutes,
  validateApprovedPermissionOverlap,
} from "../leaves/approved-absence";
import { readScheduleExcessBatch, syncScheduleExcess } from "../overtime/schedule-excess";
import { writeBulkSlots, writeBulkBalances } from "./bulk-schedule-writes";
import { sameShiftDay, shiftDaySnapshot, type ShiftDaySnapshot } from "../../../shared/shift-day-snapshot";
import { operationalDate } from "../../../shared/operational-day";
import {
  administrativeRole,
  advanceScheduledStart,
  policyCalendarRest,
  scheduleEditProblem,
} from "../../../shared/policy-scheduling";
import {
  assertPolicyOperationalInterval,
  policyIntervalWorkMinutes,
  deriveMorningTakeover,
  takeoverBackupPair,
} from "../../../shared/work-policy";
import {
  type PolicyClient,
  getWorkerSettingsByDate,
  getPolicyForDate,
  policyContentHash,
  queuePolicyAction,
  queuePolicyActions,
  type PolicyActionInput,
} from "../policies/policy-storage";

export {
  getWeeklyBoardPage,
  getWeeklyBoardExport,
} from "./weekly-board-page.service";
import { getWeeklyBoardComplete } from "./weekly-board-page.service";
import {
  primaryDestination,
  resolveStoredDestination,
  validateWorkDestination,
  type DestinationCatalog,
} from "./work-destination";

type Actor = Pick<
  rbac.AuthorizedUser,
  "id" | "role" | "permissions" | "accessScope"
>;
const activeStatuses = ["planned", "confirmed", "completed"] as const;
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
const ds = (value: string | Date) =>
  typeof value === "string"
    ? value.slice(0, 10)
    : value.toISOString().slice(0, 10);
const date = (value: string) => new Date(`${value}T00:00:00Z`);
function latestCalendar<
  T extends { entry: { workerId: number; date: Date | string; id?: number } },
>(rows: T[]) {
  const latest = new Map<string, T>();
  for (const row of rows) {
    const key = `${row.entry.workerId}:${ds(row.entry.date)}`;
    if (
      !latest.has(key) ||
      (latest.get(key)!.entry.id ?? 0) <= (row.entry.id ?? 0)
    )
      latest.set(key, row);
  }
  return [...latest.values()];
}
function fail(
  message: string,
  code:
    | "BAD_REQUEST"
    | "FORBIDDEN"
    | "CONFLICT"
    | "PRECONDITION_FAILED" = "BAD_REQUEST",
): never {
  throw new TRPCError({ code, message });
}
function assertWeek(weekStart: string) {
  if (!isCalendarDate(weekStart) || sundayOf(weekStart) !== weekStart)
    fail("اختر أسبوعًا يبدأ يوم الأحد");
}
function assertActor(actor: Actor, write = false) {
  if (
    !(write
      ? rbac.hasPermission(actor, rbac.SCHEDULE_UPDATE) ||
        rbac.hasPermission(actor, rbac.SCHEDULE_CREATE)
      : rbac.hasPermission(actor, rbac.SCHEDULE_READ))
  )
    fail("ليس لديك صلاحية استخدام الجدول الأسبوعي", "FORBIDDEN");
}

export async function getWeeklyBoard(actor: Actor, weekStart: string) {
  return getWeeklyBoardComplete(actor, weekStart);
}

export type WeeklyCellChange = {
  copiedWeek?: boolean;
  copiedDuty?: { requiredMinutes: number; includedBreak: number | null };
  workerId: number;
  workDate: string;
  expectedPeriods?: ShiftDaySnapshot;
  targetPeriodId?: number | null;
  intervals: DirectInterval[];
};

type ChangedPeriod = {
  workerId: number;
  workDate: string;
  before: { id: number; startTime: string; endTime: string }[];
  after: DirectInterval[];
};

const punchAllowance = 120 * 60_000;
function quickWindows(changes: ChangedPeriod[], now: number) {
  return changes.flatMap(c => [...c.before, ...c.after]
    .map(p => shiftBounds(c.workDate, p))
    .filter(w => now >= w.start - punchAllowance));
}

// A 04:30 shift can have a 04:20 check-in on the preceding operational date.
// The snapshot only bounds the read. Recheck it under the assignment locks.
async function readQuickEvidence(changes: WeeklyCellChange[]) {
  const now = Date.now();
  const today = operationalDate(now);
  if (changes.some(c => c.workDate < today)) return null;
  const windows = quickWindows(changes.map(c => ({
    ...c,
    before: c.expectedPeriods?.filter(p => p.id === c.targetPeriodId) ?? [],
    after: c.intervals,
  })), now);
  if (!windows.length) return null;
  const start = Math.min(...windows.map(w => w.start)) - punchAllowance;
  return {
    date: today,
    source: await readShiftsBiometricEvidence(
      [changes[0].workerId], operationalDate(start), today, { refresh: true },
    ),
  };
}

// Quick editing is never an approval, including for HR. Check both the stored
// and proposed windows so moving a shift away from a punch cannot hide it.
async function guardQuickEdits(
  tx: PolicyClient,
  changes: ChangedPeriod[],
  employeeId: string,
  evidence: Awaited<ReturnType<typeof readStartEvidence>>,
  allowPunchEdit = false,
) {
  const now = Date.now();
  const today = operationalDate(now);
  if (!allowPunchEdit && changes.some(c => c.workDate < today))
    fail("انتهى يوم العمل. استخدم مسار تصحيح الجدول.", "FORBIDDEN");
  const targets = changes.flatMap(c => c.before.map(a => a.id));
  if (targets.length) {
    const pending = await tx.select({ correctionId: requests.id }).from(requests)
      .where(and(
        inArray(requests.workerId, [...new Set(changes.map(c => c.workerId))]),
        inArray(requests.assignmentId, targets),
        eq(requests.requestType, "correction"),
        eq(requests.status, "pending"),
        isNull(requests.leaveKind),
      )).for("update");
    if (pending.length)
      fail("يوجد طلب تصحيح لهذه الفترة بانتظار القرار.", "CONFLICT");
  }
  if (allowPunchEdit) return;
  const windows = quickWindows(changes, now);
  if (!windows.length) return;
  const records = await tx.select({
    time: attendance.checkInTime, checkout: attendance.checkOutTime,
  }).from(attendance).where(and(
    eq(attendance.workerId, changes[0].workerId),
    gte(attendance.attendanceDate, date(addCalendarDays(today, -1))),
    lte(attendance.attendanceDate, date(addCalendarDays(today, 1))),
  )).for("update");
  const source = evidence?.date === today ? evidence.source : null;
  const entry = (t: number) =>
    t <= now && windows.some(w => t >= w.start - punchAllowance && t < w.end);
  const exit = (t: number) =>
    t <= now && windows.some(w => t > w.start && t <= w.end + punchAllowance);
  const movement = source?.items.some(p => {
    if (p.employeeId !== employeeId) return false;
    const t = Date.parse(p.eventTimeUtc);
    if (p.eventType === "check_in" || p.eventType === "overtime_in") return entry(t);
    if (p.eventType === "check_out" || p.eventType === "overtime_out") return exit(t);
    return (p.eventType === "break_in" || p.eventType === "break_out") &&
      t <= now && windows.some(w => t >= w.start && t <= w.end);
  });
  if (movement || records.some(r => (r.time && entry(r.time.getTime())) ||
      (r.checkout && exit(r.checkout.getTime()))))
    fail("سُجّلت بصمة لهذه الفترة. استخدم طلب تعديل بعد البصمة.", "FORBIDDEN");
  if (source?.state !== "ready" || !source.linkedEmployeeIds.includes(employeeId))
    fail("تعذر التحقق من بصمات الفترة. أعد المحاولة بعد اكتمال القراءة.", "PRECONDITION_FAILED");
}

/** Atomic save: validate the complete proposed roster before changing a single slot. */
export async function approveCorrection(actor:Actor,id:number,note:string) {
  const plan=await prepareApproval(actor,id);
  return persistWeeklyCells(actor,{...plan,reason:note},plan);
}

export function saveWeeklyCells(actor:Actor,input:Parameters<typeof persistWeeklyCells>[1]) {
  return persistWeeklyCells(actor,input);
}

type RestSwap = { workerId: number; restDate: string; workDate: string; periods: ShiftDaySnapshot; reason?: string };
type RestApproval = (tx: PolicyClient) => Promise<void>;

export function swapWeeklyRest(actor: Actor, swap: RestSwap, approve?: RestApproval) {
  const { workerId, restDate, workDate, periods } = swap;
  const supervisorId = periods[0]?.supervisorId;
  const today = operationalDate();
  if (!isCalendarDate(restDate) || !isCalendarDate(workDate) || restDate === workDate ||
      sundayOf(restDate) !== sundayOf(workDate))
    fail("اختر يوم راحة ويوم عمل مختلفين في الأسبوع نفسه.");
  const retro = restDate <= today || workDate <= today;
  if (approve && (!retro || !administrativeRole(actor.role) || !rbac.hasPermission(actor, "schedule:approve")))
    fail("اعتماد التصحيح للشؤون الإدارية فقط.", "FORBIDDEN");
  if (!supervisorId || periods.some(p => p.supervisorId !== supervisorId || (!retro && p.status === "completed")) ||
      (actor.role === "supervisor" && actor.id !== supervisorId) ||
      !rbac.hasPermission(actor, rbac.SCHEDULE_CREATE) || !rbac.hasPermission(actor, rbac.SCHEDULE_UPDATE))
    fail("يلزم أن تكون جميع فترات اليوم تحت إشراف واحد وضمن صلاحياتك.", "FORBIDDEN");
  if (retro && (swap.reason?.trim().length ?? 0) < 3)
    fail("اكتب سبب تبديل الراحة بأثر رجعي.");
  return persistWeeklyCells(actor, {
    weekStart: sundayOf(restDate), supervisorId, reason: retro ? swap.reason!.trim() : "تبديل يوم الراحة بفترات يوم العمل من شفتات",
    changes: [
      { workerId, workDate, expectedPeriods: periods, intervals: [] },
      { workerId, workDate: restDate, expectedPeriods: [], intervals: periods.map(p => ({
        startTime: p.startTime.slice(0,5), endTime: p.endTime.slice(0,5),
        breakMinutes: p.breakMinutes, preserveEndTime: true,
        costCenterId: p.costCenterId ?? undefined, locationId: p.locationId ?? undefined,
        departmentId: p.departmentId ?? undefined, jobTitleId: p.jobTitleId,
      })) },
    ],
  }, undefined, { ...swap, retro, approve });
}

async function persistWeeklyCells(
  actor: Actor,
  input: {
    weekStart: string;
    supervisorId?: number;
    quickEdit?: boolean;
    bulkEdit?: BulkTime & {expectedPublished:boolean};
    initialWeek?: boolean;
    quickSource?: { workDate: string; period: ShiftDaySnapshot[number] };
    confirmedRestDates?: string[];
    changes: WeeklyCellChange[];
    reason?: string;
  },
  correction?:CorrectionApproval,
  swap?: RestSwap & { retro: boolean; approve?: RestApproval },
) {
  const started = performance.now();
  assertActor(actor, true);
  assertWeek(input.weekStart);
  input = {
    ...input,
    changes: input.changes.map((cell) => ({
      ...cell,
      intervals: cell.intervals.map((interval) => ({ ...interval })),
    })),
  };
  const weekEnd = addCalendarDays(input.weekStart, 6),
    ownerId = actor.role === "supervisor" ? actor.id : input.supervisorId;
  if (!ownerId) fail("اختر المشرف المسؤول عن هذه الفترات");
  if (!input.changes.length || input.changes.length > 350)
    fail("حدد يومًا واحدًا على الأقل، وبحد أقصى 350 يوم عمل في الحفظ");
  const source = input.quickSource;
  const bulk = input.bulkEdit;
  if (bulk) {
    assertActor(actor);
    if (!(actor.role === "supervisor" || administrativeRole(actor.role)) ||
        !rbac.hasPermission(actor, rbac.SCHEDULE_UPDATE))
      fail("ليس لديك صلاحية التعديل الجماعي.", "FORBIDDEN");
    if (swap || correction || input.quickEdit || source || input.initialWeek ||
        (!bulk.startTime && !bulk.endTime) || (input.reason?.trim().length ?? 0) < 3 ||
        input.changes.some(c => !c.targetPeriodId || !c.expectedPeriods?.length ||
          c.intervals.length !== 1 || c.copiedWeek || !c.copiedDuty))
      fail("التعديل الجماعي خاص بالفترات الموجودة فقط.");
  }
  if (source && (!input.quickEdit || !isCalendarDate(source.workDate) ||
      sundayOf(source.workDate) !== input.weekStart ||
      input.changes.some(c => c.workDate === source.workDate)))
    fail("اختر فترة أصلية من نفس الأسبوع وفي يوم مختلف عن أيام النسخ.");
  if (input.quickEdit) {
    assertActor(actor);
    if (actor.role !== "supervisor" && !administrativeRole(actor.role))
      fail("ليس لديك صلاحية التعديل السريع.", "FORBIDDEN");
    if (correction || input.changes.length > 7 || input.changes.some(cell =>
      cell.workerId !== input.changes[0].workerId || cell.targetPeriodId === undefined ||
      !cell.expectedPeriods || cell.intervals.length !== 1))
      fail("التعديل السريع يخص عاملًا واحدًا وفترة واحدة لكل يوم.");
  }
  const seen = new Set<string>();
  for (const cell of input.changes) {
    if (
      !isCalendarDate(cell.workDate) ||
      cell.workDate < input.weekStart ||
      cell.workDate > weekEnd
    )
      fail("أحد الأيام خارج الأسبوع المختار");
    const key = `${cell.workerId}:${cell.workDate}`;
    if (seen.has(key)) fail("يوم العامل مكرر في طلب الحفظ");
    seen.add(key);
    if (cell.copiedWeek && !cell.copiedDuty)
      fail("حدّث صفحة الجدول وأعد النسخ لتطبيق ساعات بطاقة العامل.", "CONFLICT");
    if (cell.intervals.length > 6) fail("الحد الأقصى ست فترات للعامل في اليوم");
    for (const interval of cell.intervals) {
      try {
        // Validate clocks before querying the database; the effective policy validates its break later.
        assertOperationalInterval({ ...interval, breakMinutes: 0 });
        if (
          !Number.isInteger(interval.breakMinutes ?? 0) ||
          (interval.breakMinutes ?? 0) < 0 ||
          (interval.breakMinutes ?? 0) > 120
        )
          throw new Error("مدة الراحة غير صحيحة");
      } catch (e) {
        fail((e as Error).message);
      }
    }
  }
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  // The supervisor's own part must be empty. A copied split day may
  // already contain another supervisor's draft, verified again under lock.
  const firstPlan = !!input.initialWeek;
  const sharedCopies = firstPlan ? input.changes.filter(c => c.copiedWeek && c.expectedPeriods?.length) : [];
  if (firstPlan && (actor.role !== "supervisor" || input.quickEdit || correction || swap ||
      input.changes.some(c => !c.expectedPeriods || c.targetPeriodId != null || !c.intervals.length ||
        (c.expectedPeriods.length && (!c.copiedWeek || c.targetPeriodId !== undefined ||
          c.expectedPeriods.some(p => p.supervisorId === ownerId || p.status !== "planned"))))))
    fail("الإعداد الأول متاح للأيام الخالية فقط.", "FORBIDDEN");
  const editDate = operationalDate();
  const override = !swap && !correction && temporaryPunchEdit(actor.role, input.weekStart, editDate) &&
    input.changes.some(c => c.workDate <= editDate) &&
    input.changes.every(c => (bulk || c.workDate <= editDate) && c.expectedPeriods !== undefined) &&
    rbac.hasPermission(actor,rbac.SCHEDULE_UPDATE);
  const retro = swap?.retro;
  const evidenceAt = performance.now();
  const punches = swap && retro && !swap.approve ? await Promise.all([
    readRestPunches(swap.workerId, swap.restDate, true),
    readRestPunches(swap.workerId, swap.workDate, true),
  ]) : null;
  const evidence = override || retro ? null : firstPlan
    ? (sharedCopies.length ? await readStartEvidence(sharedCopies) : null) : input.quickEdit
    ? await readQuickEvidence(input.changes)
    : await readStartEvidence(input.changes);
  const transactionAt = performance.now();
  let entered = transactionAt;
  return db.transaction(async (tx) => {
    entered = performance.now();
    const ids = Array.from(new Set(input.changes.map((c) => c.workerId))).sort(
      (a, b) => a - b,
    );
    // A worker row serializes concurrent changes to shared daily balances.
    const lockedWorkers = await tx
      .select()
      .from(workers)
      .where(inArray(workers.id, ids))
      .orderBy(workers.id)
      .for("update");
    if (
      lockedWorkers.length !== ids.length ||
      lockedWorkers.some((w) => !w.isActive || w.status !== "active")
    )
      fail("أحد العمال غير موجود أو غير نشط");
    const context = !swap && !correction && !firstPlan && (bulk || input.changes.length === 1)
      ? await readEditSnapshot(tx, ownerId, lockedWorkers, input.weekStart, weekEnd,
          input.changes.flatMap(cell => cell.intervals.map(p => p.startTime)))
      : undefined;
    const stops = context?.stops ?? await readStops(tx,ids,input.weekStart,weekEnd);
    if(input.changes.some(c=>isStopped(stops.get(c.workerId),c.workDate)))
      fail("لا يمكن جدولة العامل خلال فترة إيقافه.");
    const [owner] = context ? [context.owner] : await tx
      .select()
      .from(users)
      .where(and(eq(users.id, ownerId), eq(users.isActive, true)));
    if (!owner || !["supervisor", "admin", "hr_admin"].includes(owner.role))
      fail("المشرف المختار غير متاح");
    const links = await tx
      .select()
      .from(supervisorAssignments)
      .where(
        and(
          inArray(supervisorAssignments.workerId, ids),
          eq(supervisorAssignments.supervisorId, ownerId),
        ),
      )
      .for("update");
    for (const cell of input.changes) {
      if (
        !links.some(
          (link) =>
            link.workerId === cell.workerId &&
            activeSupervisorLink(
              {
                effectiveFrom: ds(link.effectiveFrom),
                effectiveTo: link.effectiveTo ? ds(link.effectiveTo) : null,
              },
              cell.workDate,
            ),
        )
      )
        fail(
          "يجب ربط العامل بالمشرف في تاريخ العمل قبل إعداد دوامه",
          "FORBIDDEN",
        );
    }
    const settings = context?.settings ?? await tx
      .select()
      .from(workerScheduleSettings)
      .where(inArray(workerScheduleSettings.workerId, ids));
    const [
      orgBranches,
      orgLocations,
      orgDepartments,
      orgJobTitles,
      orgBranchLocations,
      orgLocationDepartments,
    ] = context?.catalog ?? await Promise.all([
      tx.select().from(branches),
      tx.select().from(locations),
      tx.select().from(departments),
      tx.select().from(jobTitles),
      tx.select().from(branchLocations),
      tx.select().from(locationDepartments),
    ]);
    const catalog: DestinationCatalog = {
      centers: orgBranches,
      locations: orgLocations,
      departments: orgDepartments,
      jobTitles: orgJobTitles,
      branchLocations: orgBranchLocations,
      locationDepartments: orgLocationDepartments,
    };
    const primaries = new Map(
      lockedWorkers.map((worker) => [
        worker.id,
        primaryDestination(
          worker,
          settings.find((config) => config.workerId === worker.id)?.branch,
          catalog,
        ),
      ]),
    );
    if (swap && !retro) {
      const { swapPlannedRest } = await import("../policies/policy-rest");
      await swapPlannedRest(tx, actor, {
        workerId: swap.workerId, originalDate: swap.restDate,
        replacementDate: swap.workDate, reason: input.reason!,
      });
    }
    const readCalendar = async () => latestCalendar(
      await tx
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
            gte(workerCalendar.date, date(input.weekStart)),
            lte(workerCalendar.date, date(weekEnd)),
          ),
        ),
    );
    let calendar = context ? latestCalendar(context.calendar) : retro ? [] : await readCalendar();
    const all = await tx
      .select()
      .from(shiftAssignments)
      .where(
        and(
          inArray(shiftAssignments.workerId, ids),
          gte(
            shiftAssignments.workDate,
            date(addCalendarDays(input.weekStart, -1)),
          ),
          lte(shiftAssignments.workDate, date(addCalendarDays(weekEnd, 1))),
        ),
      )
      .for("update");
    // Compare the full day after taking the worker/assignment locks. Saving a
    // stale modal must never erase a period added by another scheduler.
    if (source) {
      const original = all.find(a =>
        a.id === source.period.id && a.workerId === ids[0] &&
        a.supervisorId === ownerId && ds(a.workDate) === source.workDate &&
        activeStatuses.includes(a.status as (typeof activeStatuses)[number]),
      );
      if (!original)
        fail("لم تعد الفترة الأصلية متاحة للنسخ. حدّث شفتات.", "CONFLICT");
      const resolved = resolveStoredDestination(original, primaries.get(ids[0])!);
      if (!rbac.isCostCenterAllowed(actor, resolved.costCenterId))
        fail("الفترة الأصلية خارج نطاق مراكز التكلفة المتاحة لحسابك.", "FORBIDDEN");
      if (!sameShiftDay([source.period], shiftDaySnapshot([{ ...original, ...resolved }])))
        fail("تغيّرت الفترة الأصلية بعد معاينتها. حدّث شفتات وأعد النسخ.", "CONFLICT");
    }
    const targets = new Map<string, number | null>();
    const existingDays = new Map<string, boolean>();
    for (const cell of input.changes) {
      const { targetPeriodId } = cell;
      if (!bulk && !input.quickEdit && targetPeriodId !== undefined &&
          (input.changes.length !== 1 || !cell.expectedPeriods || correction))
        fail("اختر فترة واحدة من يوم العامل المحدد فقط.");
      if (!cell.expectedPeriods) continue;
      const current = all.filter(a =>
        a.workerId === cell.workerId && ds(a.workDate) === cell.workDate &&
        activeStatuses.includes(a.status as (typeof activeStatuses)[number]),
      ).map(a => ({ ...a, ...resolveStoredDestination(a, primaries.get(a.workerId)!) }));
      const snapshot = shiftDaySnapshot(current);
      if (!sameShiftDay(cell.expectedPeriods, snapshot))
        fail("تغيّر جدول هذا اليوم منذ فتحه. حدّث شفتات وراجع الفترات قبل الحفظ.", "CONFLICT");
      // Do not persist caller-provided snapshots in schedule audit data.
      delete cell.expectedPeriods;
      if (targetPeriodId === undefined) continue;
      const key = `${cell.workerId}:${cell.workDate}`;
      targets.set(key, targetPeriodId);
      const mine = snapshot.filter(p => p.supervisorId === ownerId);
      if (mine.length) existingDays.set(key, mine.every(p => p.status === "planned"));
      if (targetPeriodId === null) {
        if (!input.quickEdit && (snapshot.length || cell.intervals.length !== 1))
          fail("اليوم لم يعد فارغًا، راجع الجدول قبل الإضافة.", "CONFLICT");
        if (mine.length >= 6) fail("الحد الأقصى ست فترات للمشرف في اليوم.");
      } else {
        // Keep every other period (including completed shifts) out of the
        // replacement set, even when it belongs to this same supervisor.
        const index = mine.findIndex(p => p.id === targetPeriodId);
        const removeSelected = override && !input.quickEdit && cell.intervals.length === 0;
        if (index < 0 || (!bulk && !input.quickEdit && !removeSelected && mine.length !== cell.intervals.length) ||
            (!override && mine[index].status === "completed"))
          fail("الفترة المحددة لا تتبع المشرف أو لم تعد قابلة للتعديل.", "CONFLICT");
        if (bulk) {
          const p = mine[index];
          const next = bulkTimes(bulk, p, snapshot.filter(s => s.id !== p.id), cell.copiedDuty!);
          if (typeof next === "string" || next.startTime !== cell.intervals[0].startTime ||
              next.endTime !== cell.intervals[0].endTime)
            fail("تغيّرت أوقات الفترة. راجع التعديل الجماعي.", "CONFLICT");
          cell.intervals = [{ ...next, preserveEndTime: true, breakMinutes: p.breakMinutes,
            costCenterId: p.costCenterId ?? undefined, locationId: p.locationId ?? undefined,
            departmentId: p.departmentId ?? undefined, jobTitleId: p.jobTitleId }];
        } else if (!input.quickEdit && !removeSelected) cell.intervals = [cell.intervals[index]];
      }
    }
    const old = all.filter((a) => {
      const key = `${a.workerId}:${ds(a.workDate)}`;
      const target = targets.get(key);
      return (
        (!correction || a.id === correction.assignmentId) &&
        (target === undefined || a.id === target) &&
        a.supervisorId === ownerId &&
        seen.has(key) &&
        activeStatuses.includes(a.status as any)
      );
    });
    if(correction) {
      await finishCorrection(tx,actor,correction.requestId,input.reason!,{plan:correction,original:old[0]});
    }
    const policyByDate = new Map<
      string,
      Awaited<ReturnType<typeof getPolicyForDate>>
    >();
    const policyAt = async (workDate: string) => {
      if (!policyByDate.has(workDate))
        policyByDate.set(workDate, await getPolicyForDate(workDate, tx));
      return policyByDate.get(workDate)!;
    };
    const defaults = settings.map(s=>({
      workerId:s.workerId, requiredMinutes:Math.round(Number(s.requiredHoursPerDay)*60),
      weeklyRestDay:s.weeklyRestDay??null, breakMinutes:s.breakMinutes??null
    }));
    const weekDates=Array.from({length:7},(_,index)=>addCalendarDays(input.weekStart,index));
    if (bulk || context) {
      // A version governs all dates back to its effective date. Cross a
      // midweek revision only by reading the earlier version under this tx.
      let version = await policyAt(weekEnd);
      for (const day of [...weekDates].reverse()) {
        if (version && day < version.effectiveFrom) version = await policyAt(day);
        policyByDate.set(day, version);
      }
    }
    const effective=await getWorkerSettingsByDate(tx,defaults,weekDates,context?.history);
    const book = context?.book ?? await readBreakBook(tx, ids, input.weekStart, weekEnd);
    const breakMinutesByWorkerDate = new Map<string, number[]>();
    const slotsAt = async (workerId: number, workDate: string) => {
      const key = `${workerId}:${workDate}`;
      if (!breakMinutesByWorkerDate.has(key)) {
        const policy = await policyAt(workDate);
        const override = policy ? effective.get(workerId)?.breakOverrides.get(workDate) : null;
        breakMinutesByWorkerDate.set(
          key,
          policy ? book.plan(workerId, workDate, override, policy.rules).slots : [30],
        );
      }
      return breakMinutesByWorkerDate.get(key)!;
    };
    const breakAt = async (workerId: number, workDate: string, requested?:number) =>
      allowedIntervalBreak(await slotsAt(workerId,workDate), requested);
    const today = operationalDate();
    const sharedDays = new Set(sharedCopies.map(c => `${c.workerId}:${c.workDate}`));
    if (override && (today !== editDate || !temporaryPunchEdit(actor.role, input.weekStart, today)))
      fail("انتهى السماح المؤقت. حدّث الجدول.", "FORBIDDEN");
    if (firstPlan && (input.weekStart !== sundayOf(today) ||
        all.some(a => seen.has(`${a.workerId}:${ds(a.workDate)}`) &&
          !(sharedDays.has(`${a.workerId}:${ds(a.workDate)}`) && a.status === "planned" && a.supervisorId !== ownerId) &&
          !(override && a.status === "cancelled" && a.supervisorId === ownerId))))
      fail("سبق تسجيل دوام لأحد الأيام أو تغيّر الأسبوع. حدّث الجدول واستخدم مسار التعديل.", "CONFLICT");
    const controlPolicy = await policyAt(today);
    // Recheck the week status under the period lock before writing.
    const futureWeek = input.weekStart > sundayOf(today);
    let requiresDraft = !!swap && futureWeek;
    const policyChanges = [] as WeeklyCellChange[];
    for (const cell of input.changes) {
      const policy = await policyAt(cell.workDate);
      const prior = old
        .filter(
          (assignment) =>
            assignment.workerId === cell.workerId &&
            ds(assignment.workDate) === cell.workDate,
        )
        .sort((a, b) => a.startTime.localeCompare(b.startTime));
      if (policy || controlPolicy) {
        policyChanges.push(cell);
        const plannedDay = existingDays.get(`${cell.workerId}:${cell.workDate}`);
        const existing = prior.length > 0 || plannedDay !== undefined;
        const draft = futureWeek && existing && (plannedDay ?? prior.every(a => a.status === "planned"));
        if (actor.role === "supervisor" && draft) requiresDraft = true;
        const problem = scheduleEditProblem({
          role: actor.role,
          workDate: cell.workDate,
          today,
          existing, draft, initialWeek: firstPlan, temporaryPunchEdit: override,
          // Only an explicit replacement of an owned, locked row qualifies.
          // Appending, copying, cancelling and swapping rest days keep their own rules.
          selectedConfirmedPeriod: !source && !swap && !cell.copiedWeek &&
            cell.intervals.length === 1 && prior.length === 1 &&
            prior[0].id === cell.targetPeriodId && prior[0].status === "confirmed",
          reason: input.reason,
        });
        if (problem && !retro) fail(problem, "FORBIDDEN");
        if (prior.length === cell.intervals.length)
          cell.intervals = cell.intervals.map((interval) => {
            if (interval.preserveEndTime) return interval;
            const matchingEnd = prior.filter(
              (previous) =>
                previous.endTime.slice(0, 5) === interval.endTime &&
                (previous.breakMinutes ?? 0) === (interval.breakMinutes ?? 0),
            );
            return matchingEnd.length === 1
              ? advanceScheduledStart(
                  {
                    startTime: matchingEnd[0].startTime.slice(0, 5),
                    endTime: matchingEnd[0].endTime.slice(0, 5),
                  },
                  interval,
                )
              : interval;
          });
      }
      for (const interval of cell.intervals) {
        try {
          if (policy)
            assertPolicyOperationalInterval(
              interval,
              await breakAt(cell.workerId, cell.workDate, interval.breakMinutes),
            );
          else assertOperationalInterval(interval);
        } catch (error) {
          fail((error as Error).message);
        }
      }
    }
    if (
      actor.role === "supervisor" &&
      !bulk && !swap && !firstPlan && new Set(policyChanges.map((cell) => cell.workDate)).size > 1
    ) {
      const initialFutureWeek =
        futureWeek && old.every(assignment => assignment.status === "planned");
      if (!initialFutureWeek)
        fail(
          "تعديل المشرف يخص يومًا مختارًا واحدًا في كل عملية حفظ",
          "FORBIDDEN",
        );
    }
    // A linked supervisor may schedule their shared worker into an allowed center,
    // even when the worker's primary employment belongs to another center.
    // Other scoped users must already have a primary or an actual assignment in scope.
    if (actor.role !== "admin" && actor.accessScope != null) {
      if (!actor.accessScope.costCenterIds.length)
        fail("لا توجد مراكز تكلفة مسموحة لهذا الحساب", "FORBIDDEN");
      if (actor.role !== "supervisor")
        for (const workerId of ids) {
          if (
            !rbac.isCostCenterAllowed(
              actor,
              primaries.get(workerId)!.costCenterId,
            ) &&
            !all.some(
              (assignment) =>
                assignment.workerId === workerId &&
                ds(assignment.workDate) >= input.weekStart &&
                ds(assignment.workDate) <= weekEnd &&
                activeStatuses.includes(assignment.status as any) &&
                rbac.isCostCenterAllowed(
                  actor,
                  resolveStoredDestination(assignment, primaries.get(workerId)!)
                    .costCenterId,
                ),
            )
          )
            fail("العامل خارج نطاق مراكز التكلفة المتاحة لحسابك", "FORBIDDEN");
        }
      if (
        old.some(
          (assignment) =>
            !rbac.isCostCenterAllowed(
              actor,
              resolveStoredDestination(
                assignment,
                primaries.get(assignment.workerId)!,
              ).costCenterId,
            ),
        )
      )
        fail(
          "هذا اليوم يتضمن فترات لك في مركز خارج نطاقك؛ تحتاج الإدارة إلى تعديل هذا اليوم",
          "FORBIDDEN",
        );
    }
    const destinations = new Map<
      DirectInterval,
      ReturnType<typeof validateWorkDestination>
    >();
    for (const cell of input.changes)
      for (const interval of cell.intervals)
        destinations.set(
          interval,
          validateWorkDestination(
            actor,
            interval,
            primaries.get(cell.workerId)!,
            catalog,
            cell.workDate,
          ),
        );
    for (const cell of input.changes) {
      const existing = old.some(
        (a) => a.workerId === cell.workerId && ds(a.workDate) === cell.workDate,
      );
      if (existing && !rbac.hasPermission(actor, rbac.SCHEDULE_UPDATE))
        fail("ليس لديك صلاحية تعديل فترات محفوظة", "FORBIDDEN");
      if (
        !existing &&
        cell.intervals.length &&
        !rbac.hasPermission(actor, rbac.SCHEDULE_CREATE)
      )
        fail("ليس لديك صلاحية إضافة فترات جديدة", "FORBIDDEN");
    }
    const changedPeriods: ChangedPeriod[] = input.changes.map(cell => ({
      workerId: cell.workerId, workDate: cell.workDate, after: cell.intervals,
      before: old.filter(a => a.workerId === cell.workerId && ds(a.workDate) === cell.workDate),
    }));
    const guarded = firstPlan ? changedPeriods.filter(c => sharedDays.has(`${c.workerId}:${c.workDate}`)) : changedPeriods;
    const startApprovals = input.quickEdit || override || retro || !guarded.length ? [] : await guardStartChanges(
      tx, actor.role, input.reason, guarded, lockedWorkers, evidence,
    );
    if (swap && retro) {
      // The only editable data is the date of the complete, locked day above.
      // Even a pending request must match both snapshots and the caller's scope.
      await guardQuickEdits(tx, changedPeriods, lockedWorkers[0].employeeId, null, true);
      if (swap.approve) await swap.approve(tx);
      else {
        const { swapPlannedRest } = await import("../policies/policy-rest");
        const move = await swapPlannedRest(tx, actor, {
          workerId: swap.workerId, originalDate: swap.restDate,
          replacementDate: swap.workDate, reason: input.reason!,
        }, { periods: swap.periods, source: punches![0], target: punches![1], periodId: old[0].periodId });
        if (move.status === "pending")
          return { savedCells: 0, periodId: old[0].periodId, notifiedSupervisors: 0, pendingReview: true };
      }
      calendar = await readCalendar();
    }
    if (
      !retro && !override && old.some(
        (a) =>
          a.status === "completed" &&
          !(
            (correction || policyByDate.get(ds(a.workDate)) || controlPolicy) &&
            ["admin", "hr_admin"].includes(actor.role) &&
            ds(a.workDate) <= today &&
            (input.reason?.trim().length ?? 0) >= 3
          ),
      )
    )
      fail("لا يمكن تغيير فترة منفذة من شاشة الجدولة", "PRECONDITION_FAILED");
    if (input.changes.some(cell => {
      const prior = old.filter(a => a.workerId === cell.workerId && ds(a.workDate) === cell.workDate);
      return prior.some(a => !cell.intervals.some(i =>
        i.startTime.slice(0,5) === a.startTime.slice(0,5) && i.endTime.slice(0,5) === a.endTime.slice(0,5)));
    }) && (input.reason?.trim().length ?? 0) < 3)
      fail("اكتب سبب تعديل مواعيد الدوام أو حذف الفترة");
    const oldIds = new Set(old.map((a) => a.id));
    const proposed: Array<{
      id: number;
      workerId: number;
      workDate: string;
      startTime: string;
      endTime: string;
      crossesMidnight: boolean;
      plannedMinutes: number;
      breakMinutes?: number;
    }> = all
      .filter(
        (a) => !oldIds.has(a.id) && activeStatuses.includes(a.status as any),
      )
      .map((a) => ({
        ...a,
        workDate: ds(a.workDate),
        startTime: a.startTime.slice(0, 5),
        endTime: a.endTime.slice(0, 5),
      }));
    const templates = context?.templates ?? await tx
      .select()
      .from(shiftTemplates)
      .where(eq(shiftTemplates.isActive, true));
    const noApprovals = context && !context.hasApprovals;
    const weekAbsences = noApprovals ? new Map<number, ApprovedAbsence>() : bulk
      ? await approvedAbsencesForWorkers(ids, input.weekStart, weekEnd, tx)
      : undefined;
    const excessContext = new Map<
      string,
      {
        requiredMinutes: number;
        takeoverEnabled: boolean;
        breakMinutes: number;
      }
    >();
    const confirmedRestDates: string[] = [];
    for (const cell of input.changes) {
      const config = settings.find((s) => s.workerId === cell.workerId);
      if (!config)
        fail("أكمل ساعات العامل ويوم راحته في بطاقته قبل إعداد الجدول");
      const policy = await policyAt(cell.workDate);
      const dailySlots = await slotsAt(cell.workerId, cell.workDate);
      const effectiveBreak = dailySlots[0] ?? 0;
      const workerSettings=effective.get(cell.workerId)!;
      const effectiveRequired=workerSettings.required.get(cell.workDate)!;
      if (cell.copiedDuty && (cell.copiedDuty.requiredMinutes !== effectiveRequired ||
          cell.copiedDuty.includedBreak !== (workerSettings.breakOverrides.get(cell.workDate) ?? null)))
        fail(bulk ? "تغيّرت ساعات البطاقة أو الاستراحة. حدّث المعاينة." :
          "تغيّرت ساعات بطاقة العامل أو استراحته بعد النسخ. حدّث الجدول وأعد النسخ.", "CONFLICT");
      const effectiveRest=workerSettings.restDays.get(cell.workDate);
      if (weekAbsences) {
        const permissions = weekAbsences.get(cell.workerId)?.permissions ?? [];
        assertNoPermissionOverlap(permissions.filter(p => p.workDate === cell.workDate), cell.intervals);
      } else {
        await validateApprovedPermissionOverlap(cell.workerId, cell.workDate, cell.intervals, tx);
      }
      const dayCalendar = calendar.filter(
        (entry) =>
          entry.entry.workerId === cell.workerId &&
          ds(entry.entry.date) === cell.workDate,
      );
      const leaveBlocked = dayCalendar.some(
        (entry) =>
          blockingCodes.has(entry.code.toUpperCase()) &&
          !["REST", "REST_DAY", "WEEKLY_REST"].includes(
            entry.code.toUpperCase(),
          ),
      );
      if (
        cell.intervals.length &&
        (policy
          ? leaveBlocked
          : policyCalendarRest(cell.workDate, effectiveRest, dayCalendar.at(-1)?.code) ||
            calendar.some(
              (c) =>
                c.entry.workerId === cell.workerId &&
                ds(c.entry.date) === cell.workDate &&
                blockingCodes.has(c.code.toUpperCase()),
            ))
      )
        fail(
          "لا يمكن إضافة دوام في يوم الراحة أو الإجازة. عدّل الراحة أو الإجازة أولًا",
          "CONFLICT",
        );
      const candidates = cell.intervals.map((interval, index) => ({
        ...interval,
        id: -proposed.length - index - 1,
        workerId: cell.workerId,
        plannedMinutes: policy
          ? policyIntervalWorkMinutes(interval, allowedIntervalBreak(dailySlots, interval.breakMinutes))
          : intervalWorkMinutes(interval),
        workDate: cell.workDate,
        crossesMidnight: interval.endTime < interval.startTime,
      }));
      const dayPlans = [
        ...proposed.filter(
          (assignment) =>
            assignment.workerId === cell.workerId &&
            assignment.workDate === cell.workDate,
        ),
        ...candidates,
      ];
      const dayCode = dayCalendar.at(-1)?.code;
      const isRest = policyCalendarRest(cell.workDate, effectiveRest, dayCode);
      if (bulk && (isRest || leaveBlocked || workerSettings.compensated?.has(cell.workDate)))
        fail("تغيّرت الراحة أو الإجازة. حدّث المعاينة قبل الحفظ.", "CONFLICT");
      if (firstPlan && (isRest || leaveBlocked))
        fail("الإعداد الأول لا يحوّل الراحة أو الإجازة إلى يوم عمل.", "CONFLICT");
      if (swap && (isRest !== (cell.workDate === swap.workDate) || leaveBlocked))
        fail("تغير تقويم العامل. راجع اليومين قبل التبديل.", "CONFLICT");
      if (isRest && cell.copiedWeek)
        fail("تغيّر يوم الراحة منذ النسخ. حدّث الجدول وراجع الفترات.", "CONFLICT");
      if (input.quickEdit && isRest) {
        if (!input.confirmedRestDates?.includes(cell.workDate))
          fail(`يوم ${cell.workDate} راحة أسبوعية. أكّد العمل في يوم الراحة قبل الحفظ.`, "CONFLICT");
        confirmedRestDates.push(cell.workDate);
      }
      excessContext.set(`${cell.workerId}:${cell.workDate}`, {
        requiredMinutes: isRest ? 0 : effectiveRequired,
        takeoverEnabled: Boolean(policy && !isRest),
        breakMinutes: effectiveBreak,
      });
      const takeover =
        policy && !isRest
          ? deriveMorningTakeover(dayPlans, effectiveRequired, effectiveBreak)
          : null;
      const backupIds = new Set(takeover?.backupEveningPeriodIds ?? []);
      if ((bulk || input.quickEdit || override || cell.copiedWeek) && policy && !isRest) {
        // Changing the morning can activate or release another supervisor's
        // evening without writing that row. Protect only affected siblings.
        const before = all.filter(a => a.workerId === cell.workerId &&
          ds(a.workDate) === cell.workDate &&
          activeStatuses.includes(a.status as (typeof activeStatuses)[number]));
        const previous = deriveMorningTakeover(before, effectiveRequired, effectiveBreak);
        const priorBackupIds = new Set(previous?.backupEveningPeriodIds ?? []);
        if ((bulk || input.quickEdit) && ((cell.targetPeriodId && priorBackupIds.has(cell.targetPeriodId)) ||
            candidates.some(c => backupIds.has(c.id))))
          fail("راجع توزيع اليوم قبل تعديل الفترة الاحتياطية.", "CONFLICT");
        const affected = before.filter(a => priorBackupIds.has(a.id) !== backupIds.has(a.id));
        if (bulk && affected.some(a => a.id !== cell.targetPeriodId))
          fail("راجع توزيع الفترات المتعددة لهذا العامل قبل الحفظ.", "CONFLICT");
        if ((override || cell.copiedWeek) && affected.some(a => a.supervisorId !== ownerId))
          fail("هذا التعديل سيغير حالة فترة مشرف آخر. راجع توزيع اليوم.", "FORBIDDEN");
        if (affected.some(a => a.status === "completed"))
          fail("لا يمكن تغيير حالة فترة مسائية منفذة.", "CONFLICT");
        if (affected.length) changedPeriods.push({
          workerId: cell.workerId, workDate: cell.workDate, before: affected, after: [],
        });
      }
      for (const candidate of candidates) {
        if (
          findConflict(
            candidate,
            proposed.filter(
              (a) =>
                a.workerId === cell.workerId &&
                !(
                  a.workDate === cell.workDate &&
                  takeoverBackupPair(candidate.id, a.id, takeover)
                ),
            ),
          )
        )
          fail(
            `تداخل فترات العامل يوم ${cell.workDate}، بما فيها فترات المشرفين الآخرين`,
            "CONFLICT",
          );
        proposed.push(candidate);
      }
      const committed = proposed
        .filter(
          (a) =>
            a.workerId === cell.workerId &&
            a.workDate === cell.workDate &&
            !backupIds.has(a.id),
        );
      if (!remainingBreaks(dailySlots, committed))
        fail(breakConflict(cell.workDate, dailySlots), "CONFLICT");
      const allowed = Array.isArray(config.allowedShifts)
        ? config.allowedShifts.map(String)
        : [];
      if (
        allowed.length &&
        cell.intervals.some(
          (interval) =>
            !templates.some(
              (t) =>
                t.startTime.slice(0, 5) === interval.startTime &&
                t.endTime.slice(0, 5) === interval.endTime &&
                (t.breakMinutes ?? 0) === (interval.breakMinutes ?? 0) &&
                (!t.departmentId ||
                  t.departmentId ===
                    destinations.get(interval)!.departmentId) &&
                (!t.effectiveFrom || ds(t.effectiveFrom) <= cell.workDate) &&
                (!t.effectiveTo || ds(t.effectiveTo) >= cell.workDate) &&
                (allowed.includes(String(t.id)) || allowed.includes(t.code)),
            ),
        )
      )
        fail(
          "للعامل ورديات مسموحة محددة؛ اختر أوقات إحدى هذه الورديات أو عدّل الإعداد من الإدارة",
          "CONFLICT",
        );
    }
    if (bulk)
      // Start changes were checked per worker above. Also block pending corrections.
      await guardQuickEdits(tx, changedPeriods, lockedWorkers[0].employeeId, null, true);
    else if (input.quickEdit || (swap && !retro) || override)
      await guardQuickEdits(tx, changedPeriods, lockedWorkers[0].employeeId, evidence, override);
    // Period management is hidden from the day-to-day editor.
    const overlaps = await tx
      .select()
      .from(schedulePeriods)
      .where(
        and(
          lte(schedulePeriods.startDate, date(weekEnd)),
          gte(schedulePeriods.endDate, date(input.weekStart)),
          ne(schedulePeriods.status, "cancelled"),
        ),
      )
      .for("update");
    let period = overlaps.find(
      (p) => ds(p.startDate) <= input.weekStart && ds(p.endDate) >= weekEnd,
    );
    if (overlaps.length && (!period || overlaps.length > 1))
      fail(
        "توجد فترات متداخلة أو تغطي جزءًا من الأسبوع؛ راجع الإدارة قبل الحفظ",
        "CONFLICT",
      );
    if (period && !["draft", "published"].includes(period.status) && !(swap?.approve && period.status === "locked"))
      fail("هذا الأسبوع مقفل أو مؤرشف ولا يقبل التعديل", "PRECONDITION_FAILED");
    if (bulk && (!period || bulk.expectedPublished !== (period.status === "published")))
      fail("تغيّرت حالة نشر الأسبوع. حدّث المعاينة.", "CONFLICT");
    if (correction && !period) fail("لم يعد الجدول متاحًا لاعتماد الطلب","CONFLICT");
    if (requiresDraft && period?.status !== "draft")
      fail("لم يعد الأسبوع مسودة قابلة للتعديل. حدّث شفتات.", "CONFLICT");
    if (firstPlan && period && period.status !== "draft")
      fail("سبق اعتماد الأسبوع. استخدم مسار تعديل الجدول المعتمد.", "CONFLICT");
    const directEdit = !!override && period?.status === "published" &&
      input.changes.every(c => c.workDate <= today);
    if (!correction && !retro && !directEdit && period?.status === "published") {
      await tx
        .update(schedulePeriods)
        .set({ status: "draft", publishedBy: null, publishedAt: null })
        .where(eq(schedulePeriods.id, period.id));
    }
    if (old.some((a) => period && a.periodId !== period.id))
      fail("الفترات الحالية مرتبطة بجدول آخر؛ راجع الإدارة", "CONFLICT");
    if (!period) {
      const [inserted] = await tx
        .insert(schedulePeriods)
        .values({
          name: `أسبوع ${input.weekStart}`,
          startDate: date(input.weekStart),
          endDate: date(weekEnd),
          createdBy: actor.id,
        })
        .$returningId();
      [period] = await tx
        .select()
        .from(schedulePeriods)
        .where(eq(schedulePeriods.id, inserted.id));
    }
    // Keep history and reuse an owned unique slot when its start time stays unchanged.
    const cancelled = context ? old.filter(row => !input.changes.some(cell =>
      cell.workerId === row.workerId && cell.workDate === ds(row.workDate) &&
      cell.intervals.some(p => p.startTime === row.startTime.slice(0, 5))
    )) : old;
    if (cancelled.length && (!correction || !input.changes[0].intervals.length))
      await tx
        .update(shiftAssignments)
        .set({
          status: "cancelled",
          cancelReason: correction || override || retro ? input.reason ?? "تعديل الجدول الأسبوعي" : "تعديل الجدول الأسبوعي",
          updatedBy: actor.id,
        })
        .where(
          inArray(
            shiftAssignments.id,
            cancelled.map((a) => a.id),
          ),
        );
    const slotWrites: (typeof shiftAssignments.$inferInsert)[] = [];
    const findTemplate = (cell: WeeklyCellChange, interval: DirectInterval) => {
        const config = settings.find((s) => s.workerId === cell.workerId)!;
        const allowed = Array.isArray(config.allowedShifts)
          ? config.allowedShifts.map(String)
          : [];
        const destination = destinations.get(interval)!;
        const departmentId = destination.departmentId;
        return templates.find(
          (t) =>
            t.startTime.slice(0, 5) === interval.startTime &&
            t.endTime.slice(0, 5) === interval.endTime &&
            (t.breakMinutes ?? 0) === (interval.breakMinutes ?? 0) &&
            (!t.departmentId || t.departmentId === departmentId) &&
            (!t.effectiveFrom || ds(t.effectiveFrom) <= cell.workDate) &&
            (!t.effectiveTo || ds(t.effectiveTo) >= cell.workDate) &&
            (!allowed.length ||
              allowed.includes(String(t.id)) ||
              allowed.includes(t.code)),
        );
    };
    const directTemplate = (interval: DirectInterval) => ({
      code: `DIRECT_${interval.startTime.replace(":", "")}_${interval.endTime.replace(":", "")}${interval.breakMinutes ? `_B${interval.breakMinutes}` : ""}`,
      nameAr: `${interval.startTime} — ${interval.endTime}`,
      nameEn: `${interval.startTime} - ${interval.endTime}`,
      startTime: interval.startTime,
      endTime: interval.endTime,
      durationMinutes: directIntervalMinutes(interval),
      breakMinutes: interval.breakMinutes ?? 0,
      crossesMidnight: interval.endTime < interval.startTime,
      createdBy: actor.id,
    });
    const bulkTemplates = new Map<string, typeof shiftTemplates.$inferSelect>();
    if (bulk) {
      const missing = new Map<string, ReturnType<typeof directTemplate>>();
      for (const cell of input.changes) {
        const interval = cell.intervals[0];
        if (findTemplate(cell, interval)) continue;
        const row = directTemplate(interval);
        missing.set(row.code, row);
      }
      if (missing.size) {
        await tx.insert(shiftTemplates).values([...missing.values()].sort((a,b)=>a.code.localeCompare(b.code)))
          .onDuplicateKeyUpdate({set:{isActive:true}});
        const rows = await tx.select().from(shiftTemplates)
          .where(inArray(shiftTemplates.code, [...missing.keys()])).for("update");
        for (const row of rows) bulkTemplates.set(row.code,row);
      }
    }
    for (const cell of input.changes)
      for (const interval of cell.intervals) {
        const destination = destinations.get(interval)!;
        let template = findTemplate(cell, interval);
        if (!template && bulk) {
          template = bulkTemplates.get(directTemplate(interval).code);
          if (!template) fail("تعذّر تحديد فترة الدوام. حدّث المعاينة.", "CONFLICT");
        }
        if (!template) {
          const row = directTemplate(interval);
          await tx
            .insert(shiftTemplates)
            .values(row)
            .onDuplicateKeyUpdate({ set: { isActive: true } });
          [template] = await tx
            .select()
            .from(shiftTemplates)
            .where(eq(shiftTemplates.code, row.code));
          templates.push(template);
        }
        const matchingSlot = all.find(
          (a) =>
            a.workerId === cell.workerId &&
            ds(a.workDate) === cell.workDate &&
            a.startTime.slice(0, 5) === interval.startTime,
        );
        if(correction && matchingSlot && matchingSlot.id!==correction.assignmentId)
          fail("يوجد سجل آخر بنفس بداية الفترة. راجع الموعد قبل الاعتماد","CONFLICT");
        const slot = correction ? old[0] : matchingSlot;
        if (cell.targetPeriodId !== undefined && slot && !oldIds.has(slot.id) &&
            slot.status !== "cancelled")
          fail("وقت البداية مستخدم لفترة أخرى، راجع الفترات.", "CONFLICT");
        const values = {
          periodId: period.id,
          workerId: cell.workerId,
          shiftTemplateId: template.id,
          supervisorId: ownerId,
          ...destination,
          workDate: date(cell.workDate),
          startTime: interval.startTime,
          endTime: interval.endTime,
          crossesMidnight: interval.endTime < interval.startTime,
          plannedMinutes: policyByDate.get(cell.workDate)
            ? policyIntervalWorkMinutes(
                interval,
                await breakAt(cell.workerId, cell.workDate, interval.breakMinutes),
              )
            : intervalWorkMinutes(interval),
          breakMinutes: interval.breakMinutes ?? 0,
          status: correction ? old[0].status : directEdit || (retro && period.status !== "draft") ? "confirmed" as const : "planned" as const,
          cancelReason: null,
          updatedBy: actor.id,
        };
        if (slot) {
          if (
            slot.supervisorId !== ownerId ||
            (slot.status === "completed" && !(override && oldIds.has(slot.id)) &&
              !(
                (correction || policyByDate.get(cell.workDate) || controlPolicy) &&
                ["admin", "hr_admin"].includes(actor.role) &&
                cell.workDate <= today &&
                (input.reason?.trim().length ?? 0) >= 3
              )) ||
            slot.status === "transferred"
          )
            fail(
              "يوجد سجل محفوظ بنفس بداية الفترة؛ اختر وقتًا آخر أو راجع الإدارة",
              "CONFLICT",
            );
          if (bulk) slotWrites.push({ ...values, id: slot.id, createdBy: slot.createdBy });
          else await tx.update(shiftAssignments).set(values).where(eq(shiftAssignments.id, slot.id));
        } else if (bulk) {
          slotWrites.push({ ...values, createdBy: actor.id });
        } else
          await tx
            .insert(shiftAssignments)
            .values({ ...values, createdBy: actor.id });
      }
    if (bulk) await writeBulkSlots(tx, slotWrites);
    // Read back generated IDs once. Overtime covers the whole worker-day,
    // whereas balances include only rows belonging to the selected period.
    const savedSlots = bulk || context ? await tx.select().from(shiftAssignments).where(and(
      inArray(shiftAssignments.workerId, ids),
      inArray(shiftAssignments.status, [...activeStatuses]),
      or(eq(shiftAssignments.periodId, period.id), and(
        gte(shiftAssignments.workDate, date(input.weekStart)),
        lte(shiftAssignments.workDate, date(weekEnd)),
      )),
    )).for("update") : undefined;
    const batchExcess = savedSlots ? await readScheduleExcessBatch(tx, input.changes, savedSlots) : undefined;
    for (const cell of input.changes) {
      const excessInput = {
        overtimeMode:effective.get(cell.workerId)?.overtime?.get(cell.workDate)?.mode,
        workerId: cell.workerId,
        workDate: cell.workDate,
        actorId: actor.id,
        ...excessContext.get(`${cell.workerId}:${cell.workDate}`)!,
      };
      if (batchExcess) await syncScheduleExcess(tx, excessInput, batchExcess.get(`${cell.workerId}:${cell.workDate}`)!);
      else await syncScheduleExcess(tx, excessInput);
    }
    // Read dated settings once for the entire batch. Legacy multi-week
    // schedules also need the days outside the edited week.
    const balanceDates: string[] = [];
    for (let cursor=ds(period.startDate);cursor<=ds(period.endDate);cursor=addCalendarDays(cursor,1)) balanceDates.push(cursor);
    for (const cursor of balanceDates) await policyAt(cursor);
    const extended = balanceDates.some(day=>!weekDates.includes(day));
    const balanceSettings = extended ? await getWorkerSettingsByDate(tx,defaults,balanceDates) : effective;
    const balanceBook = extended ? await readBreakBook(tx,ids,ds(period.startDate),ds(period.endDate)) : book;
    const balanceWrites: (typeof timeBalances.$inferInsert)[] = [];
    // Period-specific exemptions may reference the changed planned minutes.
    const balanceAbsences = noApprovals && !extended ? weekAbsences : bulk
      ? await approvedAbsencesForWorkers(ids, ds(period.startDate), ds(period.endDate), tx)
      : undefined;
    for (const workerId of ids) {
      const periodCalendar = (bulk || context) && !extended ? calendar.filter(row => row.entry.workerId === workerId) : latestCalendar(
        await tx
          .select({ entry: workerCalendar, code: dayTypes.code })
          .from(workerCalendar)
          .innerJoin(dayTypes, eq(dayTypes.id, workerCalendar.dayTypeId))
          .where(
            and(
              eq(workerCalendar.workerId, workerId),
              gte(workerCalendar.date, period.startDate),
              lte(workerCalendar.date, period.endDate),
            ),
          ),
      );
      const {required:effectiveRequiredByDate,restDays:effectiveRestByDate,breakOverrides} = balanceSettings.get(workerId)!;
      const workingDate = (cursor: string) => {
        const entries = periodCalendar.filter(
          (entry) => ds(entry.entry.date) === cursor,
        );
        if (policyByDate.get(cursor)) {
          if (
            entries.some(
              (entry) =>
                blockingCodes.has(entry.code.toUpperCase()) &&
                !["REST", "REST_DAY", "WEEKLY_REST"].includes(
                  entry.code.toUpperCase(),
                ),
            )
          )
            return false;
          const code =
            entries.find(
              (entry) => entry.code.toUpperCase() === "WORKDAY_OVERRIDE",
            )?.code ?? entries.at(-1)?.code;
          return !policyCalendarRest(
            cursor,
            effectiveRestByDate.get(cursor),
            code,
          );
        }
        return (
          !policyCalendarRest(cursor, effectiveRestByDate.get(cursor), entries.at(-1)?.code) &&
          !entries.some((entry) => blockingCodes.has(entry.code.toUpperCase()))
        );
      };
      const current = savedSlots
        ? savedSlots.filter(p => p.workerId === workerId && p.periodId === period.id)
        : await tx
        .select()
        .from(shiftAssignments)
        .where(
          and(
            eq(shiftAssignments.periodId, period.id),
            eq(shiftAssignments.workerId, workerId),
            inArray(shiftAssignments.status, [...activeStatuses]),
          ),
        );
      const absence = balanceAbsences
        ? balanceAbsences.get(workerId) ?? {permissions: [], excusedMinutesByDate: new Map<string, number>()}
        : await approvedAbsenceForRange(
        workerId,
        ds(period.startDate),
        ds(period.endDate),
        tx,
      );
      const backupPeriodIds = new Set<number>();
      for (const cursor of balanceDates) {
        const policy = policyByDate.get(cursor);
        if (!policy || !workingDate(cursor)) continue;
        const takeover = deriveMorningTakeover(
          current.filter((assignment) => ds(assignment.workDate) === cursor),
          effectiveRequiredByDate.get(cursor)!,
          balanceBook.plan(workerId,cursor,breakOverrides.get(cursor),policy.rules).slots[0]??0,
        );
        for (const id of takeover?.backupEveningPeriodIds ?? [])
          backupPeriodIds.add(id);
      }
      const weekly = weeklyPlan(balanceDates,balanceSettings.get(workerId)!,day=>
        periodCalendar.find(entry=>ds(entry.entry.date)===day)?.code);
      const scheduledMinutes = current.reduce(
          (sum, a) =>
            sum +
            (backupPeriodIds.has(a.id) || weekly?.independent.includes(ds(a.workDate))
              ? 0
              : Math.max(
                  0,
                  a.plannedMinutes + (weekly ? a.breakMinutes : 0) -
                    (policyByDate.get(ds(a.workDate))
                      ? 0
                      : permissionOverlapMinutes(
                          a.startTime,
                          a.endTime,
                          absence.permissions.filter(
                            (p) => p.workDate === ds(a.workDate),
                          ),
                        )),
                )),
          0,
        ),
        requiredMinutes = weekly?.required ?? balanceDates.reduce((sum, cursor) => {
          if (!workingDate(cursor)) return sum;
          const daily = effectiveRequiredByDate.get(cursor)!;
          // In policy-era data, only a whole-period exemption enters this map;
          // an in-shift departure is retained separately without reducing the target.
          const excused = absence.excusedMinutesByDate.get(cursor) ?? 0;
          return sum + Math.max(0, daily - Math.min(daily, excused));
        }, 0);
      const balance = {
          workerId,
          periodId: period.id,
          scheduledMinutes,
          requiredMinutes,
          executedMinutes: 0,
          remainingMinutes: Math.max(0, requiredMinutes - scheduledMinutes),
      };
      if (bulk) balanceWrites.push(balance);
      else await tx
        .insert(timeBalances)
        .values(balance)
        .onDuplicateKeyUpdate({
          set: {
            scheduledMinutes,
            requiredMinutes,
            remainingMinutes: Math.max(0, requiredMinutes - scheduledMinutes),
            lastRecalculatedAt: new Date(),
          },
        });
    }
    if (bulk) await writeBulkBalances(tx, balanceWrites);
    const queuedActions: PolicyActionInput[] = [];
    const enqueue = async (action: PolicyActionInput) => {
      if (bulk || context) queuedActions.push(action);
      else await queuePolicyAction(action, tx);
    };
    const affectedLinks = context ? context.relatedLinks.filter(link => link.supervisorId !== actor.id) : await tx
      .select()
      .from(supervisorAssignments)
      .where(
        and(
          inArray(supervisorAssignments.workerId, ids),
          ne(supervisorAssignments.supervisorId, actor.id),
          lte(supervisorAssignments.effectiveFrom, date(weekEnd)),
          or(
            isNull(supervisorAssignments.effectiveTo),
            gte(supervisorAssignments.effectiveTo, date(input.weekStart)),
          ),
        ),
      );
    const recipients = Array.from(
      new Set(
        affectedLinks
          .filter((link) =>
            input.changes.some(
              (cell) =>
                cell.workerId === link.workerId &&
                activeSupervisorLink(
                  {
                    effectiveFrom: ds(link.effectiveFrom),
                    effectiveTo: link.effectiveTo ? ds(link.effectiveTo) : null,
                  },
                  cell.workDate,
                ),
            ),
          )
          .map((link) => link.supervisorId),
      ),
    );
    if (recipients.length)
      await tx.insert(notifications).values(
        recipients.map((userId) => ({
          userId,
          title: "تعديل جدول عامل مشترك",
          message: `عُدل جدول ${input.changes
            .filter((cell) =>
              affectedLinks.some(
                (link) =>
                  link.supervisorId === userId &&
                  link.workerId === cell.workerId &&
                  activeSupervisorLink(
                    {
                      effectiveFrom: ds(link.effectiveFrom),
                      effectiveTo: link.effectiveTo
                        ? ds(link.effectiveTo)
                        : null,
                    },
                    cell.workDate,
                  ),
              ),
            )
            .map((cell) => {
              const worker = lockedWorkers.find(
                (person) => person.id === cell.workerId,
              )!;
              return `${worker.nameAr} (${worker.employeeId}) يوم ${cell.workDate}`;
            })
            .join("؛ ")}. راجع التغطية والوردية المتأثرة.`,
          actionUrl: `/schedules?weekStart=${input.weekStart}`,
          type: "info" as const,
        })),
      );
    // Draft preparation only notifies linked supervisors inside Wardia.
    // Preserve operational notices for changes to an already published week.
    for (const cell of input.changes) {
      if (period.status !== "published" || !policyByDate.get(cell.workDate)) continue;
      const prior = old.filter(
        (assignment) =>
          assignment.workerId === cell.workerId &&
          ds(assignment.workDate) === cell.workDate,
      );
      const previousTimes = prior
        .map((assignment) => [
          assignment.startTime.slice(0, 5),
          assignment.endTime.slice(0, 5),
          assignment.breakMinutes ?? 0,
        ])
        .sort();
      const nextTimes = cell.intervals
        .map((interval) => [
          interval.startTime,
          interval.endTime,
          interval.breakMinutes ?? 0,
        ])
        .sort();
      if (JSON.stringify(previousTimes) === JSON.stringify(nextTimes)) continue;
      const dayRecipients = new Set(
        affectedLinks
          .filter(
            (link) =>
              link.workerId === cell.workerId &&
              activeSupervisorLink(
                {
                  effectiveFrom: ds(link.effectiveFrom),
                  effectiveTo: link.effectiveTo ? ds(link.effectiveTo) : null,
                },
                cell.workDate,
              ),
          )
          .map((link) => link.supervisorId),
      );
      for (const recipientId of dayRecipients)
        await enqueue(
          {
            workerId: cell.workerId,
            workDate: cell.workDate,
            action: "notify_supervisor",
            eventKey: policyContentHash({
              kind: "shared_schedule_changed",
              workerId: cell.workerId,
              workDate: cell.workDate,
              recipientId,
              previousTimes,
              nextTimes,
            }),
            payload: {
              recipientId,
              channel: "whatsapp",
              title: "تعديل جدول عامل مشترك",
              message: `عُدل دوام ${lockedWorkers.find((worker) => worker.id === cell.workerId)?.nameAr ?? "العامل"} (${lockedWorkers.find((worker) => worker.id === cell.workerId)?.employeeId ?? ""}) يوم ${cell.workDate}. راجع التغطية والوردية المتأثرة.`,
              actionUrl: `/shifts?workerId=${cell.workerId}&date=${cell.workDate}`,
            },
          },
        );
    }
    const savedRevision = randomUUID();
    if (correction && period.status === "published" &&
        process.env.WHATSAPP_TRIAL_ENABLED === "true" &&
        process.env.WHATSAPP_CORRECTION_AUTO_SEND !== "false" &&
        process.env.WHATSAPP_TRIAL_DELIVERY_MODE !== "connection_test") {
      const cell = correction.changes[0];
      await queuePolicyAction({
        workerId:cell.workerId, workDate:cell.workDate, action:"notify_shift_correction",
        eventKey:policyContentHash({kind:"notify_shift_correction",requestId:correction.requestId}),
        payload:{periodId:period.id,requestId:correction.requestId,assignmentId:correction.assignmentId,
          start:cell.intervals[0]?.startTime ?? null,end:cell.intervals[0]?.endTime ?? null},
      },tx);
    }
    await tx.insert(auditLogs).values({
      entityType: "weekly_schedule",
      entityId: period.id,
      action: "update",
      performedBy: actor.id,
      oldValues: old,
      newValues: {
        supervisorId: ownerId,
        ...(input.quickEdit && { quickEdit: true, confirmedRestDates }),
        ...(bulk && { bulkEdit: bulk }),
        ...(firstPlan && { initialWeek: true, preparedOn: today }),
        ...(override && { temporaryPunchEdit: true, editedOn: today }),
        ...(retro && { restCorrection: true, reviewed: !!swap?.approve }),
        startApprovals,
        correctionRequestId:correction?.requestId,
        revision: savedRevision,
        changes: input.changes,
      },
      reason: input.reason?.trim() || "إعداد الجدول الأسبوعي المباشر",
    });
    // A rest move already queued both dates in the same transaction.
    for (const workerId of retro ? [] : ids) {
      const changes = input.changes.filter(
        (cell) =>
          cell.workerId === workerId &&
          (controlPolicy || policyByDate.get(cell.workDate)),
      );
      if (!changes.length) continue;
      const dates = [...new Set(changes.map((cell) => cell.workDate))].sort();
      await enqueue(
        {
          workerId,
          workDate: dates.at(-1)!,
          action: "refresh_worker_balances",
          eventKey: policyContentHash({
            action: "refresh_worker_balances",
            workerId,
            changes,
            reason: input.reason?.trim() ?? "",
            actorId: actor.id,
            revision: savedRevision,
          }),
          payload: {
            dates,
            revision: savedRevision,
            actorId: actor.id,
            reason: input.reason?.trim() ?? "تحديث الجدول",
          },
        },
      );
    }
    if (queuedActions.length) await queuePolicyActions(queuedActions, tx);
    return {
      savedCells: input.changes.length,
      pendingReview: false,
      directEdit,
      periodId: period.id,
      notifiedSupervisors: recipients.length,
    };
  }).finally(() => {
    const finished = performance.now();
    if (finished - started >= 1000) console.info("[Shifts] slow save", {
      mode: bulk ? "bulk" : swap ? "rest" : input.quickEdit ? "quick" : "editor",
      cells: input.changes.length,
      evidenceMs: Math.round(transactionAt - evidenceAt),
      waitMs: Math.round(entered - transactionAt),
      transactionMs: Math.round(finished - entered),
      totalMs: Math.round(finished - started),
    });
  });
}
