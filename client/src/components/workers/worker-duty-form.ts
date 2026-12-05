import {
  normalizeWorkerDuty,
  reconstructWorkerDuty,
  type WorkerDutyInput,
} from "@shared/worker-duty";

export type WorkerDutyDraft = {
  hours: string;
  hoursIncludeBreak: boolean;
  breakMinutes: string;
};

export function workerDutyDraftInput(draft: WorkerDutyDraft) {
  if (
    !draft.hours.trim() ||
    (draft.hoursIncludeBreak && !draft.breakMinutes.trim())
  )
    throw new Error("Missing duty value");
  const input: WorkerDutyInput = {
    requiredDailyHours: Number(draft.hours),
    hoursIncludeBreak: draft.hoursIncludeBreak,
    breakMinutes: draft.hoursIncludeBreak
      ? Number(draft.breakMinutes)
      : undefined,
  };
  return { input, value: normalizeWorkerDuty(input) };
}

export function workerDutyDraftFromStored(input: {
  requiredMinutes: number;
  hoursIncludeBreak?: boolean;
  breakMinutes?: number | null;
}): WorkerDutyDraft {
  const value = reconstructWorkerDuty(input);
  return {
    hours: String(value.requiredDailyHours),
    hoursIncludeBreak: value.hoursIncludeBreak,
    breakMinutes: String(value.breakMinutes ?? 30),
  };
}
