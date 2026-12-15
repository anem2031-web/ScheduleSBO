import {readShiftsBiometricEvidence,listAttendanceForWorkers} from "../attendance/attendance.read-model";
import { addCalendarDays, sundayOf } from "../../../shared/weekly-schedule";
import { operationalDate } from "../../../shared/operational-day";
import { scopeFor, assertDay } from "./operations.service";
import { dayWorkers } from "./operations.repository";
import { TRPCError } from "@trpc/server";
import { hasPermission } from "../../shared/rbac";
import { listOvertime } from "../overtime/overtime.service";
import {
  evaluateWorkersForRange,
  type PolicyDayEvaluation,
} from "../policies/policy-evaluation";

export function reportRange(date: string, period: "today" | "week" | "month") {
  assertDay(date);
  const from =
    period === "today"
      ? date
      : period === "week"
        ? sundayOf(date)
        : date.slice(0, 7) + "-01";
  const to =
    period === "today"
      ? date
      : period === "week"
        ? addCalendarDays(from, 6)
        : new Date(Date.UTC(+date.slice(0, 4), +date.slice(5, 7), 0))
            .toISOString()
            .slice(0, 10);
  return { from, to };
}
export function describeDay(day?: PolicyDayEvaluation) {
  const input = day?.input,
    r = day?.result;
  const ins: string[] = [],
    outs: string[] = [];
  for (const p of input?.punches ?? []) {
    if (p.eventType === "check_in") ins.push(p.eventTimeUtc);
    if (p.eventType === "check_out") outs.push(p.eventTimeUtc);
  }
  for (const p of input?.records ?? []) {
    if (p.checkInTime) ins.push(new Date(p.checkInTime).toISOString());
    if (p.checkOutTime) outs.push(new Date(p.checkOutTime).toISOString());
  }
  for (const p of r?.periods ?? []) {
    if (p.checkInUtc) ins.push(p.checkInUtc);
    if (p.checkOutUtc) outs.push(p.checkOutUtc);
  }
  const first = ins.sort()[0] ?? null,
    last = outs.sort().at(-1) ?? null;
  const planned = r?.periods.some((p) => !p.excluded && !p.isTakeoverBackup);
  const status = !day
    ? "unknown"
    : day.officialAbsent
      ? first || last
        ? "conflict"
        : "absent"
      : first
        ? "present"
        : last
          ? "review"
          : input?.fullDayLeave
            ? "leave"
            : input?.restDay
              ? "rest"
              : !planned
                ? "off"
                : r?.missingAttendance
                  ? "review"
                  : "waiting";
  const weekly=day?.ledger?.overtime?.mode==="weekly" && !input?.restDay && !input?.fullDayLeave;
  return {
    status,
    first,
    last,
    minutes: r?.actualMinutes ?? null,
    includingPaidBreaks: r?.actualMinutes == null ? null :
      r.actualMinutes + r.periods.reduce((sum, p) =>
        sum + (p.excluded || p.actualMinutes == null ? 0 : p.paidBreakMinutes ?? 0), 0),
    late: r?.lateMinutes ?? 0,
    observedLate: r?.observedLateMinutes ?? null,
    excludedMakeup: r?.actualMinutes == null ? null :
      r.periods.reduce((sum, p) => sum + (p.excludedMakeupMinutes ?? 0), 0),
    early: r?.earlyMinutes ?? 0,
    weekly,
    extra: weekly ? null : r?.overtimeMinutes ?? 0,
    breaks: r?.periods.reduce((s, p) => s + p.observedBreakMinutes, 0) ?? 0,
    review: !!r?.needsReview || status === "review" || status === "conflict",
    incomplete: !input?.biometricComplete,
    pendingEvidence: !input?.biometricComplete || r?.actualMinutes == null ||
      !!r.missingAttendance || status==="conflict" || !!r.unmatchedPunches ||
      r.periods.some(p=>!p.excluded && !p.isTakeoverBackup && p.status!=="completed"),
  };
}

type Decision = {workerId:number;overtimeDate:string;overtimeKind:string;status:string;totalMinutes:number};
export function approvedTimeByDay(items:Decision[]) {
  const totals=new Map<string,number>();
  for(const item of items){
    if(item.overtimeKind!=="actual" || !["approved","paid"].includes(item.status))continue;
    const key=item.workerId+"/"+item.overtimeDate;
    totals.set(key,(totals.get(key)??0)+item.totalMinutes);
  }
  return totals;
}

export async function timeReport(viewer:Parameters<typeof scopeFor>[0], date:string, period:Parameters<typeof reportRange>[1]){
  if(!hasPermission(viewer,"overtime:read") || !hasPermission(viewer,"attendance:read"))
    throw new TRPCError({code:"FORBIDDEN",message:"يتطلب التقرير صلاحية قراءة الحضور والإضافي"});
  const report=await attendanceReport(viewer,date,period);
  const ids=[...new Set(report.rows.map(row=>row.id))];
  const decisions=ids.length ? (await listOvertime(viewer,{fromDate:report.from,toDate:report.to},{shiftWorkerIds:ids})).items : [];
  const approved=approvedTimeByDay(decisions);
  const today=operationalDate();
  const rows=report.rows.flatMap(row=>{
    if(row.date>today)return [];
    const approvedMinutes=approved.get(row.id+"/"+row.date)??0;
    if(!approvedMinutes && !row.first && !row.last && !row.review && row.status!=="unknown")return [];
    const complete=!row.pendingEvidence;
    return [{
      workerId:row.id,name:row.name,employeeId:row.employeeId,department:row.department,date:row.date,
      first:row.first,last:row.last,
      observedLate:complete?row.observedLate:null,late:complete?row.late:null,
      excluded:complete?row.excludedMakeup:null,extra:complete?row.extra:null,
      approved:approvedMinutes,pending:!complete,weekly:row.weekly,
    }];
  });
  return {from:report.from,to:report.to,source:report.source,rows};
}
export async function attendanceReport(
  viewer: Parameters<typeof scopeFor>[0],
  date: string,
  period: Parameters<typeof reportRange>[1],
) {
  const { from, to } = reportRange(date, period);
  const scopes = new Map<string, Set<number> | undefined>();
  const union = new Set<number>();
  let unrestricted = false;
  for (let d = from; d <= to; d = addCalendarDays(d, 1)) {
    const ids = await scopeFor(viewer, d);
    if (ids === undefined) unrestricted = true;
    else ids.forEach((id) => union.add(id));
    scopes.set(d, ids === undefined ? undefined : new Set(ids));
  }
  const people = await dayWorkers(unrestricted ? undefined : [...union]);
  const ids = people.map(p=>p.id);
  const start=addCalendarDays(from,-1), end=addCalendarDays(to,1);
  const biometric=ids.length?await readShiftsBiometricEvidence(ids,start,end,{refresh:true}):{state:"ready" as const,items:[],linkedEmployeeIds:[]};
  if(biometric.state==="partial")return {from,to,source:biometric.state,rows:[]};
  const data = await evaluateWorkersForRange(
    ids,
    from,
    to,
    Date.now(),undefined,{
      biometric, attendanceAvailable:true,
      records:ids.length?await listAttendanceForWorkers(ids,start,end):[]
    }
  );
  return {
    source:biometric.state,
    from,
    to,
    rows: [...scopes]
      .reverse()
      .flatMap(([date, allowed]) =>
        people
          .filter((p) => !allowed || allowed.has(p.id))
          .map(({ id, name, employeeId, department }) => ({
            id,
            name,
            employeeId,
            department,
            date,
            ...describeDay(data.get(id)?.get(date)),
          })),
      ),
  };
}
