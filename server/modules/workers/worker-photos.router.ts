import { TRPCError } from "@trpc/server";
import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { workers, workerBiometricLinks as links, workerProfilePhotos as photos } from "../../../drizzle/schema";
import { protectedProcedure, router } from "../../_core/trpc";
import { getDb } from "../../shared/db";
import { hasPermission, requirePermission } from "../../shared/rbac";
import { getScopedWorkerIds } from "../../shared/worker-scope";

export const workerPhotosRouter = router({
  list: protectedProcedure
    .input(z.object({
      workerIds: z.array(z.number().int().min(1).max(2147483647)).min(1).max(100),
    }).strict())
    .query(async ({ ctx, input }) => {
      const user = ctx.user;
      if (!(user.role === "worker" && hasPermission(user, "workers:read:self"))) {
        requirePermission(user, "workers:read");
      }
      const scope = await getScopedWorkerIds(user);
      const allowed = new Set(scope);
      const ids = new Set(input.workerIds.filter(id => scope === undefined || allowed.has(id)));
      if (!ids.size) return { items: [] };
      const db = await getDb();
      if (!db) return { items: [] };
      try {
        const rows = await db.select({
          workerId: photos.workerId, jpeg: photos.jpegBase64,
          employeeId: photos.employeeId, currentEmployeeId: workers.employeeId,
          sourcePin: photos.sourcePin, sourceLinkId: photos.sourceLinkId,
          activeLinkId: links.id, activePin: links.pin, fingerprintId: workers.fingerprintId,
        }).from(photos)
          .innerJoin(workers, eq(workers.id, photos.workerId))
          .leftJoin(links, eq(links.activeWorkerId, workers.id))
          .where(and(inArray(photos.workerId, [...ids]), eq(workers.isActive, true),
            inArray(workers.status, ["active", "on_leave"])));
        const items = rows.filter(row => {
          if (!ids.has(row.workerId) || row.employeeId !== row.currentEmployeeId) return false;
          // A revoked or replaced biometric link must never transfer its photo.
          if (row.sourceLinkId !== null) {
            return row.sourceLinkId === row.activeLinkId && row.sourcePin === row.activePin;
          }
          // Manually confirmed mappings are private to the original worker card.
          return row.activeLinkId === null
            ? row.fingerprintId === row.employeeId
            : row.sourcePin === row.activePin;
        }).map(({ workerId, jpeg }) => ({ workerId, jpeg }));
        return { items };
      } catch {
        throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "تعذر تحميل صور العمال" });
      }
    }),
});
