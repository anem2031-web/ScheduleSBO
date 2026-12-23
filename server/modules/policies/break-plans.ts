import { and, desc, eq, gte, inArray, lte, ne, or } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import {
  branches,
  departments,
  workers,
  workerScheduleSettings,
  workBreakDays,
  workBreakPolicies,
} from "../../../drizzle/schema";
import {
  breakPolicyInput,
  breakSlots,
  resolveBreakPlan,
  type BreakPlan,
  type BreakProfile,
  type BreakRule,
} from "../../../shared/paid-breaks";
import { operationalDate } from "../../../shared/operational-day";
import {
  getPolicyForDate,
  isPolicySchemaMissing,
  requirePolicyDb,
  type PolicyClient,
} from "./policy-storage";
import { requirePolicyManagement, type PolicyActor } from "./policy-access";
import type { z } from "zod";

export function breakBook(
  rules: BreakRule[] = [],
  snapshots: (Pick<BreakPlan, "slots" | "graceMinutes" | "ruleId"> & {
    workerId: number;
    workDate: string;
  })[] = [],
  profiles: BreakProfile[] = [],
  ready = true,
) {
  const frozen = new Map(
    snapshots.map((s) => [s.workerId + ":" + s.workDate, s]),
  );
  const profile = new Map(profiles.map((p) => [p.workerId, p]));
  return {
    ready,
    plan(
      workerId: number,
      day: string,
      override: number | null | undefined,
      base: { breakMinutes: number; breakGraceMinutes: number },
    ): BreakPlan {
      const row = frozen.get(workerId + ":" + day);
      if (row)
        return {
          slots: breakSlots.parse(row.slots),
          graceMinutes: row.graceMinutes,
          ruleId: row.ruleId,
          frozen: true,
        };
      return resolveBreakPlan(
        rules,
        day,
        { ...profile.get(workerId), workerId, override },
        base,
      );
    },
  };
}

// Use the worker's primary organization for a single daily limit, even when
// two supervisors assign this person to different sites on the same day.
export async function readBreakBook(
  db: Pick<PolicyClient, "select">,
  ids: number[],
  from: string,
  to: string,
) {
  if (!ids.length) return breakBook();
  try {
    const [rules, snapshots] = await Promise.all([
      db
        .select()
        .from(workBreakPolicies)
        .where(
          and(
            lte(workBreakPolicies.effectiveFrom, to),
            or(
              ne(workBreakPolicies.scope, "worker"),
              inArray(workBreakPolicies.targetId, ids),
            ),
          ),
        ),
      db
        .select()
        .from(workBreakDays)
        .where(
          and(
            inArray(workBreakDays.workerId, ids),
            gte(workBreakDays.workDate, from),
            lte(workBreakDays.workDate, to),
          ),
        ),
    ]);
    const profiles: BreakProfile[] = [];
    if (
      rules.some(
        (rule) => rule.scope === "department" || rule.scope === "center",
      )
    ) {
      const [people, centers] = await Promise.all([
        db
          .select({
            workerId: workers.id,
            departmentId: workers.departmentId,
            branch: workerScheduleSettings.branch,
          })
          .from(workers)
          .leftJoin(
            workerScheduleSettings,
            eq(workerScheduleSettings.workerId, workers.id),
          )
          .where(inArray(workers.id, ids)),
        db
          .select({
            id: branches.id,
            code: branches.code,
            name: branches.nameAr,
          })
          .from(branches),
      ]);
      for (const person of people)
        profiles.push({
          ...person,
          centerId: centers.find((c) =>
            [String(c.id), c.code, c.name].includes(person.branch ?? ""),
          )?.id,
        });
    }
    return breakBook(
      rules.map((row) => ({
        ...row,
        slots: breakSlots.nullable().parse(row.slots),
      })),
      snapshots,
      profiles,
    );
  } catch (error) {
    if (!isPolicySchemaMissing(error)) throw error;
    return breakBook([], [], [], false);
  }
}

export async function freezeBreakPlan(
  tx: PolicyClient,
  workerId: number,
  workDate: string,
  plan: BreakPlan,
  approvedBy: number,
) {
  if (plan.frozen) return;
  await tx
    .insert(workBreakDays)
    .values({
      workerId,
      workDate,
      slots: plan.slots,
      graceMinutes: plan.graceMinutes,
      ruleId: plan.ruleId,
      approvedBy,
    });
}

export async function breakConfiguration(actor: PolicyActor) {
  requirePolicyManagement(actor);
  const db = await requirePolicyDb();
  const [rules, centers, teams, people] = await Promise.all([
    db
      .select()
      .from(workBreakPolicies)
      .orderBy(
        desc(workBreakPolicies.effectiveFrom),
        desc(workBreakPolicies.id),
      ),
    db.select({ id: branches.id, name: branches.nameAr }).from(branches),
    db
      .select({ id: departments.id, name: departments.nameAr })
      .from(departments),
    db
      .select({
        id: workers.id,
        name: workers.nameAr,
        nameEn: workers.nameEn,
        nameUr: workers.nameUr,
        employeeId: workers.employeeId,
      })
      .from(workers)
      .where(eq(workers.isActive, true)),
    db
      .select({ workerId: workBreakDays.workerId })
      .from(workBreakDays)
      .limit(1),
  ]);
  return { rules, centers, departments: teams, workers: people };
}

export async function saveBreakPolicy(
  actor: PolicyActor,
  input: z.infer<typeof breakPolicyInput>,
) {
  requirePolicyManagement(actor);
  const data = breakPolicyInput.parse(input);
  if (data.effectiveFrom <= operationalDate())
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "اختر يومًا وظيفيًا قادمًا لسريان سياسة الاستراحة.",
    });
  const db = await requirePolicyDb();
  const policy = await getPolicyForDate(data.effectiveFrom, db);
  if (!policy)
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: "انشر سياسة الدوام الأساسية أولًا لتفعيل احتساب الاستراحات.",
    });
  const table =
    data.scope === "worker"
      ? workers
      : data.scope === "department"
        ? departments
        : branches;
  if (data.scope !== "organization") {
    const [target] = await db
      .select({ id: table.id })
      .from(table)
      .where(eq(table.id, data.targetId))
      .limit(1);
    if (!target)
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "نطاق السياسة غير موجود.",
      });
  }
  try {
    await db
      .select({ workerId: workBreakDays.workerId })
      .from(workBreakDays)
      .limit(1);
    await db.insert(workBreakPolicies).values({ ...data, createdBy: actor.id });
    return { success: true };
  } catch (error) {
    const e = error as { code?: string; cause?: { code?: string } };
    if ((e.cause?.code ?? e.code) === "ER_DUP_ENTRY")
      throw new TRPCError({
        code: "CONFLICT",
        message: "يوجد إصدار لهذا النطاق والتاريخ بالفعل.",
      });
    throw error;
  }
}
