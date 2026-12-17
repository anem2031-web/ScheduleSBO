import { useState } from "react";
import { useQueries } from "@tanstack/react-query";
import { getQueryKey } from "@trpc/react-query";
import { UserRound } from "lucide-react";
import { permits } from "@shared/access-control";
import type { useAuth } from "@/_core/hooks/useAuth";
import { trpc } from "@/lib/trpc";

type Viewer = Pick<
  NonNullable<ReturnType<typeof useAuth>["user"]>,
  "id" | "role" | "workerId" | "permissions" | "accessScope"
>;
type Workers = readonly { id: number }[];

export function photoBatches(
  viewer: Pick<Viewer, "role" | "permissions" | "workerId"> | null,
  workers: Workers,
) {
  if (!viewer) return [];
  const permissions = viewer.permissions ?? [];
  const self = viewer.role === "worker";
  if (
    !permits(permissions, "workers:read") &&
    !(self && permits(permissions, "workers:read:self"))
  )
    return [];

  // Keep the same batch if the board is re-sorted or attendance is refreshed.
  const ids = new Set<number>();
  for (const { id } of workers) {
    if (
      Number.isInteger(id) &&
      id > 0 &&
      id <= 2147483647 &&
      (!self || id === viewer.workerId)
    )
      ids.add(id);
  }
  const sorted = Array.from(ids).sort((a, b) => a - b);
  const batches: number[][] = [];
  for (let i = 0; i < sorted.length; i += 100)
    batches.push(sorted.slice(i, i + 100));
  return batches;
}

// Load separately from the shifts poll. Only the current viewer and page share
// this short-lived, in-memory cache. Never reuse stale results after denial.
export function useWorkerPhotos(user: Viewer | null, workers: Workers = []) {
  const { client } = trpc.useUtils();
  const batches = photoBatches(user, workers);
  const results = useQueries({
    queries: batches.map((workerIds) => ({
      queryKey: [
        ...getQueryKey(trpc.workers.photos.list, { workerIds }, "query"),
        user?.id,
        user?.role,
        user?.workerId,
        user?.permissions,
        user?.accessScope,
      ],
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        client.workers.photos.list.query({ workerIds }, { signal }),
      staleTime: 60_000,
      gcTime: 15_000,
      retry: false,
      refetchOnWindowFocus: true,
    })),
  });
  const photos: Record<number, string | undefined> = {};
  results.forEach((result, index) => {
    if (!result.isSuccess) return;
    for (const item of result.data.items) {
      if (batches[index].includes(item.workerId))
        photos[item.workerId] = item.jpeg;
    }
  });
  return photos;
}

export function WorkerPhoto({
  jpeg,
  name,
  className = "grid size-10 shrink-0 place-items-center rounded-full bg-amber-100 text-sm font-bold text-amber-950",
}: {
  jpeg?: string;
  name: string;
  className?: string;
}) {
  const [failed, setFailed] = useState<string>();
  return (
    <span className={className} aria-hidden="true">
      {jpeg && jpeg !== failed ? (
        <img
          className="size-full rounded-full object-cover"
          src={`data:image/jpeg;base64,${jpeg}`}
          alt=""
          decoding="async"
          loading="lazy"
          onError={() => setFailed(jpeg)}
        />
      ) : name.trim() ? (
        name
          .trim()
          .split(/\s+/)
          .slice(0, 2)
          .map((word) => word[0])
          .join(" ")
      ) : (
        <UserRound size={17} />
      )}
    </span>
  );
}
