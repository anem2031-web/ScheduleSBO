import { describeDay } from "./attendance-day";
import { reportEvidence } from "./attendance-evidence";
export { describeDay } from "./attendance-day";
import { addCalendarDays, sundayOf } from "../../../shared/weekly-schedule";
import { operationalDate } from "../../../shared/operational-day";
import { scopeFor, assertDay } from "./operations.service";
import { dayWorkers } from "./operations.repository";
import { readStops, isStopped } from "../workers/inactivity";
import { getDb } from "../../shared/db";
import { TRPCError } from "@trpc/server";
import { hasPermission } from "../../shared/rbac";
import { listOvertime } from "../overtime/overtime.service";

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
  const report=await attendanceReport(viewer,date,period,true);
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
      workerId:row.id,name:row.name,nameEn:row.nameEn,nameUr:row.nameUr,employeeId:row.employeeId,
      department:row.department,departmentEn:row.departmentEn,departmentUr:row.departmentUr,date:row.date,
      first:row.first,last:row.last,
      observedLate:complete?row.observedLate:null,late:complete?row.late:null,
      excluded:complete?row.excludedMakeup:null,extra:complete?row.extra:null,
      approved:approvedMinutes,closure:complete?row.closure:null,pending:!complete,weekly:row.weekly,
    }];
  });
  return {from:report.from,to:report.to,source:report.source,rows};
}
export async function attendanceReport(
  viewer: Parameters<typeof scopeFor>[0],
  date: string,
  period: Parameters<typeof reportRange>[1],
  live = false,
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
  const people = await dayWorkers(unrestricted ? undefined : [...union],from,to);
  const ids = people.map(p=>p.id);
  const db=await getDb();
  const stops=db ? await readStops(db,ids,from,to) : new Map();
  const {source, data} = await reportEvidence(ids, from, to, live);
  if (source === "partial") return {from,to,source,rows:[]};
  return {
    source,
    from,
    to,
    rows: [...scopes]
      .reverse()
      .flatMap(([date, allowed]) =>
        people
          .filter((p) => (!allowed || allowed.has(p.id)) && !isStopped(stops.get(p.id),date))
          .map(({ id, name, nameEn, nameUr, employeeId, department, departmentEn, departmentUr }) => ({
            id, name, nameEn, nameUr, employeeId, department, departmentEn, departmentUr,
            date,
            ...describeDay(data.get(id)?.get(date)),
          })),
      ),
  };
}
