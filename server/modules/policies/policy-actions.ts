import { and, asc, desc, eq, gte, inArray, isNull, lte, or, sql } from "drizzle-orm";
import { auditLogs, overtimes, schedulePeriods, shiftAssignments, supervisorAssignments, users, workers, workPolicyEvaluations, workPolicyOutbox } from "../../../drizzle/schema";
import { normalizeWorkerPhone } from "../../../shared/worker-phone";
import { addCalendarDays } from "../../../shared/weekly-schedule";
import { getDb } from "../../shared/db";
import { createTransactionalNotification } from "../notifications/notifications.repository";
import { getPolicyForDate, queuePolicyAction, recordEvaluation } from "./policy-storage";
import { recalcTimeBalance } from "../schedules/assignments.service";
import { evaluateWorkersForRange, type PolicyDayEvaluation } from "./policy-evaluation";
import type { PolicyDatabase } from "./policy-storage";

type Action = typeof workPolicyOutbox.$inferSelect;
type Notice = {recipientId:number;title:string;message:string;actionUrl:string;channel?:"whatsapp";appNotified?:boolean};
const dayKey=(value:Date|string)=>value instanceof Date?value.toISOString().slice(0,10):value.slice(0,10);

/** Sender is injected for tests; there are no deliveries during calculation or GET requests. */
export async function sendPolicyWhatsApp(phone:string,name:string,message:string,send:typeof fetch=fetch) {
  const normalized=normalizeWorkerPhone(phone);
  if(!/^\+?[1-9]\d{9,14}$/.test(normalized??"")) return {state:"needs_review" as const,error:"NOT_SENT: رقم واتساب للمشرف غير صالح"};
  const phoneId=process.env.WHATSAPP_POLICY_PHONE_NUMBER_ID??process.env.WHATSAPP_TRIAL_PHONE_NUMBER_ID;
  const token=process.env.WHATSAPP_POLICY_ACCESS_TOKEN??process.env.WHATSAPP_TRIAL_ACCESS_TOKEN;
  const template=process.env.WHATSAPP_POLICY_TEMPLATE_NAME;
  if(!phoneId||!token||!template||process.env.WHATSAPP_POLICY_TEMPLATE_APPROVED!=="true")
    return {state:"pending" as const,error:"NOT_SENT: يلزم تجهيز قالب واتساب المعتمد لإشعارات السياسات"};
  try{
    const response=await send(`https://graph.facebook.com/v25.0/${encodeURIComponent(phoneId)}/messages`,{method:"POST",headers:{Authorization:`Bearer ${token}`,"Content-Type":"application/json"},body:JSON.stringify({messaging_product:"whatsapp",to:normalized.replace(/^\+/,""),type:"template",template:{name:template,language:{code:process.env.WHATSAPP_POLICY_TEMPLATE_LANGUAGE??"ar"},components:[{type:"body",parameters:[{type:"text",text:name},{type:"text",text:message}]}]}}),signal:AbortSignal.timeout(12000)});
    if(!response.ok)return {state:"needs_review" as const,error:`NOT_SENT: رفض مزود واتساب الطلب HTTP ${response.status}`};
    const body=await response.json() as {messages?:{id?:string}[]};
    if(!body.messages?.[0]?.id)return {state:"needs_review" as const,error:"UNKNOWN: قبل المزود الطلب دون معرف رسالة؛ تحقّق قبل إعادة الإرسال"};
    return {state:"completed" as const,error:null,messageId:body.messages[0].id};
  }catch{return {state:"needs_review" as const,error:"UNKNOWN: تعذر تأكيد وصول الطلب إلى واتساب؛ تحقّق قبل إعادة الإرسال"};}
}

async function cancelEvening(action:Action) {
  const db=await getDb();if(!db)return;
  await db.transaction(async tx=>{
    const [claimed]=await tx.select().from(workPolicyOutbox).where(eq(workPolicyOutbox.id,action.id)).for("update");
    if(claimed?.status!=="processing")return;
    const periodId=Number(action.payload.periodId);
    const [assignment]=await tx.select().from(shiftAssignments).where(eq(shiftAssignments.id,periodId)).for("update");
    const [approvedOvertime]=await tx.select({id:overtimes.id}).from(overtimes).where(and(eq(overtimes.assignmentId,periodId),eq(overtimes.workerId,action.workerId),inArray(overtimes.status,["approved","paid"]))).limit(1).for("update");
    const [latest]=await tx.select().from(workPolicyEvaluations).where(and(eq(workPolicyEvaluations.workerId,action.workerId),eq(workPolicyEvaluations.workDate,action.workDate))).orderBy(desc(workPolicyEvaluations.createdAt)).limit(1);
    const policy=await getPolicyForDate(action.workDate,tx);
    const decision=latest?.resultSnapshot as {cancelEveningPeriodIds?:number[];missingAttendance?:boolean;requiredMinutes?:number;periods?:{role?:string;regularMinutes?:number}[]}|undefined;
    const expected=(latest?.inputSnapshot as {periods?:{id:number;startTime:string;endTime:string;supervisorId?:number}[]}|undefined)?.periods?.find(row=>row.id===periodId);
    if(!assignment||approvedOvertime||assignment.workerId!==action.workerId||dayKey(assignment.workDate)!==action.workDate||!policy||latest?.policyVersionId!==policy.id||decision?.missingAttendance||!decision?.cancelEveningPeriodIds?.includes(periodId)||!expected||expected.startTime.slice(0,5)!==assignment.startTime.slice(0,5)||expected.endTime.slice(0,5)!==assignment.endTime.slice(0,5)||expected.supervisorId!==assignment.supervisorId){
      await tx.update(workPolicyOutbox).set({status:"completed",completedAt:new Date(),lastError:"STALE: تغير الدليل أو الجدول؛ لم ينفّذ إلغاء وردية قديمة"}).where(eq(workPolicyOutbox.id,action.id));return;
    }
    if(assignment.status==="planned"){
      await tx.update(workPolicyOutbox).set({status:"completed",completedAt:new Date(),lastError:"STALE: عادت الفترة إلى مسودة قبل تنفيذ الإلغاء"}).where(eq(workPolicyOutbox.id,action.id));
      return;
    }
    if(assignment.status==="confirmed"){
      await tx.update(shiftAssignments).set({status:"cancelled",cancelReason:"استكمال الدوام صباحًا وفق السياسة المعتمدة"}).where(eq(shiftAssignments.id,assignment.id));
      await tx.insert(auditLogs).values({entityType:"shift_assignment",entityId:assignment.id,action:"update",performedBy:0,oldValues:JSON.stringify(assignment),newValues:JSON.stringify({status:"cancelled",policyVersionId:policy.id,evaluationId:latest.id}),reason:"إجراء آلي بعد بصمة خروج الدوام الصباحي"});
      const recipients=new Set([assignment.supervisorId]);
      const links=await tx.select().from(supervisorAssignments).where(and(eq(supervisorAssignments.workerId,assignment.workerId),lte(supervisorAssignments.effectiveFrom,new Date(`${action.workDate}T00:00:00Z`)),or(isNull(supervisorAssignments.effectiveTo),gte(supervisorAssignments.effectiveTo,new Date(`${action.workDate}T00:00:00Z`)))));
      for(const link of links)recipients.add(link.supervisorId);
      const [person]=await tx.select({name:workers.nameAr,employeeId:workers.employeeId}).from(workers).where(eq(workers.id,action.workerId));
      const remaining=Math.max(0,(decision.requiredMinutes??0)-(decision.periods??[]).filter(row=>row.role==="morning").reduce((sum,row)=>sum+(row.regularMinutes??0),0));
      const completion=remaining>0?`بقي ${Number(remaining.toFixed(2))} دقيقة ضمن حد إلغاء المسائية؛ يظهر الفرق للمراجعة حسب السماح.`:"استكمل ساعات يومه العادية صباحًا.";
      for(const recipientId of recipients)await queuePolicyAction({workerId:action.workerId,workDate:action.workDate,action:"notify_supervisor",eventKey:`${action.id}:notice:${recipientId}`,payload:{recipientId,title:"إلغاء الوردية المسائية",message:`أُلغيت الوردية المسائية للعامل ${person?.name??""} (${person?.employeeId??action.workerId}) ليوم ${action.workDate}. ${completion} راجع التغطية البديلة.`,actionUrl:`/workers/${action.workerId}`}},tx);
      await queuePolicyAction({workerId:action.workerId,workDate:action.workDate,action:"refresh_worker_balances",eventKey:`${action.id}:balances`,payload:{dates:[action.workDate]}},tx);
    }
    await tx.update(workPolicyOutbox).set({status:"completed",completedAt:new Date(),lastError:null}).where(eq(workPolicyOutbox.id,action.id));
  });
}

export async function saveCompleteEvaluation(db: PolicyDatabase, workerId:number,workDate:string,evaluation:PolicyDayEvaluation){
  // A split day is provisional until all its shifts are approved. Publication
  // queues a fresh evaluation, including days no longer in the nightly scan.
  if(evaluation.input.periods.some(p=>p.approvedSchedule===false))return true;
  // A partially scanned source must not withdraw existing reviews, trigger
  // a shift cancellation or produce final overtime evidence.
  if(evaluation.sourceState==="partial" || evaluation.sourceState==="unavailable")return false;
  const observation = {workerId,workDate,policyVersionId:evaluation.policy.id,
    expectedPeriods:evaluation.input.periods,input:{...evaluation.input},result:{...evaluation.result}};
  if(!evaluation.result.periods.some(p=>p.breakWorkCandidateMinutes>0))
    return !(await recordEvaluation(observation)).stale;
  const {queueBreakWork}=await import("../overtime/overtime.service");
  return db.transaction(async tx=>{
    const saved=await recordEvaluation(observation,tx);
    if(saved.changed)await queueBreakWork(tx,workerId,evaluation);
    return !saved.stale;
  });
}

export async function refreshWorkerBalances(action:Action){
  const db=await getDb();if(!db)return;
  const dates=Array.isArray(action.payload.dates)?action.payload.dates.filter((date):date is string=>typeof date==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(date)):[];
  const from=typeof action.payload.fromDate==="string"?action.payload.fromDate:dates.slice().sort()[0]??action.workDate;
  const periods=await db.select({id:schedulePeriods.id,startDate:schedulePeriods.startDate,endDate:schedulePeriods.endDate}).from(schedulePeriods).where(and(gte(schedulePeriods.endDate,new Date(`${from}T00:00:00Z`)),inArray(schedulePeriods.status,["draft","published","locked"])));
  const uniqueDates=Array.from(new Set(dates)).sort();
  // A rest transfer can span months. Avoid loading the intervening weeks.
  const groups:string[][]=[];
  for(const date of uniqueDates){
    const group=groups.at(-1);
    if(!group || date>addCalendarDays(group[0],6))groups.push([date]);
    else group.push(date);
  }
  for(const days of groups){
    const evaluations=(await evaluateWorkersForRange([action.workerId],days[0],days.at(-1)!,Date.now(),undefined,undefined,{refresh:true})).get(action.workerId);
    for(const day of days){
      const evaluation=evaluations?.get(day);
      if(evaluation && !await saveCompleteEvaluation(db,action.workerId,day,evaluation)){
        await db.update(workPolicyOutbox).set({
          status:"pending",claimedAt:evaluation.sourceState==="unavailable"?new Date():null,lastError:"بانتظار اكتمال قراءة البصمات لإعادة الحساب"
        }).where(eq(workPolicyOutbox.id,action.id));
        return;
      }
    }
  }
  for(const period of periods)if(!dates.length||dates.some(date=>date>=dayKey(period.startDate)&&date<=dayKey(period.endDate)))await recalcTimeBalance(action.workerId,period.id);
  await db.update(workPolicyOutbox).set({status:"completed",completedAt:new Date(),lastError:null}).where(eq(workPolicyOutbox.id,action.id));
}

async function notify(action:Action,sender=sendPolicyWhatsApp){
  const db=await getDb();if(!db)return;
  const payload=action.payload as unknown as Notice;
  if(!Number.isInteger(payload.recipientId)||payload.recipientId<1)throw new Error("مستلم الإشعار غير صالح");
  const [recipient]=await db.select({id:users.id,name:users.name,active:users.isActive,phone:workers.phoneNumber}).from(users).leftJoin(workers,eq(workers.userId,users.id)).where(eq(users.id,payload.recipientId)).limit(1);
  if(!recipient?.active)throw new Error("حساب مستلم الإشعار غير موجود أو غير نشط");
  if(payload.channel!=="whatsapp"&&!payload.appNotified)await db.transaction(async tx=>{
    const [row]=await tx.select().from(workPolicyOutbox).where(eq(workPolicyOutbox.id,action.id)).for("update");
    if(row?.status!=="processing"||(row.payload as unknown as Notice).appNotified)return;
    await createTransactionalNotification(tx,{userId:recipient.id,title:payload.title,message:payload.message,type:"warning",actionUrl:payload.actionUrl});
    await tx.update(workPolicyOutbox).set({payload:{...row.payload,appNotified:true}}).where(eq(workPolicyOutbox.id,action.id));
  });
  const delivery=recipient.phone?await sender(recipient.phone,recipient.name??"المشرف",payload.message):{state:"needs_review" as const,error:"NOT_SENT: لا يوجد رقم واتساب مرتبط بحساب المستلم"};
  await db.update(workPolicyOutbox).set({status:delivery.state,completedAt:delivery.state==="completed"?new Date():null,claimedAt:null,lastError:delivery.error,...("messageId" in delivery?{payload:{...action.payload,appNotified:payload.channel!=="whatsapp",messageId:delivery.messageId}}:{})}).where(eq(workPolicyOutbox.id,action.id));
}

export async function dispatchPolicyActions(limit=40){
  const db=await getDb();if(!db)return {processed:0};
  // A process crash after a remote request is uncertain; never blindly resend it.
  await db.update(workPolicyOutbox).set({status:"pending",claimedAt:null}).where(and(
    eq(workPolicyOutbox.action,"refresh_worker_balances"),eq(workPolicyOutbox.status,"processing"),
    lte(workPolicyOutbox.claimedAt,new Date(Date.now()-120000))));
  await db.update(workPolicyOutbox).set({status:"needs_review",lastError:"UNKNOWN: توقف التنفيذ بعد حجز الإجراء؛ يحتاج تحققًا قبل إعادة المحاولة"}).where(and(eq(workPolicyOutbox.status,"processing"),lte(workPolicyOutbox.claimedAt,new Date(Date.now()-120000))));
  // Missing WhatsApp configuration must not occupy every slot ahead of an
  // operational action. Among notifications, untouched rows precede retries.
  const candidates=await db.select().from(workPolicyOutbox).where(and(
    eq(workPolicyOutbox.status,"pending"),or(isNull(workPolicyOutbox.claimedAt),lte(workPolicyOutbox.claimedAt,new Date(Date.now()-120000))))).orderBy(
    sql`CASE WHEN ${workPolicyOutbox.action} = 'notify_shift_correction' THEN 0 WHEN ${workPolicyOutbox.action} = 'notify_supervisor' AND ${workPolicyOutbox.attempts}>0 THEN 2 ELSE 1 END`,
    asc(workPolicyOutbox.createdAt),asc(workPolicyOutbox.attempts)).limit(limit);
  let processed=0;
  let refreshCount=0;
  for(const candidate of candidates){
    if(candidate.action==="refresh_worker_balances" && ++refreshCount>6)continue;
    const claimed=await db.transaction(async tx=>{
      if(candidate.action==="notify_supervisor" || candidate.action==="notify_shift_correction"){
        const {visibleDuring}=await import("../workers/inactivity");
        const [person]=await tx.select({id:workers.id}).from(workers)
          .where(and(eq(workers.id,candidate.workerId),visibleDuring(candidate.workDate))).for("update");
        if(!person){
          await tx.update(workPolicyOutbox).set({status:"completed",completedAt:new Date(),lastError:"STALE: العامل غير نشط في تاريخ الإشعار"})
            .where(and(eq(workPolicyOutbox.id,candidate.id),eq(workPolicyOutbox.status,"pending")));
          return false;
        }
      }
      const [row]=await tx.select().from(workPolicyOutbox).where(eq(workPolicyOutbox.id,candidate.id)).for("update");
      if(row?.status!=="pending")return false;
      await tx.update(workPolicyOutbox).set({status:"processing",claimedAt:new Date(),attempts:row.attempts+1}).where(eq(workPolicyOutbox.id,row.id));return true;
    });
    if(!claimed)continue;
    try{
      if(candidate.action==="cancel_evening_period")await cancelEvening(candidate);
      else if(candidate.action==="notify_supervisor")await notify(candidate);
      else if(candidate.action==="notify_shift_correction"){
        const {sendApprovedCorrection}=await import("../schedules/whatsapp-trial");
        await sendApprovedCorrection(candidate.workerId,candidate.workDate,candidate.payload);
        await db.update(workPolicyOutbox).set({status:"completed",completedAt:new Date(),lastError:null}).where(eq(workPolicyOutbox.id,candidate.id));
      }
      else if(candidate.action==="refresh_worker_balances")await refreshWorkerBalances(candidate);
      else throw new Error("نوع إجراء السياسات غير مدعوم");
    }catch(error){
      const lastError=error instanceof Error?error.message.slice(0,500):"تعذر تنفيذ إجراء السياسة";
      const stale=candidate.action==="notify_shift_correction" && lastError.startsWith("STALE:");
      await db.update(workPolicyOutbox).set(stale
        ? {status:"completed",completedAt:new Date(),lastError}
        : {status:"needs_review",lastError}).where(eq(workPolicyOutbox.id,candidate.id));
    }
    processed++;
  }
  return {processed};
}
