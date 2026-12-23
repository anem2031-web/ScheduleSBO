import { createHash } from "node:crypto";
import type { Translation } from "../../../drizzle/schema";
import type { ShiftsBoardInput } from "../../../shared/shifts";
import type { DestinationCatalog } from "../schedules/work-destination";

// A renamed entity must not inherit the old display name.
export function rosterNameKey(source: string) {
  return "name:" + createHash("sha256").update(source.trim()).digest("hex");
}

type Alias = Pick<Translation, "id" | "entityType" | "entityId" | "fieldName" | "language" | "value">;

/** Project labels after authorization. Never replace identifiers or the canonical center name. */
export function rosterLabels(
  catalog: DestinationCatalog,
  language: ShiftsBoardInput["language"] = "ar",
  aliases: Alias[] = [],
) {
  const lookup = new Map<string, Alias>();
  for (const row of aliases) {
    if (language === "ar" || row.language !== language || !row.value.trim()) continue;
    const key = [row.entityType, row.entityId, row.fieldName].join(":");
    if ((lookup.get(key)?.id ?? -1) < row.id) lookup.set(key, row);
  }
  function alias(type: string, id: number, source: string) {
    if (!lookup.size) return;
    const key = [type, id, rosterNameKey(source)].join(":");
    return lookup.get(key)?.value.trim();
  }
  function localized(en?: string | null, ur?: string | null) {
    return (language === "en" ? en : language === "ur" ? ur : null)?.trim() || undefined;
  }
  function places(type: string, rows: { id: number; nameAr: string; nameEn?: string | null }[]) {
    return new Map(rows.map(row => [
      row.id, localized(row.nameEn) ?? alias(type, row.id, row.nameAr) ?? row.nameAr,
    ]));
  }
  const supervisors = new Map<number, { source: string; display: string }>();
  return {
    centers: places("shift_center", catalog.centers),
    locations: places("shift_location", catalog.locations),
    departments: new Map(catalog.departments.map(row => [
      row.id, localized(row.nameEn, row.nameUr) ?? row.nameAr,
    ])),
    jobs: new Map((catalog.jobTitles ?? []).map(row => [
      row.id, localized(row.titleEn, row.titleUr) ?? row.titleAr,
    ])),
    supervisor(id: number, source: string) {
      const cached = supervisors.get(id);
      if (cached?.source === source) return cached.display;
      const display = alias("shift_supervisor", id, source) ??
        (source === "مشرف " + id ? localized("Supervisor " + id, "سپروائزر " + id) : undefined) ?? source;
      supervisors.set(id, { source, display });
      return display;
    },
    fallback(source: string) {
      switch (source) {
        case "مركز غير محدد": return localized("Unspecified center", "مرکز متعین نہیں") ?? source;
        case "مواقع متعددة — يلزم تحديد الموقع": return localized("Multiple locations — select one", "متعدد مقامات — ایک منتخب کریں") ?? source;
        case "موقع غير محدد": return localized("Unspecified location", "مقام متعین نہیں") ?? source;
        case "قسم غير محدد": return localized("Unspecified department", "شعبہ متعین نہیں") ?? source;
        case "مهمة غير محددة": return localized("Unspecified role", "ذمہ داری متعین نہیں") ?? source;
        default: return source;
      }
    },
  };
}
