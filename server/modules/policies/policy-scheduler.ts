import { visibleDuring } from "../workers/inactivity";
import { workers } from "../../../drizzle/schema";
import { operationalDate } from "../../../shared/operational-day";
import { addCalendarDays } from "../../../shared/weekly-schedule";
import { getDb } from "../../shared/db";
import { evaluateWorkersForRange } from "./policy-evaluation";
import { getPolicyForDate, isPolicySchemaMissing } from "./policy-storage";
import { dispatchPolicyActions, saveCompleteEvaluation } from "./policy-actions";
import { scanLatePunches } from "./late-punches";

let running=false;
export async function runPolicyCycle(){
  if(running)return;
  running=true;
  try{
    const today=operationalDate(),from=addCalendarDays(today,-1);
    if(!await getPolicyForDate(today)&&!await getPolicyForDate(from))return;
    const db=await getDb();if(!db)return;
    try { await scanLatePunches(db,today); }
    catch(error){console.warn("[Policy Center] Late punch scan will resume next cycle",error instanceof Error?error.name:"unknown");}
    const people=await db.select({id:workers.id}).from(workers).where(visibleDuring(from,today));
    for(let offset=0;offset<people.length;offset+=40){
      const evaluations=await evaluateWorkersForRange(people.slice(offset,offset+40).map(row=>row.id),from,today);
      for (const [workerId,days] of evaluations) for (const [workDate,evaluation] of days) {
        await saveCompleteEvaluation(db,workerId,workDate,evaluation);
      }
    }
  }catch(error){if(!isPolicySchemaMissing(error))console.error("[Policy Center] Evaluation cycle failed",error instanceof Error?error.name:"unknown");}
  finally{
    try{await dispatchPolicyActions();}catch(error){if(!isPolicySchemaMissing(error))console.error("[Policy Center] Action cycle failed",error instanceof Error?error.name:"unknown");}
    running=false;
  }
}

export function startPolicyScheduler(){
  const first=setTimeout(()=>{void runPolicyCycle();},5000);first.unref();
  const interval=setInterval(()=>{void runPolicyCycle();},30000);interval.unref();
  return ()=>{clearTimeout(first);clearInterval(interval);};
}
