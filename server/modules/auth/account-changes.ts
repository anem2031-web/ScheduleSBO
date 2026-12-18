import { TRPCError } from "@trpc/server";
import { and, eq, ne, or, sql } from "drizzle-orm";
import { z } from "zod";
import { auditLogs, users, type User } from "../../../drizzle/schema";
import {
  MIN_PASSWORD_LENGTH, PASSWORD_LENGTH_MESSAGE, USERNAME_MESSAGE,
  USERNAME_PATTERN, normalizeUsername,
} from "../../../shared/access-control";
import { getDb } from "../../shared/db";
import { comparePassword, hashPassword } from "./auth.service";
import { disconnectAccount } from "./session-events";

export const loginName = z.string().transform(normalizeUsername)
  .pipe(z.string().regex(USERNAME_PATTERN, USERNAME_MESSAGE));
export const contactEmail = z.string().trim().max(320).transform(value => value.toLowerCase() || undefined)
  .pipe(z.string().email("صيغة البريد الإلكتروني غير صحيحة").optional()).nullish();
export const newPassword = z.string().min(MIN_PASSWORD_LENGTH, PASSWORD_LENGTH_MESSAGE)
  .refine(value => Boolean(value.trim()) && Buffer.byteLength(value) <= 72,
    "أدخل كلمة مرور غير فارغة بطول لا يتجاوز 72 بايت");

const confirmation = { message: "كلمتا المرور غير متطابقتين", path: ["confirmPassword"] };
export const personalChange = z.object({
  currentPassword: z.string().min(1),
  newPassword,
  confirmPassword: z.string(),
}).strict().refine(input => input.newPassword === input.confirmPassword, confirmation);

export const accountEdit = z.object({
  userId: z.number().int().positive(),
  name: z.string().trim().min(2).max(255),
  username: loginName.or(z.literal("")),
  email: contactEmail,
  newPassword: newPassword.or(z.literal("")).optional(),
  confirmPassword: z.string().optional(),
}).strict().refine(input => (input.newPassword || "") === (input.confirmPassword || ""), confirmation);

type Edit = z.infer<typeof accountEdit>;
type Personal = z.infer<typeof personalChange>;
const conflict = () => new TRPCError({ code: "CONFLICT", message: "اسم الدخول أو البريد الإلكتروني مستخدم بالفعل" });

export async function saveAccountChange(actor: User, input: Edit | Personal) {
  const edit = "userId" in input ? input : null;
  if (edit && actor.role !== "admin") throw new TRPCError({ code: "FORBIDDEN" });
  if (edit?.userId === actor.id && input.newPassword) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "غيّر كلمة مرورك من حسابي باستخدام كلمة المرور الحالية" });
  }
  if ("currentPassword" in input && (!actor.passwordHash ||
    !await comparePassword(input.currentPassword, actor.passwordHash))) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "كلمة المرور الحالية غير صحيحة" });
  }
  const userId = edit?.userId ?? actor.id;
  const passwordHash = input.newPassword ? await hashPassword(input.newPassword) : undefined;
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
  let previousVersion: number;
  try {
    previousVersion = await db.transaction(async tx => {
      const [target] = await tx.select().from(users).where(eq(users.id, userId)).for("update");
      if (!target) throw new TRPCError({ code: "NOT_FOUND", message: "الحساب غير موجود" });
      if (!edit && (!target.isActive || target.sessionVersion !== actor.sessionVersion ||
          target.passwordHash !== actor.passwordHash)) {
        throw new TRPCError({ code: "CONFLICT", message: "تغيّرت الجلسة. سجّل الدخول من جديد" });
      }
      const before = { name: target.name, username: target.username, email: target.email };
      const profile = edit ? { name: edit.name, username: edit.username || null, email: edit.email || null } : undefined;
      if (profile) {
        // Only pre-existing email-only accounts may keep an empty username.
        if (!profile.username && (target.username || !profile.email)) {
          throw new TRPCError({ code: "BAD_REQUEST", message: USERNAME_MESSAGE });
        }
        const [duplicate] = await tx.select({ id: users.id }).from(users).where(and(
          ne(users.id, userId), or(
            profile.username ? eq(sql`LOWER(${users.username})`, profile.username) : undefined,
            profile.email ? eq(sql`LOWER(${users.email})`, profile.email) : undefined,
          ),
        )).limit(1);
        if (duplicate) throw conflict();
      }
      await tx.update(users).set({
        ...profile,
        ...(passwordHash && { passwordHash, sessionVersion: target.sessionVersion + 1 }),
      }).where(eq(users.id, userId));
      // Keep the update and its audit event atomic. Never serialize raw input.
      await tx.insert(auditLogs).values({
        entityType: "users", entityId: userId, performedBy: actor.id, action: "update",
        oldValues: profile ? JSON.stringify(before) : undefined,
        newValues: JSON.stringify({ ...profile, passwordChanged: Boolean(passwordHash) }),
        reason: !edit ? "تغيير كلمة المرور الشخصية" : passwordHash ? "إعادة تعيين كلمة مرور الحساب" : "تعديل بيانات الحساب",
      });
      return target.sessionVersion;
    });
  } catch (error) {
    if (error instanceof TRPCError) throw error;
    const dbError = error as { code?: string; cause?: { code?: string } };
    if ((dbError.cause?.code ?? dbError.code) === "ER_DUP_ENTRY") throw conflict();
    throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "تعذر حفظ الحساب" });
  }
  if (passwordHash) disconnectAccount(userId, previousVersion);
  return { success: true, passwordChanged: Boolean(passwordHash) };
}
