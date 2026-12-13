import { Skeleton } from "./ui/skeleton";

export function DashboardLayoutSkeleton() {
  return (
    <div className="mx-auto min-h-screen w-full max-w-[1600px] space-y-6 p-4 lg:p-6" aria-busy="true">
      <div className="flex items-center justify-between gap-3">
        <Skeleton className="h-9 w-24 rounded-full bg-white/70" />
        <Skeleton className="h-12 w-1/2 rounded-full bg-white/70" />
        <Skeleton className="h-10 w-20 rounded-full bg-white/70" />
      </div>
      <Skeleton className="h-10 w-36 rounded-full bg-white/60" />
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-28 rounded-3xl bg-white/75" />
        ))}
      </div>
      <Skeleton className="h-72 rounded-3xl bg-white/75" />
    </div>
  );
}
