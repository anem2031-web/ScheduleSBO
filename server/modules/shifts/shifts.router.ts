import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { protectedProcedure, router } from "../../_core/trpc";
import { isCalendarDate, sundayOf } from "../../../shared/weekly-schedule";
import { hasPermission, SCHEDULE_READ } from "../../shared/rbac";
import {
  getShiftsBoard,
  progressiveShiftsBoard,
  ShiftsAccessError,
} from "./shifts.service";

export const shiftsBoardInput = z
  .object({
    weekStart: z
      .string()
      .refine(
        (value) => isCalendarDate(value) && sundayOf(value) === value,
        "اختر أسبوعًا يبدأ يوم الأحد",
      ),
    language: z.enum(["ar", "en", "ur"]).optional(),
    center: z.string().trim().max(255).optional(),
    locationId: z.number().int().positive().optional(),
    departmentId: z.number().int().positive().optional(),
    search: z.string().trim().max(100).optional(),
    offset: z.number().int().nonnegative().max(1_000_000).optional(),
    limit: z.number().int().min(1).max(100).optional(),
  })
  .strict();
export const shiftsRouter = router({
  changes: protectedProcedure
    .input(
      z
        .object({
          page: shiftsBoardInput,
          known: z.array(z.string().regex(/^[a-f0-9]{32}$/)).max(100),
        })
        .strict(),
    )
    .query(async ({ ctx, input }) => {
      if (!hasPermission(ctx.user, SCHEDULE_READ))
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "ليس لديك صلاحية عرض الشفتات",
        });
      // Client hints can suppress unchanged rows, never expand the server's scope.
      const view = await getShiftsBoard(ctx.user, input.page);
      const known = new Set(input.known);
      return {
        ...view,
        workers: view.workers.filter(
          (_, i) => !known.has(view.rowKeys?.[i] ?? ""),
        ),
      };
    }),
  progressive: protectedProcedure
    .input(shiftsBoardInput)
    .query(async function* ({ ctx, input }) {
      if (!hasPermission(ctx.user, SCHEDULE_READ))
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "ليس لديك صلاحية عرض الشفتات",
        });
      yield* progressiveShiftsBoard(ctx.user, input);
    }),
  board: protectedProcedure
    .input(shiftsBoardInput)
    .query(async ({ ctx, input }) => {
      if (!hasPermission(ctx.user, SCHEDULE_READ))
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "ليس لديك صلاحية عرض الشفتات",
        });
      try {
        return await getShiftsBoard(ctx.user, input);
      } catch (error) {
        if (error instanceof ShiftsAccessError)
          throw new TRPCError({ code: "FORBIDDEN", message: error.message });
        throw error;
      }
    }),
});
