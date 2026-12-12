import { isCalendarDate } from "../../../../shared/weekly-schedule";
import type { ReviewKind } from "./policy-ui";

export type PolicyReviewContext = {
  workerId?: number;
  fromDate: string;
  toDate: string;
};

export const POLICY_REPORT_KINDS = [
  "break_excess",
  "early",
  "late",
  "missing_punch",
  "break_issue",
  "break_second",
  "break_unplanned",
] as const;
export type PolicyReportKind = (typeof POLICY_REPORT_KINDS)[number];
export type PolicyReviewTab = "cases" | "reports" | "departures" | "rest" | "breaks";
const allKinds: readonly string[] = [
  "possible_absence",
  ...POLICY_REPORT_KINDS,
];
const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export function isPolicyReportKind(value: string): value is PolicyReportKind {
  return (POLICY_REPORT_KINDS as readonly string[]).includes(value);
}

/** A bookmarked report keeps its worker/date context; malformed context never becomes a query. */
export function policyReviewEntry(search: string, today: string) {
  const query = new URLSearchParams(search);
  const rawFrom = query.get("fromDate"),
    rawTo = query.get("toDate");
  const from = rawFrom && isCalendarDate(rawFrom) ? rawFrom : null;
  const to = rawTo && isCalendarDate(rawTo) ? rawTo : null;
  const rawKind = query.get("kind") ?? "all";
  const kind: ReviewKind | "all" = allKinds.includes(rawKind)
    ? (rawKind as ReviewKind)
    : "all";
  const selectedTab = query.get("tab");
  const tab: PolicyReviewTab =
    selectedTab === "cases" ||
    selectedTab === "reports" ||
    selectedTab === "departures" ||
    selectedTab === "breaks" ||
    selectedTab === "rest"
      ? selectedTab
      : isPolicyReportKind(rawKind)
        ? "reports"
        : "cases";
  const worker = query.get("workerId") ?? "";
  const workerId =
    /^[1-9]\d*$/.test(worker) &&
    Number.isSafeInteger(Number(worker)) &&
    Number(worker) <= 2147483647
      ? Number(worker)
      : undefined;
  const caseId = query.get("caseId");
  return {
    tab,
    kind,
    reportKind: isPolicyReportKind(rawKind)
      ? rawKind
      : ("break_excess" as PolicyReportKind),
    fromDate: from ?? to ?? `${today.slice(0, 7)}-01`,
    toDate: to ?? from ?? today,
    workerId,
    caseId: caseId && uuid.test(caseId) ? caseId : null,
  };
}

type SummaryRow = {
  workerId: number;
  kind: string;
  status: string;
  minutes: number;
};
/** Summaries cover the displayed query only; withdrawn cases never add to a duration total. */
export function policyReviewSummary(rows: readonly SummaryRow[]) {
  const minutesByKind: Record<string, number> = {};
  let awaitingExplanation = 0,
    awaitingHr = 0,
    resolved = 0,
    withdrawn = 0;
  for (const row of rows) {
    if (row.status === "withdrawn") {
      withdrawn++;
      continue;
    }
    if (row.status === "awaiting_explanation") awaitingExplanation++;
    if (row.status === "awaiting_hr" || row.status === "awaiting_settlement") awaitingHr++;
    if (row.status === "resolved") resolved++;
    const minutes = Number.isFinite(row.minutes) ? Math.max(0, row.minutes) : 0;
    minutesByKind[row.kind] =
      Math.round(((minutesByKind[row.kind] ?? 0) + minutes) * 1000000) /
      1000000;
  }
  return {
    count: rows.length,
    workers: new Set(rows.map((row) => row.workerId)).size,
    awaitingExplanation,
    awaitingHr,
    resolved,
    withdrawn,
    minutesByKind,
  };
}

export type SnapshotValue = {
  available: boolean;
  value: string | number | boolean | null;
};
export type SnapshotRow = {
  key: string;
  label: readonly [string, string, string];
  kind:
    | "text"
    | "status"
    | "duration"
    | "hours"
    | "instant"
    | "date"
    | "weekday"
    | "boolean";
  before: SnapshotValue;
  after: SnapshotValue;
};
const fields: {
  key: string;
  label: readonly [string, string, string];
  kind: SnapshotRow["kind"];
}[] = [
  { key: "status", label: ["الحالة", "Status", "حیثیت"], kind: "status" },
  {
    key: "workDate",
    label: ["يوم العمل", "Work date", "کام کا دن"],
    kind: "date",
  },
  {
    key: "minutes",
    label: ["الدقائق المسجلة", "Recorded minutes", "درج شدہ منٹ"],
    kind: "duration",
  },
  {
    key: "requiredMinutes",
    label: ["العمل اليومي المطلوب", "Daily required work", "روزانہ مطلوبہ کام"],
    kind: "duration",
  },
  {
    key: "requiredHoursPerDay",
    label: [
      "ساعات العمل اليومية الصافية",
      "Daily net working hours",
      "روزانہ خالص کام کے اوقات",
    ],
    kind: "hours",
  },
  {
    key: "requiredDailyHours",
    label: ["الساعات المدخلة", "Entered hours", "درج کردہ اوقات"],
    kind: "hours",
  },
  {
    key: "enteredMinutes",
    label: [
      "مدة الدوام المدخلة",
      "Entered duty duration",
      "درج کردہ ڈیوٹی کا دورانیہ",
    ],
    kind: "duration",
  },
  {
    key: "enteredHours",
    label: ["الساعات المدخلة", "Entered hours", "درج کردہ اوقات"],
    kind: "hours",
  },
  {
    key: "hoursIncludeBreak",
    label: [
      "الساعات تشمل الاستراحة",
      "Hours include the break",
      "اوقات میں وقفہ شامل ہے",
    ],
    kind: "boolean",
  },
  {
    key: "weeklyRestDay",
    label: ["يوم الراحة الأسبوعية", "Weekly rest day", "ہفتہ وار آرام کا دن"],
    kind: "weekday",
  },
  {
    key: "effectiveFrom",
    label: ["تاريخ السريان", "Effective date", "نفاذ کی تاریخ"],
    kind: "date",
  },
  {
    key: "startTime",
    label: ["بداية الوردية", "Shift start", "شفٹ کا آغاز"],
    kind: "text",
  },
  {
    key: "endTime",
    label: ["نهاية الوردية", "Shift end", "شفٹ کا اختتام"],
    kind: "text",
  },
  {
    key: "breakMinutes",
    label: ["الاستراحة", "Break", "وقفہ"],
    kind: "duration",
  },
  {
    key: "note",
    label: ["وصف الحالة", "Case description", "کیس کی تفصیل"],
    kind: "text",
  },
  {
    key: "explanation",
    label: ["تفسير المشرف", "Supervisor explanation", "سپروائزر کی وضاحت"],
    kind: "text",
  },
  {
    key: "attendanceClaim",
    label: ["إفادة الحضور", "Attendance statement", "حاضری کا بیان"],
    kind: "status",
  },
  {
    key: "departureAuthorization",
    label: ["تصنيف الخروج", "Departure classification", "روانگی کی درجہ بندی"],
    kind: "status",
  },
  {
    key: "resolution",
    label: ["الإجراء الإداري", "Administration action", "انتظامی کارروائی"],
    kind: "status",
  },
  {
    key: "resolutionNote",
    label: ["سبب القرار", "Decision reason", "فیصلے کی وجہ"],
    kind: "text",
  },
];
const unknown: SnapshotValue = { available: false, value: null };
function record(value: unknown): Record<string, unknown> | null {
  return value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    !(value instanceof Date)
    ? (value as Record<string, unknown>)
    : null;
}
function valueAt(
  source: Record<string, unknown> | null,
  key: string,
): SnapshotValue {
  if (!source || !Object.hasOwn(source, key) || source[key] === undefined)
    return unknown;
  const value = source[key];
  if (value instanceof Date)
    return Number.isFinite(value.getTime())
      ? { available: true, value: value.toISOString() }
      : unknown;
  return value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
    ? { available: true, value }
    : unknown;
}
function equivalent(
  a: SnapshotValue,
  b: SnapshotValue,
  kind: SnapshotRow["kind"],
) {
  if (!a.available || !b.available) return false;
  if (
    (kind === "duration" || kind === "hours") &&
    a.value !== null &&
    b.value !== null &&
    a.value !== "" &&
    b.value !== ""
  )
    return (
      Number.isFinite(Number(a.value)) && Number(a.value) === Number(b.value)
    );
  return a.value === b.value;
}
/** After snapshots are patches: an omitted field is not a cleared value. */
export function policySnapshotChanges(
  beforeSnapshot: unknown,
  afterSnapshot: unknown,
): SnapshotRow[] {
  const before = record(beforeSnapshot),
    after = record(afterSnapshot);
  if (!after) return [];
  const result: SnapshotRow[] = [];
  for (const field of fields) {
    const next = valueAt(after, field.key);
    if (!next.available) continue;
    const previous =
      beforeSnapshot === null
        ? { available: true, value: null }
        : valueAt(before, field.key);
    if (equivalent(previous, next, field.kind)) continue;
    result.push({ ...field, before: previous, after: next });
  }
  const correction = record(after.correction);
  if (correction) {
    for (const field of [
      {
        key: "checkInTime",
        beforeKey: "beforeCheckInTime",
        label: ["وقت الحضور", "Check-in time", "آمد کا وقت"] as const,
      },
      {
        key: "checkOutTime",
        beforeKey: "beforeCheckOutTime",
        label: ["وقت الانصراف", "Check-out time", "روانگی کا وقت"] as const,
      },
    ]) {
      const next = valueAt(correction, field.key);
      if (!next.available) continue;
      const previous = valueAt(correction, field.beforeKey);
      if (!equivalent(previous, next, "instant"))
        result.push({
          key: `correction.${field.key}`,
          label: field.label,
          kind: "instant",
          before: previous,
          after: next,
        });
    }
  }
  return result;
}
