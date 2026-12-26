import { permits } from "@shared/access-control";
import { administrativeRole } from "@shared/policy-scheduling";
import type { ShiftDayView } from "@shared/shifts";

type Viewer = {
  id: number;
  role: string;
  permissions?: readonly string[] | null;
};

/** Presentation capabilities only. The server checks the scope of every write. */
export function shiftAccess(user?: Viewer | null) {
  const role = user?.role ?? "";
  const permissions = user?.permissions ?? [];
  const read = !!user && permits(permissions, "schedule:read");
  const can = (permission: string) => read && permits(permissions, permission);
  const supervisor = read && role === "supervisor";
  const manager = read && administrativeRole(role);
  const update = (manager || supervisor) && can("schedule:update");
  const create = supervisor && can("schedule:create");
  return {
    read,
    supervisor,
    manager,
    update,
    create,
    // A copy carries the source supervisor. The standard empty-day editor
    // still needs a supervisor account because it has no owner to inherit.
    copyCreate: (manager || supervisor) && can("schedule:create"),
    supervisorId: supervisor ? user?.id : undefined,
    edit: update || create,
    workers: !supervisor && can("workers:read"),
    leaves: can("leave:read"),
    attendance: can("attendance:read"),
    overtime: can("overtime:read"),
    exportReport: can("attendance:read") && can("schedule:export"),
    exportRoster: can("schedule:export"),
    policyReviews: manager || supervisor || (read && role === "modifier"),
  };
}

export type ShiftAccess = ReturnType<typeof shiftAccess> & { temporaryPunchEdit?: boolean };

/** An explicit period must not be replaced by a sibling if it disappears. */
export function shiftEditTarget(
  access: ShiftAccess,
  selectedWorker: boolean,
  day: ShiftDayView | undefined,
  periodId?: number,
) {
  if (!selectedWorker || !access.edit || !day) return;
  if (
    periodId == null &&
    !day.periods.length &&
    !day.inactive && day.kind === "unplanned" &&
    access.create
  )
    return { date: day.date, periodId: undefined };
  const period =
    periodId == null
      ? day.periods.length === 1
        ? day.periods[0]
        : undefined
      : day.periods.find((p) => p.id === periodId);
  if (
    !period ||
    !access.update ||
    (period.attendance.checkInUtc && !access.temporaryPunchEdit) ||
    period.status === "completed"
  )
    return;
  if (!access.manager && period.supervisorId !== access.supervisorId) return;
  return { date: day.date, periodId: period.id };
}
