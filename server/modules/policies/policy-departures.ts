import { and, eq, gte, inArray, lte, ne } from "drizzle-orm";
import { requests, workers, workPolicyReviews, workPolicyEvaluations } from "../../../drizzle/schema";
import { permissionMinutes } from "../leaves/leaves.rules";
import { getDb } from "../../shared/db";
import { getScopedWorkerIdsInRange } from "../../shared/worker-scope";
import { requirePolicyRead, type PolicyActor } from "./policy-access";
import { isPolicySchemaMissing } from "./policy-storage";
import { isDepartureChoice, type DepartureChoice } from "../../../shared/departure-authorization";

const dayKey = (value:Date|string) => value instanceof Date ? value.toISOString().slice(0,10) : value.slice(0,10);
const riyadhClock = (value:string|null|undefined) => value ? new Intl.DateTimeFormat("en-GB",{timeZone:"Asia/Riyadh",hour:"2-digit",minute:"2-digit",hourCycle:"h23"}).format(new Date(value)) : null;
export type DepartureRow = {
  id:string; workerId:number; name:string; nameEn?:string|null; nameUr?:string|null; employeeId:string; workDate:string;
  startTime:string|null; endTime:string|null; minutes:number;
  authorization:DepartureChoice|"unclassified";
  reason:string; systemNote?:boolean; source:"permission"|"review"; evidence:"observed"|"permission_only";
};

/** Permission authorizes a departure; only observations/corrections establish actual absence. */
export async function listPolicyDepartures(actor:PolicyActor,input:{fromDate:string;toDate:string;workerId?:number}) {
  requirePolicyRead(actor);
  const db = await getDb();
  if(!db)return {ready:false,items:[] as DepartureRow[]};
  const scoped = await getScopedWorkerIdsInRange(actor,input.fromDate,input.toDate);
  if(input.workerId && scoped && !scoped.includes(input.workerId)) return {ready:true,items:[] as DepartureRow[]};
  const ids = input.workerId ? [input.workerId] : scoped;
  if(ids && !ids.length)return {ready:true,items:[] as DepartureRow[]};
  try {
    const [permissions,reviews] = await Promise.all([
      db.select({request:requests,name:workers.nameAr,nameEn:workers.nameEn,nameUr:workers.nameUr,employeeId:workers.employeeId}).from(requests).innerJoin(workers,eq(workers.id,requests.workerId)).where(and(eq(requests.leaveKind,"permission"),eq(requests.leaveScope,"interval"),eq(requests.status,"approved"),gte(requests.startDate,new Date(`${input.fromDate}T00:00:00Z`)),lte(requests.startDate,new Date(`${input.toDate}T00:00:00Z`)),ids?inArray(requests.workerId,ids):undefined)).limit(501),
      db.select({review:workPolicyReviews,name:workers.nameAr,nameEn:workers.nameEn,nameUr:workers.nameUr,employeeId:workers.employeeId,evaluation:workPolicyEvaluations.resultSnapshot}).from(workPolicyReviews).innerJoin(workers,eq(workers.id,workPolicyReviews.workerId)).innerJoin(workPolicyEvaluations,eq(workPolicyEvaluations.id,workPolicyReviews.evaluationId)).where(and(eq(workPolicyReviews.kind,"early"),ne(workPolicyReviews.status,"withdrawn"),gte(workPolicyReviews.workDate,input.fromDate),lte(workPolicyReviews.workDate,input.toDate),ids?inArray(workPolicyReviews.workerId,ids):undefined)).limit(501),
    ]);
    const matchedPermissions = new Set<number>();
    const rows:DepartureRow[] = reviews.map(({review,name,nameEn,nameUr,employeeId,evaluation}):DepartureRow=>{
      const periods = (evaluation as {periods?:{id:number;checkOutUtc?:string;endTime?:string}[]}).periods??[];
      const period=periods.find(row=>row.id===review.periodId);
      const startTime=riyadhClock(period?.checkOutUtc),endTime=period?.endTime?.slice(0,5)??null;
      const permission=permissions.find(({request})=>request.workerId===review.workerId&&dayKey(request.startDate!)===review.workDate&&request.startTime&&request.endTime&&startTime&&endTime&&permissionMinutes(request.startTime,request.endTime)>0&&permissionCoversDeparture(request.startTime,request.endTime,startTime,endTime));
      if(permission)matchedPermissions.add(permission.request.id);
      const authorization = isDepartureChoice(review.departureAuthorization)
        ? review.departureAuthorization : permission ? "authorized" : "unclassified";
      return {id:review.id,workerId:review.workerId,name,nameEn,nameUr,employeeId,workDate:review.workDate,startTime,endTime,minutes:Number(review.minutes),authorization,reason:review.explanation??review.note,systemNote:review.explanation==null,source:"review",evidence:"observed"};
    });
    for(const {request,name,nameEn,nameUr,employeeId} of permissions)if(!matchedPermissions.has(request.id)&&request.startTime&&request.endTime)rows.push({id:`permission:${request.id}`,workerId:request.workerId,name,nameEn,nameUr,employeeId,workDate:dayKey(request.startDate!),startTime:request.startTime,endTime:request.endTime,minutes:permissionMinutes(request.startTime,request.endTime),authorization:"authorized",reason:request.reason,source:"permission",evidence:"permission_only"});
    return {ready:true,items:rows.sort((a,b)=>b.workDate.localeCompare(a.workDate)||a.employeeId.localeCompare(b.employeeId)),truncated:permissions.length>500||reviews.length>500};
  } catch(error){if(isPolicySchemaMissing(error))return {ready:false,items:[] as DepartureRow[]};throw error;}
}
/** A partial overlap cannot authorize the worker's entire observed departure. */
export function permissionCoversDeparture(a:string,b:string,c:string,d:string){
  const minute=(s:string)=>{const m=Number(s.slice(0,2))*60+Number(s.slice(3,5));return m<270?m+1440:m;};
  return minute(a)<=minute(c)&&minute(b)>=minute(d)&&minute(c)<minute(d);
}
