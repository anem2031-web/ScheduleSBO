import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { WeekCopyDialog } from "./WeekCopyDialog";

// Render the contents inline because the dialog portal needs a browser.
vi.mock("@/components/ui/dialog", () => {
  const inline = ({ children }: React.PropsWithChildren) => children;
  return {
    Dialog: inline, DialogContent: inline, DialogHeader: inline,
    DialogTitle: inline, DialogDescription: inline, DialogFooter: inline,
  };
});

afterEach(() => vi.unstubAllGlobals());

it.each([
  ["ar", "نسخ كما هو", "نسخ حسب بطاقة العامل", "من 27 ديسمبر 2026 إلى 2 يناير 2027", "من 3 يناير 2027 إلى 9 يناير 2027"],
  ["en", "Copy as is", "Use worker card hours", "From 27 December 2026 to 2 January 2027", "From 3 January 2027 to 9 January 2027"],
  ["ur", "جوں کا توں نقل کریں", "ملازم کے کارڈ کے مطابق نقل کریں", "27 دسمبر 2026 سے 2 جنوری 2027 تک", "3 جنوری 2027 سے 9 جنوری 2027 تک"],
] as const)("shows the source twice, target once and defaults to card in %s", (language, exact, card, source, target) => {
  vi.stubGlobal("React", React);
  const onCopy = vi.fn();
  const html = renderToStaticMarkup(React.createElement(WeekCopyDialog, {
    language, sourceWeek: "2026-12-27", targetWeek: "2027-01-03", onCancel: vi.fn(), onCopy,
  }));
  expect(html).toContain(exact);
  expect(html).toContain(card);
  // Urdu date punctuation varies across ICU releases.
  const labels = html.replace(/،/g, "");
  expect(labels.split(source)).toHaveLength(3);
  expect(labels.split(target)).toHaveLength(2);
  const inputs = html.match(/<input[^>]+>/g) ?? [];
  expect(inputs).toHaveLength(2);
  expect(inputs.filter(tag => tag.includes("checked"))).toEqual([expect.stringContaining('value="card"')]);
  expect(onCopy).not.toHaveBeenCalled();
});
