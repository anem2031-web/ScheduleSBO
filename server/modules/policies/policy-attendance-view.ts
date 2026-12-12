import { evaluateWorkersForRange } from "./policy-evaluation";

/** Leaves the stored elapsed-hours contract intact; read responses show the policy's net result. */
export async function policyAttendanceView<T extends {id:number;workerId:number;attendanceDate:Date|string;actualHours:string|null}>(rows:T[]) {
  type View=T&{policyPending?:boolean;policyVersionId?:number;elapsedHours?:string|null};
  const result:View[]=[...rows];
  const months=new Map<string,number[]>();
  for(let i=0;i<rows.length;i++){
    const row=rows[i];if(!Number.isInteger(row.workerId)||!row.attendanceDate)continue;
    const key=row.attendanceDate instanceof Date?row.attendanceDate.toISOString().slice(0,7):String(row.attendanceDate).slice(0,7);
    months.set(key,[...(months.get(key)??[]),i]);
  }
  for(const indexes of months.values()){
    const dates=indexes.map(index=>rows[index].attendanceDate instanceof Date?(rows[index].attendanceDate as Date).toISOString().slice(0,10):String(rows[index].attendanceDate).slice(0,10)).sort();
    const evaluations=await evaluateWorkersForRange(Array.from(new Set(indexes.map(index=>rows[index].workerId))),dates[0],dates.at(-1)!);
    for(const index of indexes){
      const row=rows[index],date=row.attendanceDate instanceof Date?row.attendanceDate.toISOString().slice(0,10):String(row.attendanceDate).slice(0,10);
      const evaluation=evaluations.get(row.workerId)?.get(date);if(!evaluation)continue;
      const periods=evaluation.result.periods.filter(period=>period.eventIds?.includes(`attendance:${row.id}`));
      const period=periods.length===1?periods[0]:null;
      const disputed=evaluation.result.issues.some(issue=>issue.code==="official_absence_conflict");
      const minutes=disputed?null:period?.actualMinutes??(evaluation.result.actualMinutes===0?0:null);
      result[index]={...row,elapsedHours:row.actualHours,actualHours:minutes===null?null:(minutes/60).toFixed(2),policyPending:minutes===null,policyVersionId:evaluation.policy.id};
    }
  }
  return result;
}
