import type {
  ShiftDayView,
  ShiftPeriodView,
  ShiftsWorkerView,
} from "@shared/shifts";
import type { Language } from "@/lib/i18n";
import { sameShiftDay, shiftDaySnapshot } from "@shared/shift-day-snapshot";
import { allowedIntervalBreak, remainingBreaks } from "@shared/paid-breaks";
import { policyCalendarRest, scheduleEditProblem } from "@shared/policy-scheduling";
import {
  activeSupervisorLink,
  assertOperationalInterval,
  intervalOverlapMinutes,
  sundayOf,
  type DirectInterval,
} from "@shared/weekly-schedule";
import {
  assertPolicyOperationalInterval,
  deriveMorningTakeover,
  takeoverBackupPair,
} from "@shared/work-policy";
import { directPeriod } from "@/components/schedules/period-destination";
import {
  buildRosterModel,
  workerUsualRestDay,
  rosterCellKey,
  type BoardAssignment,
  type BoardWorker,
  type RosterDraft,
} from "@/components/schedules/weekly-board-model";
import { shiftText, shiftTone } from "./shifts-format";
import type { ShiftAccess } from "./shift-access";
import type { ShiftDrag } from "./useShiftDrag";

export type QuickRequest = Omit<ShiftDrag, "mode"> & {
  mode: "edit" | "copy" | "fill";
};
export type QuickSession = {
  request: QuickRequest;
  worker: ShiftsWorkerView;
  period: ShiftPeriodView;
};
export type Clocks = Pick<DirectInterval, "startTime" | "endTime">;

// A tap on the fill handle opens the manual picker with no target day yet.
export function isShiftDrop(request: QuickRequest) {
  return request.mode !== "edit" && request.sourceDate !== request.targetDate;
}

export function inDropRange(drag: ShiftDrag, date: string) {
  if (date === drag.sourceDate) return false;
  if (drag.mode === "copy") return date === drag.targetDate;
  return drag.sourceDate < drag.targetDate
    ? date > drag.sourceDate && date <= drag.targetDate
    : date < drag.sourceDate && date >= drag.targetDate;
}

export function canCopyFrom(access: ShiftAccess, period: ShiftPeriodView) {
  return (
    access.edit &&
    (access.manager || access.supervisorId === period.supervisorId) &&
    !period.attendance.isTakeoverBackup &&
    !period.attendance.excluded
  );
}

function hasAttendance(p: ShiftPeriodView) {
  const a = p.attendance;
  return (
    p.status === "completed" ||
    !!(
      a.checkInUtc ||
      a.checkOutUtc ||
      a.eventIds?.length ||
      a.status === "active" ||
      a.status === "completed"
    )
  );
}
function guardedPeriod(p: ShiftPeriodView, allowPunchEdit = false) {
  return (
    (!allowPunchEdit && hasAttendance(p)) ||
    p.attendance.isTakeoverBackup || p.attendance.excluded
  );
}

export function quickTimeAllowed(
  access: ShiftAccess,
  day: ShiftDayView,
  p: ShiftPeriodView,
  today: string,
) {
  return (
    access.update &&
    (day.date >= today || !!access.temporaryPunchEdit) &&
    canCopyFrom(access, p) &&
    !guardedPeriod(p,access.temporaryPunchEdit) &&
    day.kind !== "leave" &&
    day.kind !== "holiday"
  );
}

type QuickPlanInput = {
  draftWeek?: boolean;
  session: QuickSession;
  person: BoardWorker;
  assignments: BoardAssignment[];
  dates: string[];
  selected: string[];
  times: Clocks;
  today: string;
  access: ShiftAccess;
  language: Language;
};
export type QuickChange = {
  workerId: number;
  workDate: string;
  expectedPeriods: ReturnType<typeof shiftDaySnapshot>;
  targetPeriodId: number | null;
  intervals: DirectInterval[];
};
type PreviewRow = {
  date: string;
  rest?: boolean;
  previous?: BoardAssignment;
  unchanged?: boolean;
  warning?: string;
  blocked?: string;
  change?: QuickChange;
};

/** Snapshot the full worker week, including periods that the roster filter hid.
 * Only a visible, unambiguous matching slot may be replaced. */
export function quickPlan(input: QuickPlanInput) {
  const {
    session,
    person,
    assignments,
    dates,
    selected,
    times,
    today,
    access,
    language,
  } = input;
  const { request, worker, period } = session;
  const t = (ar: string, en: string, ur: string) =>
    shiftText(language, ar, en, ur);
  const ownerId = period.supervisorId;
  const editing = request.mode === "edit";
  const all = assignments.filter((a) => a.workerId === worker.id);
  const source = all.find(
    (a) => a.id === period.id && a.workDate === request.sourceDate,
  );
  const stale = t(
    "تغيّر الجدول. حدّث شفتات وراجع الفترة.",
    "Schedule changed. Refresh Shifts and review the period.",
    "شیڈول تبدیل ہوا۔ شفٹیں دوبارہ دیکھیں۔",
  );
  if (
    !source ||
    person.id !== worker.id ||
    request.workerId !== worker.id ||
    request.periodId !== period.id ||
    !dates.includes(request.sourceDate) ||
    !canCopyFrom(access, period) ||
    !sameShiftDay(shiftDaySnapshot([period]), shiftDaySnapshot([source]))
  )
    throw new Error(stale);
  const initial = buildRosterModel([person], all, dates, {}, ownerId).get(
    worker.id,
  )!;
  const drafts: Record<string, RosterDraft> = {};
  const next = {
    ...directPeriod(source),
    ...(editing ? times : {}),
    preserveEndTime: true,
  };
  const rows: PreviewRow[] = [];
  const changes: QuickChange[] = [];
  const protectedText = t(
    "بصمة مسجلة أو فترة منتهية. استخدم مسار التصحيح.",
    "Punch or closed shift. Use the correction process.",
    "حاضری درج ہے یا شفٹ ختم ہو چکی ہے۔ تصحیح کی درخواست دیں۔",
  );
  const unavailable = t(
    "خارج صلاحية التعديل لهذه الفترة",
    "Outside your editing scope",
    "یہ شفٹ آپ کے اختیار سے باہر ہے",
  );
  let swap;
  const target = worker.days.find(d => d.date === request.targetDate);
  if (isShiftDrop(request) && request.mode === "copy" && target?.kind === "weekly_rest") {
    const work = worker.days.find(d => d.date === request.sourceDate);
    const workPeriods = all.filter(a => a.workDate === request.sourceDate);
    const rest = policyCalendarRest(target.date, workerUsualRestDay(person, target.date),
      person.calendar.find(c => c.date === target.date)?.code);
    if (!work || work.kind !== "work" || initial.cells.get(work.date)?.rest || !rest ||
        target.periods.length || all.some(a => a.workDate === target.date) ||
        !sameShiftDay(shiftDaySnapshot(work.periods), shiftDaySnapshot(workPeriods)))
      throw new Error(stale);
    const retro = work.date <= today || target.date <= today;
    if ((!retro && (work.movementCount || target.movementCount || work.periods.some(p => guardedPeriod(p)))) ||
        work.periods.some(p => !canCopyFrom(access, p)) || workPeriods.some(p => p.takeoverBackup))
      throw new Error(unavailable);
    if (!access.update || !access.copyCreate || workPeriods.some(p => p.supervisorId !== ownerId) ||
        (dates[0] > sundayOf(today) && (!input.draftWeek ||
          (access.supervisor && workPeriods.some(p => p.status !== "planned")))))
      throw new Error(unavailable);
    swap = { workerId: worker.id, restDate: target.date, workDate: work.date, periods: shiftDaySnapshot(workPeriods) };
  }
  for (const date of dates) {
    if (swap) break;
    if (editing ? date !== request.sourceDate : date === request.sourceDate)
      continue;
    const row: PreviewRow = { date };
    rows.push(row);
    const visible = worker.days.find((d) => d.date === date);
    const cell = initial.cells.get(date)!;
    const day = all.filter((a) => a.workDate === date);
    const matching = day.filter((a) =>
      editing
        ? a.id === source.id
        : shiftTone(a.startTime) === shiftTone(source.startTime),
    );
    const prior = matching[0];
    row.previous = prior;
    row.rest = !!cell.allowRestWork;
    if (
      !visible ||
      (editing && !prior) ||
      !sameShiftDay(
        shiftDaySnapshot(visible.periods),
        shiftDaySnapshot(
          day.filter((a) => visible.periods.some((p) => p.id === a.id)),
        ),
      )
    )
      row.blocked = stale;
    else if (date < today && !access.temporaryPunchEdit)
      row.blocked = t("تاريخ سابق", "Past date", "گزشتہ تاریخ");
    else if (
      (isShiftDrop(request) && (cell.rest || visible.kind === "weekly_rest")) ||
      (cell.rest && !cell.allowRestWork) ||
      visible.kind === "leave" ||
      visible.kind === "holiday" ||
      (visible.kind === "weekly_rest" && !cell.allowRestWork)
    )
      row.blocked = t(
        "إجازة أو راحة محمية",
        "Leave or protected rest",
        "چھٹی یا محفوظ آرام",
      );
    else if (matching.length > 1)
      row.blocked = t(
        "عدة فترات متشابهة. اختر الفترة يدويًا.",
        "Multiple matching shifts. Edit individually.",
        "متعدد شفٹیں ہیں۔ علیحدہ ترمیم کریں۔",
      );
    else if (
      (prior
        ? !access.update || prior.supervisorId !== ownerId
        : !access.copyCreate) ||
      !person.supervisors.some(
        (s) =>
          s.id === ownerId &&
          s.isActive !== false &&
          activeSupervisorLink(s, date),
      )
    )
      row.blocked = unavailable;
    else if (
      cell.editPolicyActive &&
      scheduleEditProblem({
        role: access.supervisor ? "supervisor" : "admin",
        workDate: date,
        today,
        existing: cell.hasSavedMine,
        draft: input.draftWeek && !cell.hasApprovedMine,
        selectedConfirmedPeriod: editing && prior?.status === "confirmed",
        temporaryPunchEdit: access.temporaryPunchEdit,
        reason: "preview",
      })
    )
      row.blocked = t(
        "لا تسمح سياسة الأسبوع بتعديل هذه الفترة",
        "Week policy prevents this change",
        "ہفتہ وار پالیسی کے تحت تبدیلی ممکن نہیں",
      );
    else if (prior) {
      const shown = visible.periods.find((p) => p.id === prior.id);
      if (!shown) row.blocked = stale;
      else if (guardedPeriod(shown,access.temporaryPunchEdit) || prior.takeoverBackup)
        row.blocked = protectedText;
      else if (
        JSON.stringify(directPeriod(prior)) ===
        JSON.stringify(directPeriod(next))
      ) {
        row.unchanged = true;
        row.blocked = t("نفس الفترة", "Unchanged", "کوئی تبدیلی نہیں");
      }
    } else if (
      !day.length && !access.temporaryPunchEdit &&
      (visible.movementCount || visible.movements?.length)
    )
      row.blocked = protectedText;
    if (row.blocked || !visible) continue;
    const slots = person.policyBreakSlotsByDate?.[date] ?? [
      person.policyBreakMinutesByDate?.[date] ?? 30,
    ];
    try {
      if (cell.policyActive)
        assertPolicyOperationalInterval(
          next,
          allowedIntervalBreak(slots, next.breakMinutes),
        );
      else assertOperationalInterval(next);
    } catch (error) {
      row.blocked =
        language === "ar"
          ? (error as Error).message
          : t(
              "",
              "Check the times and break. The workday ends at 04:30.",
              "اوقات اور وقفہ چیک کریں۔ دن 04:30 پر ختم ہوتا ہے۔",
            );
      continue;
    }
    const siblings = day.filter((a) => a.id !== prior?.id);
    const candidate = { ...next, id: -1 };
    const planned = [...siblings, candidate];
    const daily =
      person.requiredMinutesByDate?.[date] ?? person.requiredDailyMinutes;
    const takeover =
      cell.policyActive && !cell.rest && daily != null
        ? deriveMorningTakeover(planned, daily, slots[0] ?? 0)
        : null;
    const backup = (id: number) =>
      !!takeover?.backupEveningPeriodIds.includes(id);
    if (
      siblings.some(
        (a) =>
          !takeoverBackupPair(a.id, -1, takeover) &&
          intervalOverlapMinutes(next, [a]) > 0,
      )
    )
      row.blocked = t(
        "تداخل مع فترة أخرى",
        "Overlaps another shift",
        "دوسری شفٹ سے ٹکراؤ",
      );
    else if (
      !remainingBreaks(
        slots,
        planned.filter((a) => !backup(a.id)),
      )
    )
      row.blocked = t(
        "تعارض استراحات اليوم",
        "Break allowance conflict",
        "وقفے کی حد سے تجاوز",
      );
    else if (backup(-1))
      row.blocked = t(
        "الفترة ستصبح احتياطية. راجع توزيع اليوم.",
        "Would be on standby. Review the day.",
        "شفٹ متبادل بنے گی، دن کا جائزہ لیں۔",
      );
    else {
      const affected = siblings.filter(
        (a) => backup(a.id) !== !!a.takeoverBackup,
      );
      if (
        affected.some(
          (a) =>
            a.status === "completed" ||
            visible.periods.some((p) => p.id === a.id && hasAttendance(p)),
        )
      )
        row.blocked = protectedText;
      else if (affected.length)
        row.warning = t(
          "يتغيّر وضع الفترة المسائية الاحتياطية",
          "Evening standby status will change",
          "شام کی متبادل شفٹ کی حیثیت بدلے گی",
        );
    }
    if (row.blocked) continue;
    row.change = {
      workerId: worker.id,
      workDate: date,
      expectedPeriods: shiftDaySnapshot(day),
      targetPeriodId: prior?.id ?? null,
      intervals: [next],
    };
    if (!editing && !selected.includes(date)) continue;
    changes.push(row.change);
    drafts[rosterCellKey(worker.id, date)] = {
      workerId: worker.id,
      workDate: date,
      intervals: [
        ...siblings.filter((a) => a.supervisorId === ownerId).map(directPeriod),
        next,
      ],
    };
  }
  const model = buildRosterModel([person], all, dates, drafts, ownerId).get(
    worker.id,
  )!;
  const perDay =
    access.supervisor &&
    dates[0] <= sundayOf(today) &&
    changes.some((c) => model.cells.get(c.workDate)?.editPolicyActive);
  const independent = person.weeklyPlan?.independent ?? [];
  let extra = 0,
    remaining = 0,
    independentMinutes = 0;
  if (person.weeklyPlan) {
    for (const d of independent)
      independentMinutes += model.cells.get(d)?.total ?? 0;
    extra = Math.max(0, model.planned - person.weeklyPlan.required);
    remaining = Math.max(0, person.weeklyPlan.required - model.planned);
  } else {
    for (const day of model.cells.values()) {
      if (day.required == null) continue;
      if (day.allowRestWork) independentMinutes += day.total;
      else {
        extra += Math.max(0, day.total - day.required);
        remaining += Math.max(0, day.required - day.total);
      }
    }
  }
  return {
    swap,
    rows,
    changes,
    perDay,
    planned: person.weeklyPlan
      ? model.planned
      : Math.max(0, model.planned - independentMinutes),
    extra,
    remaining,
    independentMinutes,
    required: model.required,
  };
}
