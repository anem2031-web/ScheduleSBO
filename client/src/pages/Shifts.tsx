import { DashboardLayout } from "@/components/DashboardLayout";
import { ShiftsBoard } from "@/features/shifts/ShiftsBoard";
import { useAuth } from "@/_core/hooks/useAuth";
import { permits } from "@shared/access-control";
import { SupervisorShifts } from "@/features/shifts/SupervisorShifts";

export default function Shifts() {
  const { user } = useAuth();
  return (
    <DashboardLayout>
      {user?.role === "supervisor" && permits(user.permissions ?? [], "schedule:read")
        ? <SupervisorShifts key={user.id} />
        : <ShiftsBoard />}
    </DashboardLayout>
  );
}
