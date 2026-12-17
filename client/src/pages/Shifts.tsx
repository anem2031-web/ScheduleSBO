import { DashboardLayout } from "@/components/DashboardLayout";
import { ShiftsBoard } from "@/features/shifts/ShiftsBoard";
import { useAuth } from "@/_core/hooks/useAuth";
import { useLanguage } from "@/lib/i18n";
import { shiftAccess } from "@/features/shifts/shift-access";
import { shiftText } from "@/features/shifts/shifts-format";

export default function Shifts() {
  const { user } = useAuth();
  const { language } = useLanguage();
  const access = shiftAccess(user);
  return (
    <DashboardLayout>
      {user &&
        (access.read ? (
          <ShiftsBoard
            key={JSON.stringify([
              user.id,
              user.role,
              user.permissions,
              user.accessScope,
            ])}
            access={access}
          />
        ) : (
          <p role="alert" className="rounded-2xl bg-white p-6">
            {shiftText(
              language,
              "ليس لديك صلاحية عرض الشفتات.",
              "You do not have permission to view shifts.",
              "آپ کو شفٹیں دیکھنے کی اجازت نہیں۔",
            )}
          </p>
        ))}
    </DashboardLayout>
  );
}
