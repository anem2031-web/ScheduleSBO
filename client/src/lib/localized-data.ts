/** Select an existing translation, falling back to the original until one is available. */
export function localizedName(
  item: { nameAr?: string | null; nameEn?: string | null; nameUr?: string | null },
  language: "ar" | "en" | "ur",
): string {
  const selected = language === "en" ? item.nameEn : language === "ur" ? item.nameUr : item.nameAr;
  return selected?.trim() || item.nameAr?.trim() || item.nameEn?.trim() || item.nameUr?.trim() || "";
}

/** Review and report endpoints return the Arabic card name as 'name'. */
export function localizedWorkerName(
  worker: { name?: string | null; nameEn?: string | null; nameUr?: string | null } | undefined,
  language: "ar" | "en" | "ur",
) {
  return worker ? localizedName({
    nameAr: worker.name, nameEn: worker.nameEn, nameUr: worker.nameUr,
  }, language) : "";
}

/** Project display names only. Keep the source name for search and the ID for grouping. */
export function reportLabels<T extends {
  name: string | null;
  nameEn?: string | null;
  nameUr?: string | null;
  department?: string | null;
  departmentEn?: string | null;
  departmentUr?: string | null;
}>(row: T, language: "ar" | "en" | "ur") {
  return {
    ...row,
    originalName: row.name,
    originalDepartment: row.department,
    name: localizedWorkerName(row, language),
    department: localizedName({
      nameAr: row.department, nameEn: row.departmentEn, nameUr: row.departmentUr,
    }, language),
  };
}

export function localizedJobTitle(
  item: { titleAr?: string | null; titleEn?: string | null; titleUr?: string | null },
  language: "ar" | "en" | "ur",
): string {
  return localizedName({nameAr: item.titleAr, nameEn: item.titleEn, nameUr: item.titleUr}, language);
}
