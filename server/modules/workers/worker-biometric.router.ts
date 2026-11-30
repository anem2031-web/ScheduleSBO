import { randomUUID } from "node:crypto";
import { TRPCError } from "@trpc/server";
import { and, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { z } from "zod";
import { workerBiometricLinks as links, workers } from "../../../drizzle/schema";
import { adminProcedure, router } from "../../_core/trpc";
import { getDb } from "../../shared/db";
import {
  BiometricSourceReaderError,
  isBiometricCursor,
  readCurrentBiometricDirectory,
  readCurrentBiometricIdentity,
} from "../attendance/biometric-source-reader";

const workerId = z.number().int().min(1).max(2_147_483_647);
const linkId = z.string().uuid();
const identityId = z.string().refine(value => value !== "0" && isBiometricCursor(value));
const linkFields = {
  linkId: links.id,
  workerId: links.workerId,
  streamId: links.streamId,
  identityId: links.identityId,
  pin: links.pin,
  name: links.name,
  deviceName: links.deviceName,
};

function conflict(message: string) {
  return new TRPCError({ code: "CONFLICT", message });
}

function sqlErrorCode(error: unknown): unknown {
  if (!error || typeof error !== "object") return;
  if ("code" in error) return error.code;
  if ("cause" in error && error.cause && typeof error.cause === "object" && "code" in error.cause) {
    return error.cause.code;
  }
}

async function useDatabase<T>(run: (db: NonNullable<Awaited<ReturnType<typeof getDb>>>) => Promise<T>) {
  try {
    const db = await getDb();
    if (!db) throw new Error("DATABASE_NOT_AVAILABLE");
    return await run(db);
  } catch (error) {
    if (error instanceof TRPCError) throw error;
    const code = sqlErrorCode(error);
    if (code === "ER_DUP_ENTRY") throw conflict("هذا المستخدم مرتبط بعامل آخر. حدّث القائمة.");
    if (code === "ER_LOCK_DEADLOCK" || code === "ER_LOCK_WAIT_TIMEOUT") {
      throw conflict("تغيّر الربط أثناء الحفظ. حدّث القائمة وأعد المحاولة.");
    }
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: code === "ER_NO_SUCH_TABLE"
        ? "جدول ربط البصمة غير متاح في قاعدة برنامج الجداول."
        : "تعذر الوصول إلى روابط البصمة. أعد المحاولة.",
    });
  }
}

async function useDirectory<T>(read: () => Promise<T>) {
  try {
    return await read();
  } catch (error) {
    if (error instanceof BiometricSourceReaderError) {
      throw new TRPCError({ code: "BAD_GATEWAY", message: error.message });
    }
    throw error;
  }
}

export const workerBiometricRouter = router({
  links: adminProcedure
    .input(z.object({ workerIds: z.array(workerId).min(1).max(100) }).strict())
    .query(async ({ input }) => ({
      links: await useDatabase(async db => db.select(linkFields).from(links)
        .where(inArray(links.activeWorkerId, input.workerIds))),
    })),

  directory: adminProcedure.query(async () => {
    const directory = await useDirectory(() => readCurrentBiometricDirectory());
    const streamId = directory.items[0]?.streamId;
    if (!streamId) return { configured: directory.configured, items: [] };

    const activeLinks = await useDatabase(async db => db
      .select({ identityId: links.identityId, workerId: links.workerId })
      .from(links)
      .where(and(eq(links.streamId, streamId), isNotNull(links.activeIdentityId))));
    const assigned = new Map(activeLinks.map(link => [link.identityId, link.workerId]));
    return {
      configured: directory.configured,
      items: directory.items.map(item => ({ ...item, linkedWorkerId: assigned.get(item.identityId) ?? null })),
    };
  }),

  link: adminProcedure.input(z.object({
    workerId,
    streamId: z.string().uuid(),
    identityId,
    expectedLinkId: linkId.nullable(),
  }).strict()).mutation(async ({ input, ctx }) => {
    const selected = await useDirectory(() => readCurrentBiometricIdentity(input));
    if (!selected) {
      throw new TRPCError({ code: "NOT_FOUND", message: "هذا المستخدم غير موجود في قائمة البصمة الحالية. حدّث القائمة." });
    }

    return useDatabase(db => db.transaction(async tx => {
      const [worker] = await tx.select({ id: workers.id, isActive: workers.isActive }).from(workers)
        .where(eq(workers.id, input.workerId)).for("update");
      if (!worker?.isActive) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "اختر عاملًا نشطًا للربط." });
      }

      const [current] = await tx.select(linkFields).from(links)
        .where(eq(links.activeWorkerId, worker.id)).for("update");
      if (current?.streamId === selected.streamId && current.identityId === selected.identityId) return current;
      if (current) throw conflict("هذا العامل مرتبط بالفعل. ألغِ الربط الحالي أولًا.");
      if (input.expectedLinkId !== null) throw conflict("تغيّر الربط. حدّث القائمة وأعد المحاولة.");

      const result = { linkId: randomUUID(), workerId: worker.id, ...selected };
      await tx.insert(links).values({
        id: result.linkId,
        workerId: result.workerId,
        streamId: selected.streamId,
        identityId: selected.identityId,
        pin: selected.pin,
        name: selected.name,
        deviceName: selected.deviceName,
        createdBy: ctx.user.id,
        createdAtUtc: sql`UTC_TIMESTAMP(6)`,
      });
      return result;
    }));
  }),

  unlink: adminProcedure.input(z.object({ workerId, expectedLinkId: linkId }).strict())
    .mutation(async ({ input, ctx }) => useDatabase(db => db.transaction(async tx => {
      const [worker] = await tx.select({ id: workers.id }).from(workers)
        .where(eq(workers.id, input.workerId)).for("update");
      if (!worker) throw new TRPCError({ code: "NOT_FOUND", message: "العامل غير موجود." });

      const [current] = await tx.select({ id: links.id }).from(links)
        .where(eq(links.activeWorkerId, worker.id)).for("update");
      if (!current) return { success: true } as const;
      if (current.id !== input.expectedLinkId) throw conflict("تغيّر الربط. حدّث القائمة وأعد المحاولة.");

      await tx.update(links).set({ revokedBy: ctx.user.id, revokedAtUtc: sql`UTC_TIMESTAMP(6)` })
        .where(eq(links.id, current.id));
      return { success: true } as const;
    }))),
});
