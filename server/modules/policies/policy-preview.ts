import { TRPCError } from "@trpc/server";
import { eq } from "drizzle-orm";
import { workers } from "../../../drizzle/schema";
import { DEFAULT_POLICY_RULES, type PolicyRules } from "../../../shared/work-policy";
import { requirePermission } from "../../shared/rbac";
import { assertWorkerInScope } from "../../shared/worker-scope";
import { requirePolicyRead, type PolicyActor } from "./policy-access";
import { requirePolicyDb } from "./policy-storage";
import { loadPolicyState } from "./policies.service";
import { evaluateWorkersForRange } from "./policy-evaluation";

export async function previewWorkerPolicy(actor:PolicyActor,input:{workerId:number;workDate:string;rules?:PolicyRules}){
  requirePolicyRead(actor);requirePermission(actor,"attendance:read");requirePermission(actor,"workers:read");
  await assertWorkerInScope(actor,input.workerId,input.workDate);
  if(!(await loadPolicyState(actor)).ready)throw new TRPCError({code:"PRECONDITION_FAILED",message:"أكمل تجهيز جداول مركز السياسات قبل قراءة بيانات عامل حقيقي"});
  const db=await requirePolicyDb();
  const [worker]=await db.select({id:workers.id,name:workers.nameAr,nameEn:workers.nameEn,nameUr:workers.nameUr,employeeId:workers.employeeId}).from(workers).where(eq(workers.id,input.workerId));
  if(!worker)throw new TRPCError({code:"NOT_FOUND",message:"العامل غير موجود"});
  const evaluation=(await evaluateWorkersForRange([worker.id],input.workDate,input.workDate,Date.now(),input.rules??DEFAULT_POLICY_RULES)).get(worker.id)?.get(input.workDate);
  if(!evaluation)throw new TRPCError({code:"PRECONDITION_FAILED",message:"تعذرت قراءة بيانات اليوم للمعاينة"});
  return {worker,input:evaluation.input,result:evaluation.result};
}
