import { Skeleton } from "./ui/skeleton";
import { useTheme } from "@/contexts/ThemeContext";

export function DashboardLayoutSkeleton() {
  const { theme } = useTheme();
  if (theme === "light")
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
  return (
    <div className="flex min-h-screen bg-background">
      {/* Sidebar skeleton */}
      <div className="w-[280px] border-r border-border bg-background p-4 space-y-6">
        {/* Logo area */}
        <div className="flex items-center gap-3 px-2">
          <Skeleton className="h-8 w-8 rounded-md" />
          <Skeleton className="h-4 w-24" />
        </div>

        {/* Menu items */}
        <div className="space-y-2 px-2">
          <Skeleton className="h-10 w-full rounded-lg" />
          <Skeleton className="h-10 w-full rounded-lg" />
          <Skeleton className="h-10 w-full rounded-lg" />
        </div>

        {/* User profile area at bottom */}
        <div className="absolute bottom-4 left-4 right-4">
          <div className="flex items-center gap-3 px-1">
            <Skeleton className="h-9 w-9 rounded-full" />
            <div className="flex-1 space-y-2">
              <Skeleton className="h-3 w-20" />
              <Skeleton className="h-2 w-32" />
            </div>
          </div>
        </div>
      </div>

      {/* Main content skeleton */}
      <div className="flex-1 p-4 space-y-4">
        {/* Content blocks */}
        <Skeleton className="h-12 w-48 rounded-lg" />
        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          <Skeleton className="h-32 rounded-xl" />
          <Skeleton className="h-32 rounded-xl" />
          <Skeleton className="h-32 rounded-xl" />
        </div>
        <Skeleton className="h-64 rounded-xl" />
      </div>
    </div>
  );
}
