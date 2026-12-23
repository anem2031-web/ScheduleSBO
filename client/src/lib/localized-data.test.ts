import { describe, expect, it } from "vitest";
import { localizedJobTitle, localizedName, reportLabels } from "./localized-data";

describe("localized data names", () => {
  const worker = { nameAr: "أحمد", nameEn: "Ahmed", nameUr: "احمد" };
  it("changes report labels without losing search keys, hours or the source", () => {
    const row = Object.freeze({ id: 12, name: "أحمد", nameEn: "Ahmed", nameUr: "احمد",
      department: "الحديقة", departmentEn: "Garden", departmentUr: null, minutes: 570 });
    expect(reportLabels(row, "en")).toMatchObject({
      name: "Ahmed", originalName: "أحمد", department: "Garden", originalDepartment: "الحديقة", minutes: 570, id: 12,
    });
    expect(reportLabels(row, "ur")).toMatchObject({ name: "احمد", department: "الحديقة" });
    expect(reportLabels(row, "ar")).toMatchObject({ name: "أحمد", department: "الحديقة" });
  });
  it("displays the stored name for the viewer's language", () => {
    expect(localizedName(worker, "ar")).toBe("أحمد");
    expect(localizedName(worker, "en")).toBe("Ahmed");
    expect(localizedName(worker, "ur")).toBe("احمد");
  });
  it("preserves the original when a translation is missing or blank", () => {
    expect(localizedName({ nameAr: "تولان", nameEn: " " }, "en")).toBe("تولان");
    expect(localizedName({ nameEn: "Ahmed" }, "ur")).toBe("Ahmed");
  });
  it("uses the matching job title instead of always using Arabic", () => {
    expect(localizedJobTitle({ titleAr: "مشرف", titleEn: "Supervisor" }, "en")).toBe("Supervisor");
  });
});
