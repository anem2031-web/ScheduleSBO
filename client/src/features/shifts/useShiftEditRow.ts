import { useCallback, useEffect, useState } from "react";

type EditScope = {
  userId: number | undefined;
  weekStart: string;
  enabled: boolean;
  workers: readonly { id: number }[] | undefined;
};
type EditRow = {
  userId: number;
  weekStart: string;
  workerId: number;
};

// Reconcile by worker ID rather than the row's index or the latest attendance
// object. A worker who leaves the visible roster must be selected again.
export function resolveEditRow(
  { userId, weekStart, enabled, workers }: EditScope,
  previous: EditRow | null,
  toggleId?: number,
) {
  if (!enabled || userId == null || !workers?.length) return null;
  const current =
    previous?.userId === userId && previous.weekStart === weekStart
      ? previous
      : null;
  if (toggleId != null && current?.workerId === toggleId) return null;
  const next = toggleId == null ? current : { userId, weekStart, workerId: toggleId };
  return next && workers.some((worker) => worker.id === next.workerId) ? next : null;
}

export function useShiftEditRow(scope: EditScope) {
  const { userId, weekStart, enabled, workers } = scope;
  const [selected, setSelected] = useState<EditRow | null>(null);
  const current = resolveEditRow(scope, selected);
  const clear = useCallback(() => setSelected(null), []);
  useEffect(() => {
    if (selected && !current) clear();
  }, [selected, current, clear]);
  const toggleWorker = useCallback(
    (id: number) => {
      setSelected((previous) =>
        resolveEditRow({ userId, weekStart, enabled, workers }, previous, id),
      );
    },
    [userId, weekStart, enabled, workers],
  );
  return { editWorkerId: current?.workerId ?? null, toggleWorker, clear };
}
