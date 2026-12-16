import { asc, eq } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import { workerOvertimePolicies, workerPolicyHours, workers } from "../../../drizzle/schema";
import { operationalDate } from "../../../shared/operational-day";
import {
  reconstructWorkerDuty, weeklyTargetMinutes, weeklyTargetStart,
  type WorkerDutyValue, type WorkerOvertimePolicy,
} from "../../../shared/worker-duty";
import { overtimeHistory } from "./worker-overtime";
import { policyContentHash, queuePolicyAction, type PolicyClient } from "./policy-storage";

type Revision = WorkerOvertimePolicy & { effectiveFrom: string };
type Hours = Pick<typeof workerPolicyHours.$inferSelect,
  "effectiveFrom" | "requiredMinutes" | "hoursIncludeBreak" | "breakMinutes">;

// Replay future boundaries in order. A later hours edit or mode change must
// still take effect after an earlier change is inserted into the timeline.
export function targetRevisions(
  start: string,
  fallback: Pick<WorkerDutyValue, "enteredMinutes">,
  hours: Hours[],
  policies: Revision[],
  requestedMode?: WorkerOvertimePolicy["mode"],
) {
  const changes: Revision[] = [];
  const dates = new Set([start]);
  for (const h of hours) if (h.effectiveFrom > start) dates.add(weeklyTargetStart(h.effectiveFrom));
  for (const p of policies) if (p.effectiveFrom > start) dates.add(p.effectiveFrom);
  let current = policies.filter(p => p.effectiveFrom < start).at(-1);
  let priorMode = current?.mode;
  for (const effectiveFrom of [...dates].sort()) {
    const saved = policies.find(p => p.effectiveFrom === effectiveFrom);
    // A future target-only revision must not undo an earlier switch to daily.
    const switchMode = saved && saved.mode !== priorMode ? saved.mode : undefined;
    priorMode = saved?.mode ?? priorMode;
    const mode = (effectiveFrom === start ? requestedMode : undefined) ?? switchMode ?? current?.mode;
    current = saved ?? current;
    if (!mode || (mode === "daily" && current?.mode === mode)) continue;
    const card = hours.filter(h => h.effectiveFrom <= effectiveFrom).at(-1);
    const weeklyMinutes = weeklyTargetMinutes(card ? reconstructWorkerDuty(card) : fallback);
    if (mode === current?.mode && weeklyMinutes === current.weeklyMinutes) continue;
    current = { effectiveFrom, mode, weeklyMinutes };
    changes.push(current);
  }
  return changes;
}

/** Use the same dated policy stream as scheduling, attendance and settlement. */
export async function syncWeeklyTarget(tx: PolicyClient, input: {
  workerId: number;
  effectiveFrom: string;
  duty: Pick<WorkerDutyValue, "enteredMinutes">;
  createdBy: number;
  reason: string;
  requestedMode?: WorkerOvertimePolicy["mode"];
  creating?: boolean;
}) {
  const {workerId, createdBy, reason, requestedMode} = input;
  const start = weeklyTargetStart(input.effectiveFrom);
  if ((requestedMode && start !== input.effectiveFrom) || (!input.creating && start <= operationalDate()))
    throw new TRPCError({code:"BAD_REQUEST",message:"يبدأ تغيير سياسة الإضافي من أحد قادم"});
  await tx.select({id:workers.id}).from(workers).where(eq(workers.id,workerId)).for("update");
  const history = (await overtimeHistory(tx,[workerId])).get(workerId) ?? [];
  const hours = await tx.select().from(workerPolicyHours).where(eq(workerPolicyHours.workerId,workerId))
    .orderBy(asc(workerPolicyHours.effectiveFrom),asc(workerPolicyHours.id));
  const changes = targetRevisions(start,input.duty,hours,history,requestedMode);
  for (const change of changes) {
    const [revision] = await tx.insert(workerOvertimePolicies).values({
      workerId, ...change, createdBy, reason,
    }).$returningId();
    if (!input.creating) await queuePolicyAction({
      workerId, workDate:change.effectiveFrom, action:"refresh_worker_balances",
      eventKey:policyContentHash({workerId,overtimeRevisionId:revision.id}),
      payload:{workerId,fromDate:change.effectiveFrom,overtimeRevisionId:revision.id},
    },tx);
  }
  return changes;
}
