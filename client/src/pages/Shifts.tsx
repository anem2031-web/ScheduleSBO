import { DashboardLayout } from "@/components/DashboardLayout";
import { ShiftsBoard } from "@/features/shifts/ShiftsBoard";

export default function Shifts() {
  return (
    <DashboardLayout>
      <ShiftsBoard />
    </DashboardLayout>
  );
}
