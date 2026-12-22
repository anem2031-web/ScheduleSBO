import { z } from "zod";
import { normalizeWorkerDuty } from "../../../shared/worker-duty";
import { workerPhoneNumberSchema } from "../../../shared/worker-phone";

export const workerStatusSchema = z.enum([
  "active",
  "inactive",
  "on_leave",
  "terminated",
]);

const optionalTrimmed = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .transform((value) => value || undefined);

export const employeeIdSchema = z
  .string()
  .trim()
  .min(1, "الرقم الوظيفي مطلوب")
  .max(50, "الرقم الوظيفي يجب ألا يتجاوز 50 حرفًا")
  .regex(
    /^[A-Za-z0-9_-]+$/,
    "الرقم الوظيفي يقبل الحروف الإنجليزية والأرقام والشرطة فقط",
  )
  .transform((value) => value.toUpperCase());

export const fingerprintIdSchema = z
  .string()
  .trim()
  .max(50, "رقم البصمة يجب ألا يتجاوز 50 حرفًا")
  .optional()
  .transform((value) => value || undefined);

const workerFieldsSchema = z.object({
  sourceLanguage: z.enum(["ar", "en", "ur"]).optional(),
  employeeId: employeeIdSchema,
  fingerprintId: fingerprintIdSchema,
  phoneNumber: workerPhoneNumberSchema,
  nameAr: z.string().trim().min(2, "اسم العامل بالعربية مطلوب").max(255),
  nameEn: optionalTrimmed(255),
  nameUr: optionalTrimmed(255),
  nationality: optionalTrimmed(100),
  preferredLanguage: z.enum(["ar", "en", "ur", "hi", "bn", "ne", "fil"]).optional(),
  locationId: z.number().int().positive().nullable().optional(),
  departmentId: z.number().int().positive(),
  jobTitleId: z.number().int().positive(),
  primarySupervisorId: z.number().int().positive().optional(),
  hireDate: z.union([z.string().date("تاريخ التعيين غير صحيح"), z.literal("").transform(() => null), z.null()]).optional(),
  status: workerStatusSchema.default("active"),
});

const overtimePolicy = z.object({
  mode:z.enum(["daily","weekly"]),
  weeklyMinutes:z.number().int().min(30).max(7*24*60),
}).optional();

export const createWorkerSchema = workerFieldsSchema.extend({ overtimePolicy, requiredDailyHours:z.number().min(0.5).max(24).optional(),hoursIncludeBreak:z.boolean().optional(),breakMinutes:z.number().int().min(0).max(120).optional() }).superRefine((value, ctx) => {
  try{normalizeWorkerDuty({requiredDailyHours:value.requiredDailyHours??9,hoursIncludeBreak:value.hoursIncludeBreak,breakMinutes:value.breakMinutes});}catch(error){ctx.addIssue({code:"custom",path:["requiredDailyHours"],message:error instanceof Error?error.message:"ساعات العمل غير صالحة"});}
  if (!value.nameAr && !value.nameEn && !value.nameUr) {
    ctx.addIssue({ code: "custom", path: ["nameAr"], message: "أدخل اسم العامل بلغة واحدة على الأقل" });
  }
  const sourceField = value.sourceLanguage === "en" ? "nameEn" : value.sourceLanguage === "ur" ? "nameUr" : "nameAr";
  if (value.sourceLanguage && !value[sourceField]) {
    ctx.addIssue({ code: "custom", path: [sourceField], message: "أدخل الاسم باللغة الأصلية المحددة" });
  }
});

export const updateWorkerSchema = workerFieldsSchema
  .omit({ employeeId: true })
  .partial()
  .extend({ id: z.number().int().positive(), stoppedOn:z.string().date().optional(), stopReason:z.string().trim().min(3).max(1000).optional() });

export const workerDutySettingsSchema = z.object({
  overtimePolicy,
  workerId: z.number().int().positive(),
  requiredDailyHours: z
    .number()
    .min(0.5, "أدخل ساعات يومية لا تقل عن نصف ساعة")
    .max(24, "الساعات اليومية لا تتجاوز 24 ساعة"),
  hoursIncludeBreak:z.boolean().optional(),
  breakMinutes:z.number().int().min(0).max(120).optional(),
  weeklyRestDay: z.number().int().min(0).max(6).nullable(),
  branch: z.string().trim().min(1).max(50).nullable(),
  effectiveFrom: z.string().date().optional(),
  changeReason: z.string().trim().min(3).max(2000).optional(),
}).superRefine((value,ctx)=>{try{normalizeWorkerDuty(value);}catch(error){ctx.addIssue({code:"custom",path:["requiredDailyHours"],message:error instanceof Error?error.message:"ساعات العمل غير صالحة"});}});
