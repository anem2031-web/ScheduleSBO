import { eq } from "drizzle-orm";
import { workers } from "../../../drizzle/schema";
import { operationalDate } from "../../../shared/operational-day";
import { addCalendarDays } from "../../../shared/weekly-schedule";
import { getDb } from "../../shared/db";
import { evaluateWorkersForRange } from "./policy-evaluation";
import { getPolicyForDate, isPolicySchemaMissing, recordEvaluation } from "./policy-storage";
import { dispatchPolicyActions } from "./policy-actions";
import { queueBreakWork } from "../overtime/overtime.service";

let running=false;
export async function runPolicyCycle(){
  if(running)return;
  running=true;
  try{
    const today=operationalDate(),from=addCalendarDays(today,-1);
    if(!await getPolicyForDate(today)&&!await getPolicyForDate(from))return;
    const db=await getDb();if(!db)return;
    const people=await db.select({id:workers.id}).from(workers).where(eq(workers.isActive,true));
    for(let offset=0;offset<people.length;offset+=40){
      const evaluations=await evaluateWorkersForRange(people.slice(offset,offset+40).map(row=>row.id),from,today);
      for (const [workerId,days] of evaluations) for (const [workDate,evaluation] of days) {
        const observation = {workerId, workDate, policyVersionId:evaluation.policy.id, input:{...evaluation.input}, result:{...evaluation.result}};
        if (!evaluation.result.periods.some(p => p.breakWorkCandidateMinutes > 0)) {
          await recordEvaluation(observation);
          continue;
        }
        await db.transaction(async tx => {
          const saved = await recordEvaluation(observation, tx);
          if (saved.changed) await queueBreakWork(tx, workerId, evaluation);
        });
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
