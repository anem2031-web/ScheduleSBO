import { listBreakReport, logBreakFailure } from "./break-report";
import { breakPolicyInput } from "../../../shared/paid-breaks";
import { breakConfiguration, saveBreakPolicy } from "./break-plans";
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { protectedProcedure, router } from "../../_core/trpc";
import { isCalendarDate, addCalendarDays } from "../../../shared/weekly-schedule";
import { policyRulesSchema } from "../../../shared/work-policy";
import { policySimulationSchema, calculatePolicyDay } from "./policy-engine";
import { requirePolicyRead } from "./policy-access";
import { POLICY_REVIEW_KINDS, POLICY_REVIEW_STATUSES, isPolicySchemaMissing } from "./policy-storage";
import * as service from "./policies.service";
import { previewWorkerPolicy } from "./policy-preview";
import { policyRestRouter } from "./policy-rest";
import { listPolicyDepartures } from "./policy-departures";
import { departureChoices } from "../../../shared/departure-authorization";
import { listWorkerPolicyHistory } from "./policy-worker-history";

const day = z.string().refine(isCalendarDate, "اختر تاريخًا صحيحًا");
const reason = z.string().trim().min(3, "اكتب سببًا أو تفسيرًا واضحًا").max(2000);
const range = z.object({ fromDate: day, toDate: day, workerId: z.number().int().positive().optional(), kind: z.enum(POLICY_REVIEW_KINDS).optional(), status: z.enum(POLICY_REVIEW_STATUSES).optional() }).refine((input) => input.toDate >= input.fromDate && input.toDate <= addCalendarDays(input.fromDate, 366), "اختر مدة صحيحة لا تزيد على سنة");
const safe = async <T>(work: () => Promise<T>): Promise<T> => {
  try { return await work(); }
  catch (error) { if (isPolicySchemaMissing(error)) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "نفّذ ترحيل قاعدة بيانات مركز السياسات أولًا" }); throw error; }
};

export const policiesRouter = router({
  rest: policyRestRouter,
  breakReport: protectedProcedure.input(z.object({
    fromDate:day,toDate:day,workerId:z.number().int().positive().optional()
  }).refine(input=>input.toDate>=input.fromDate && input.toDate<=addCalendarDays(input.fromDate,30),"اختر نطاقًا حتى 31 يومًا"))
    .query(async ({ctx,input})=>{
      try { return await safe(()=>listBreakReport(ctx.user,input)); }
      catch (error) {
        if (error instanceof TRPCError) throw error;
        logBreakFailure("shifts", error);
        throw new TRPCError({ code:"INTERNAL_SERVER_ERROR", message:"تعذّر تحميل فترات الاستراحة. أعد المحاولة." });
      }
    }),
  breakConfiguration: protectedProcedure.query(({ctx})=>safe(()=>breakConfiguration(ctx.user))),
  saveBreakPolicy: protectedProcedure.input(breakPolicyInput).mutation(({ctx,input})=>safe(()=>saveBreakPolicy(ctx.user,input))),
  list: protectedProcedure.query(({ ctx }) => service.loadPolicyState(ctx.user)),
  publish: protectedProcedure.input(z.object({ name: z.string().trim().min(3).max(120), effectiveFrom: day, rules: policyRulesSchema, reason })).mutation(({ ctx, input }) => safe(() => service.publishPolicy(ctx.user, input))),
  simulate: protectedProcedure.input(policySimulationSchema).mutation(({ ctx, input }) => { requirePolicyRead(ctx.user); return calculatePolicyDay(input); }),
  workerPreview: protectedProcedure.input(z.object({workerId:z.number().int().positive(),workDate:day,rules:policyRulesSchema.optional()})).mutation(({ctx,input})=>safe(()=>previewWorkerPolicy(ctx.user,input))),
  workerHistory: protectedProcedure.input(z.object({workerId:z.number().int().positive(),fromDate:day,toDate:day}).refine(input=>input.toDate>=input.fromDate&&input.toDate<=addCalendarDays(input.fromDate,366),"اختر مدة صحيحة لا تزيد على سنة")).query(({ctx,input})=>listWorkerPolicyHistory(ctx.user,input)),
  reviews: protectedProcedure.input(range).query(({ ctx, input }) => service.listPolicyReviews(ctx.user, input)),
  departures: protectedProcedure.input(range).query(({ ctx, input }) => listPolicyDepartures(ctx.user, input)),
  explain: protectedProcedure.input(z.object({
    id: z.string().uuid(),
    reason: z.string().trim().max(2000).optional(),
    attendanceClaim: z.enum(["present", "absent"]).optional(),
    departureAuthorization: z.enum(departureChoices).optional(),
  })).mutation(({ ctx, input }) => safe(() => service.explainPolicyReview(ctx.user, input))),
  resolve: protectedProcedure.input(z.object({ id: z.string().uuid(), decision: z.enum(["confirmed", "excused", "unauthorized_absence", "corrected", "refer_overtime", "refer_salary"]), reason, issueHash: z.string().length(64).optional(), checkInTime: z.string().datetime({ offset: true }).optional(), checkOutTime: z.string().datetime({ offset: true }).optional() })).mutation(({ ctx, input }) => safe(() => service.resolvePolicyReview(ctx.user, input))),
  history: protectedProcedure.input(z.object({ id: z.string().uuid() })).query(({ ctx, input }) => safe(() => service.policyReviewHistory(ctx.user, input.id))),
});
