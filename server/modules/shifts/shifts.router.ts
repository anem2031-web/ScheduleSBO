import { z } from "zod";
import { closureWeek, previewClosure, saveClosure } from "./early-closure";
import { TRPCError } from "@trpc/server";
import { protectedProcedure, router } from "../../_core/trpc";
import { isCalendarDate, sundayOf } from "../../../shared/weekly-schedule";
import { hasPermission, SCHEDULE_EXPORT, SCHEDULE_READ } from "../../shared/rbac";
import {
  getShiftsBoard,
  getRosterExport,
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
const closureInput = z.object({
  centerId: z.number().int().positive(),
  date: z.string().refine(isCalendarDate),
  time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).nullable(),
  revision: z.number().int().nonnegative(),
}).strict();
export const shiftsRouter = router({
  rosterExport: protectedProcedure
    .input(shiftsBoardInput.pick({ weekStart: true, language: true }))
    .query(({ ctx, input }) => {
      if (!hasPermission(ctx.user, SCHEDULE_READ) || !hasPermission(ctx.user, SCHEDULE_EXPORT))
        throw new TRPCError({ code: "FORBIDDEN", message: "ليس لديك صلاحية تصدير الجداول" });
      return getRosterExport(ctx.user, input);
    }),
  closureWeek: protectedProcedure.input(shiftsBoardInput.pick({ weekStart: true }))
    .query(({ctx,input}) => closureWeek(ctx.user,input.weekStart)),
  previewClosure: protectedProcedure.input(closureInput)
    .query(({ctx,input}) => previewClosure(ctx.user,input)),
  saveClosure: protectedProcedure.input(closureInput.extend({fingerprint:z.string().length(64)}))
    .mutation(({ctx,input}) => saveClosure(ctx.user,input)),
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
