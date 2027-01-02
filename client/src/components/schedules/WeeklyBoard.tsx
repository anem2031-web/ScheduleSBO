import { supervisorMessage } from "@/lib/supervisor-message";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { trpc } from "@/lib/trpc";
import { useAuth } from "@/_core/hooks/useAuth";
import { SHIFTS_PAGE_SIZE } from "@shared/shifts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  Loader2,
  Plus,
  Printer,
  Save,
  Trash2,
} from "lucide-react";
import {
  activeSupervisorLink,
  addCalendarDays,
  assertOperationalInterval,
  isCalendarDate,
  riyadhToday,
  sundayOf,
  WEEK_DAY_NAMES,
  type DirectInterval,
} from "@shared/weekly-schedule";
import { buildWeeklyRosterHtml, exportWeeklyPng } from "./weekly-export";
import { formatNumber, normalizeDigits } from "@shared/display-format";
import { permits } from "@shared/access-control";
import {
  workerRestLabel,
  rosterCellKey,
  type RosterDraft,
} from "./weekly-board-model";
import { useRosterModel } from "./useRosterModel";
import { groupWeekChanges, prepareWeekCopy, type CopyIssue, type WeekCopy, type WeekCopyMode } from "./copy-week";
import { WeekCopyDialog } from "./WeekCopyDialog";
import { shiftDaySnapshot } from "@shared/shift-day-snapshot";
import { WeeklyRosterRow } from "./WeeklyRosterRow";
import { useVirtualRoster } from "./useVirtualRoster";
import { PeriodDestinationEditor } from "./PeriodDestinationEditor";
import { useLanguage } from "@/lib/i18n";
import { directPeriod, EMPTY_DESTINATIONS } from "./period-destination";
import { invalidWhatsAppPreview } from "./whatsapp-preview-gating";
import {
  advanceScheduledStart,
  scheduleEditProblem,
} from "@shared/policy-scheduling";
import { allowedIntervalBreak, remainingBreaks } from "@shared/paid-breaks";
import { deriveMorningTakeover, assertPolicyOperationalInterval } from "@shared/work-policy";
import { workspaceEntry } from "@/lib/workspace-entry";
export type { BoardWorker, BoardAssignment } from "./weekly-board-model";
import type { BoardWorker, BoardAssignment } from "./weekly-board-model";
import {ShiftCorrections} from "./ShiftCorrections";
import {
  dayEditChange, prepareDayEdit, stillSameDay, type DayEdit, type LockedDay,
} from "./locked-day-editor";

type Draft = RosterDraft;
const cellKey = rosterCellKey;
const EMPTY_ASSIGNMENTS: BoardAssignment[] = [];

export function WeeklyBoard({ initial, onReturn, lockedDay }: {
  initial?: { weekStart:string; workerId?:number; search?: string; offset?: number };
  onReturn?: (weekStart?: string, pageOffset?: number) => void;
  lockedDay?: LockedDay;
} = {}) {
  const { language } = useLanguage();
  const text = (ar: string, en: string, ur: string) =>
    ({ ar, en, ur })[language];
  const weekday = (index: number) =>
    language === "ar"
      ? WEEK_DAY_NAMES[index]
      : language === "en"
        ? [
            "Sunday",
            "Monday",
            "Tuesday",
            "Wednesday",
            "Thursday",
            "Friday",
            "Saturday",
          ][index]
        : ["اتوار", "پیر", "منگل", "بدھ", "جمعرات", "جمعہ", "ہفتہ"][index];
  const { user } = useAuth();
  const supervisor = user?.role === "supervisor";
  const PAGE_SIZE = supervisor ? SHIFTS_PAGE_SIZE : 32;
  const utils = trpc.useUtils();
  const [entry] = useState(() => initial ?? workspaceEntry(window.location.search));
  const [weekStart, setWeekStart] = useState(
    () => entry.weekStart ?? sundayOf(riyadhToday()),
  );
  const [focusedWorkerId, setFocusedWorkerId] = useState(entry.workerId);
  const [center, setCenter] = useState("");
  const [search, setSearch] = useState(initial?.search ?? "");
  const [querySearch, setQuerySearch] = useState(() => normalizeDigits(search).trim());
  const [offset, setOffset] = useState(initial?.offset ?? 0);
  const filtersSettled = normalizeDigits(search).trim() === querySearch;
  useEffect(() => {
    if (filtersSettled) return;
    const timer = window.setTimeout(() => {
      setQuerySearch(normalizeDigits(search).trim());
      setOffset(0);
      setSelectedWorkers([]);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [search, filtersSettled]);
  const [supervisorId, setSupervisorId] = useState<number | undefined>(
    user?.role === "supervisor" ? user.id : undefined,
  );
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [selectedWorkers, setSelectedWorkers] = useState<number[]>([]);
  const [selectedDates, setSelectedDates] = useState<string[]>([]);
  const [editor, setEditor] = useState<{
    workerId: number;
    date: string;
    intervals: DirectInterval[];
    originalIntervals: DirectInterval[];
    endEdited: boolean[];
    locked?: DayEdit;
  } | null>(null);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [correctionReason, setCorrectionReason] = useState("");
  const [copying, setCopying] = useState(false);
  const [choosingCopy, setChoosingCopy] = useState(false);
  const [copyReport, setCopyReport] = useState<Omit<WeekCopy, "changes">>();
  const [savingWeek, setSavingWeek] = useState(false);
  // Changing sort order must never hide a draft or retarget a bulk selection.
  const [sortLanguage, setSortLanguage] = useState(language);
  useEffect(() => {
    if (!supervisor || focusedWorkerId || language === sortLanguage ||
        editor || copying || Object.keys(drafts).length) return;
    setSortLanguage(language);
    setOffset(0);
    setSelectedWorkers([]);
  }, [supervisor, focusedWorkerId, language, sortLanguage, editor, copying, drafts]);
  const [exporting, setExporting] = useState(false);
  const [printPreview, setPrintPreview] = useState<{
    center: string;
    html: string;
  } | null>(null);
  const [printReady, setPrintReady] = useState(false);
  const [showWhatsAppPreview, setShowWhatsAppPreview] = useState(false);
  const [showWhatsAppReviews, setShowWhatsAppReviews] = useState(false);
  const [whatsAppFormat, setWhatsAppFormat] = useState<
    "text" | "image" | "media"
  >("media");
  const [forceWeekly, setForceWeekly] = useState(false);
  const printFrame = useRef<HTMLIFrameElement>(null);
  const validTarget = !lockedDay || (
    !!onReturn && !!lockedDay.workerId && focusedWorkerId === lockedDay.workerId &&
    isCalendarDate(lockedDay.date) && sundayOf(lockedDay.date) === weekStart
  );
  const {
    data,
    isLoading,
    isFetching,
    isFetchedAfterMount,
    error: queryError,
    refetch: refreshBoard,
  } = trpc.schedules.getWeeklyBoardPage.useQuery({
    weekStart,
    displayLanguage: language,
    ...(supervisor && !focusedWorkerId && { sortLanguage }),
    center: center || undefined,
    search: querySearch || undefined,
    offset,
    limit: PAGE_SIZE,
    workerIds: focusedWorkerId ? [focusedWorkerId] : undefined,
  }, lockedDay ? { enabled: validTarget, refetchOnMount: "always" } : undefined);
  useEffect(() => {
    if (supervisor && data && offset > 0 && offset >= data.totalWorkers && !Object.keys(drafts).length) {
      setOffset(0);
      setSelectedWorkers([]);
    }
  }, [supervisor, data, offset, drafts]);
  const dayEdit = useMemo(() =>
    lockedDay && validTarget && data && user && data.weekStart === weekStart
      ? prepareDayEdit(lockedDay, user, data.assignments)
      : undefined,
    [lockedDay, validTarget, data, user, weekStart],
  );
  const ownerId = lockedDay ? dayEdit?.ownerId
    : user?.role === "supervisor" ? user.id : supervisorId;
  const canCreate = permits(user?.permissions ?? [], "schedule:create");
  const canEdit =
    permits(user?.permissions ?? [], "schedule:update") ||
    canCreate;
  const policyWeek =
    !!data?.policyControlsActive ||
    (data?.workers.some((worker) => worker.policyActiveDates?.length) ?? false);
  const canApprove = !lockedDay && (
    permits(user?.permissions ?? [], "schedule:approve") ||
    (user?.role === "supervisor" && canEdit && policyWeek));
  const canSendWholeWhatsAppTrial =
    canApprove &&
    user?.role !== "supervisor" &&
    user?.role !== "worker" &&
    (user?.role === "admin" || user?.accessScope == null);
  const whatsappTrial = trpc.schedules.getWhatsAppTrialStatus.useQuery(
    undefined,
    { enabled: canApprove },
  );
  const sendWhatsAppProbe = trpc.schedules.sendWhatsAppTrialProbe.useMutation({
    onSuccess: (result) => {
      setError("");
      setMessage(text(result.message, "Meta test message sent. Check delivery on the selected phone.", "Meta کا آزمائشی پیغام بھیج دیا گیا۔ منتخب فون پر وصولی چیک کریں۔"));
    },
    onError: (err) => setError(err.message),
  });
  const sendPublishedWhatsAppTrial =
    trpc.schedules.sendPublishedWhatsAppTrial.useMutation({
      onSuccess: (result) => {
        setError("");
        setForceWeekly(false);
        setMessage(
          result.mode === "test"
            ? `واتساب التجريبي: قبلت Meta ${result.sent} طلب إرسال، وفشل ${result.failed}. ${result.note}`
            : result.note,
        );
      },
      onError: (err) => {
        setForceWeekly(false);
        setError(err.message);
      },
    });
  const canExport = permits(user?.permissions ?? [], "schedule:export");
  const period = data?.periods.find(
    (p) => p.startDate && p.status !== "cancelled",
  );
  const whatsAppPreview =
    trpc.schedules.getPublishedWhatsAppTrialPreview.useQuery(
      { periodId: period?.id ?? 0, format: whatsAppFormat },
      {
        enabled:
          period?.status === "published" &&
          canSendWholeWhatsAppTrial &&
          !!whatsappTrial.data?.ready &&
          !whatsappTrial.data.connectionTest,
      },
    );
  const previewInvalid = invalidWhatsAppPreview(whatsAppPreview);
  const whatsAppReviews = trpc.schedules.getWhatsAppTrialReviews.useQuery(
    { periodId: period?.id ?? 0 },
    { enabled: showWhatsAppReviews && !!period?.id && user?.role === "admin" },
  );
  const resolveWhatsAppReview =
    trpc.schedules.resolveWhatsAppTrialReview.useMutation({
      onSuccess: () => {
        setMessage("تم تسجيل مراجعة إرسال واتساب.");
        setError("");
        whatsAppReviews.refetch();
      },
      onError: (err) => setError(err.message),
    });
  const approve = trpc.schedules.publishPeriod.useMutation({
    onSuccess: (result) => {
      const trial = result.whatsappTrial;
      setMessage(
        result.supervisorPublished
          ? text("تم اعتماد ونشر فتراتك. تبقى فترات المشرفين الآخرين ضمن صلاحياتهم.", "Your shifts were approved and published. Other supervisors manage their own shifts.", "آپ کی شفٹیں منظور ہو کر شائع ہو گئیں۔ باقی نگران اپنی شفٹوں کے ذمہ دار ہیں۔")
          : `تم اعتماد ونشر الجدول الأسبوعي. ${trial.mode === "test" ? `واتساب التجريبي: ${trial.eligible} رقم مطابق لقائمة التجربة، قبلت Meta ${trial.sent} طلب إرسال، وفشل ${trial.failed}. ${trial.note}` : trial.note}`,
      );
      utils.schedules.getWeeklyBoard.invalidate();
      utils.schedules.getWeeklyBoardPage.invalidate();
      void utils.policies.breakReport.invalidate();
      void utils.shifts.board.invalidate();
      utils.schedules.getWeeklyBoardExport.invalidate();
      utils.schedules.listPeriods.invalidate();
      utils.schedules.getPublishedWhatsAppTrialPreview.invalidate();
    },
    onError: (err) => setError(err.message),
  });
  const weekLocked =
    data?.periods.some((period) =>
      ["locked", "archived"].includes(period.status),
    ) ?? false;
  const dates = useMemo(
    () => Array.from({ length: 7 }, (_, i) => addCalendarDays(weekStart, i)),
    [weekStart],
  );
  const centers = data?.centers ?? [];
  const supervisors =
    data?.supervisors.filter((item) => item.isActive !== false) ?? [];
  const visibleWorkers = useMemo(() => data?.workers ?? [], [data?.workers]);
  const destinations = useMemo(() => {
    const catalog = data?.destinations ?? EMPTY_DESTINATIONS;
    const labels = data?.displayLabels;
    if (!labels) return catalog;
    // The editor reads these labels and submits only IDs.
    return {
      ...catalog,
      centers: catalog.centers.map(c => ({ ...c, nameAr: labels.centers[c.id] ?? c.nameAr })),
      locations: catalog.locations.map(c => ({ ...c, nameAr: labels.locations[c.id] ?? c.nameAr })),
      departments: catalog.departments.map(c => ({ ...c, nameAr: labels.departments[c.id] ?? c.nameAr })),
      jobTitles: catalog.jobTitles.map(c => ({ ...c, titleAr: labels.jobs[c.id] ?? c.titleAr })),
    };
  }, [data?.destinations, data?.displayLabels]);
  const centerName = (name: string) => {
    const item = data?.destinations.centers.find(c => c.nameAr === name);
    return item ? data?.displayLabels?.centers[item.id] ?? name
      : name === "مركز غير محدد" ? text(name, "Unspecified center", "مرکز متعین نہیں") : name;
  };
  const editingWorker = visibleWorkers.find(
    (worker) => worker.id === editor?.workerId,
  );
  const editorPolicyActive =
    !!editor && !!editingWorker?.policyActiveDates?.includes(editor.date);
  const editorControlsActive =
    editorPolicyActive || !!editingWorker?.policyControlsActive;
  const editorBreakMinutes =
    (editor && editingWorker?.policyBreakMinutesByDate?.[editor.date]) ?? 30;
  const slotsFor = (worker:BoardWorker, day:string) => worker.policyBreakSlotsByDate?.[day] ??
    [worker.policyBreakMinutesByDate?.[day] ?? 30].filter(Boolean);
  const editorSlots = editor && editingWorker ? slotsFor(editingWorker,editor.date) : [editorBreakMinutes];
  const otherPeriods = (workerId:number, date:string) => (data?.assignments??[]).filter(
    a=>a.workerId===workerId && a.workDate===date && a.supervisorId!==ownerId);
  const fits = (worker:BoardWorker, date:string, periods:DirectInterval[]) => {
    const slots=slotsFor(worker,date);
    const mine = editor?.locked ? dayEditChange(editor.locked, periods[0]).intervals : periods;
    const plans=[...otherPeriods(worker.id,date),...mine.map((p,i)=>({...p,id:-1-i}))];
    const required=worker.requiredMinutesByDate?.[date]??worker.requiredDailyMinutes;
    const backup=worker.policyActiveDates?.includes(date) && required && !workerRestLabel(worker,date)
      ? deriveMorningTakeover(plans,required,slots[0]??0)?.backupEveningPeriodIds : undefined;
    return !!remainingBreaks(slots,plans.filter(p=>!backup?.includes(p.id)));
  };
  const availableFor = (index:number) => [...new Set(editorSlots)].filter(minutes=>
    editor && editingWorker && fits(editingWorker,editor.date,editor.intervals.map(
      (p,i)=>i===index?{...p,breakMinutes:minutes}:p)));
  const today = riyadhToday();
  const model = useRosterModel(
    visibleWorkers,
    data?.assignments ?? EMPTY_ASSIGNMENTS,
    dates,
    drafts,
    ownerId,
  );
  const rowIds = useMemo(
    () => visibleWorkers.map((worker) => worker.id),
    [visibleWorkers],
  );
  const virtual = useVirtualRoster({
    rowIds,
    resetKey: `${weekStart}/${center}/${querySearch}/${offset}`,
  });
  const save = trpc.schedules.saveWeeklyCells.useMutation({
    onSuccess: async (report, input) => {
      setError("");
      setMessage(
        text(
          `حُفظ ${report.savedCells} يوم عمل. أُرسل إشعار إلى ${report.notifiedSupervisors} من المشرفين المرتبطين.`,
          `Workdays saved: ${report.savedCells}. Supervisors notified: ${report.notifiedSupervisors}.`,
          `محفوظ کام کے دن: ${report.savedCells}۔ اطلاع پانے والے نگران: ${report.notifiedSupervisors}۔`,
        ),
      );
      utils.schedules.getWeeklyBoard.invalidate();
      void utils.policies.breakReport.invalidate();
      void utils.shifts.board.invalidate({ weekStart: input.weekStart });
      utils.schedules.getWeeklyBoardPage.invalidate(undefined, {
        refetchType: "none",
      });
      utils.schedules.getWeeklyBoardExport.invalidate();
      utils.schedules.listPeriods.invalidate();
      utils.schedules.listAssignments.invalidate();
      utils.schedules.getWorkerTimeline.invalidate();
      utils.schedules.getPublishedWhatsAppTrialPreview.invalidate();
      if (lockedDay) {
        onReturn?.();
        return;
      }
      // A large copy can take several transactions. Keep the unsaved part
      // available if one of the later requests fails.
      setDrafts(current => {
        const remaining = { ...current };
        for (const change of input.changes) delete remaining[cellKey(change.workerId, change.workDate)];
        return remaining;
      });
      try {
        await refreshBoard({ throwOnError: true });
      } catch {
        setError(
          text("حُفظت التعديلات، وتعذر تحديث عرض الجدول. حدّث العرض عند عودة الاتصال.", "Changes saved. Refresh the schedule when you reconnect.", "تبدیلیاں محفوظ ہو گئیں۔ رابطہ بحال ہونے پر شیڈول تازہ کریں۔"),
        );
      }
    },
    onError: (err) => setError(err.message),
  });
  const saving = savingWeek || save.isPending;
  const changeWeek = (value: string) => {
    if (
      Object.keys(drafts).length &&
      !window.confirm(
        text("توجد تعديلات لم تحفظ. هل تريد تركها والانتقال إلى أسبوع آخر؟", "Discard unsaved changes and switch weeks?", "غیر محفوظ تبدیلیاں چھوڑ کر دوسرے ہفتے پر جائیں؟"),
      )
    )
      return;
    setWeekStart(sundayOf(value));
    setOffset(0);
    setDrafts({});
    setCopyReport(undefined);
    setCorrectionReason("");
    setSelectedWorkers([]);
    setSelectedDates([]);
    setMessage("");
    setError("");
    setShowWhatsAppPreview(false);
    setForceWeekly(false);
  };
  const changeOwner = (value: string) => {
    if (
      Object.keys(drafts).length &&
      !window.confirm(text("توجد تعديلات لم تحفظ. هل تريد تركها وتغيير المشرف؟", "Discard unsaved changes and switch supervisors?", "غیر محفوظ تبدیلیاں چھوڑ کر نگران تبدیل کریں؟"))
    )
      return;
    setSupervisorId(value ? Number(value) : undefined);
    setDrafts({});
    setCopyReport(undefined);
    setError("");
    setMessage("");
  };
  const initialWeek = supervisor && weekStart === sundayOf(today) &&
    (!period || period.status === "draft");
  const emptyWorkday = (id: number, date: string) => {
    const cell = model.get(id)?.cells.get(date);
    return !!cell && !cell.rest && !cell.hasSavedMine && !cell.others.length;
  };
  const isInitialDraft = (draft: Draft, temporaryPunchEdit = data?.temporaryPunchEdit) => {
    const periods = draft.expectedPeriods;
    return !!draft.intervals.length && !!periods &&
      (periods.length === 0 || (!!draft.copiedWeek &&
        (draft.workDate >= today || !!temporaryPunchEdit) &&
        periods.every(period => period.supervisorId !== ownerId && period.status === "planned")));
  };
  const initialOnly = initialWeek && Object.values(drafts).every(draft => isInitialDraft(draft));
  const canBrowseDrafts = Object.values(drafts).every(draft => draft.copiedWeek);
  const editable = (worker: BoardWorker, date: string) =>
    canEdit &&
    filtersSettled &&
    !copying &&
    !saving &&
    !!ownerId &&
    (!(
      worker.policyControlsActive || worker.policyActiveDates?.includes(date)
    ) ||
      !scheduleEditProblem({
        role: user?.role ?? "",
        workDate: date,
        today,
        existing: model.get(worker.id)?.cells.get(date)?.hasSavedMine ?? false,
        initialWeek: initialWeek && emptyWorkday(worker.id,date),
        temporaryPunchEdit: data?.temporaryPunchEdit,
        reason: "تصحيح إداري",
      })) &&
    worker.supervisors.some(
      (s) => s.id === ownerId && activeSupervisorLink(s, date),
    );
  const restLabel = workerRestLabel;
  const restBlocked = (worker: BoardWorker, date: string) =>
    !!restLabel(worker, date) &&
    !model.get(worker.id)?.cells.get(date)?.allowRestWork;
  const needsCorrectionReason = Object.values(drafts).some(draft =>
    (draft.workDate < today && !initialOnly) ||
    (draft.workDate === today && (user?.role === "admin" || user?.role === "hr_admin")) ||
    draft.expectedPeriods?.some(period => period.supervisorId === ownerId)
  );
  // Preparation may continue across pages and saves until approval.
  const initialFutureWeek = weekStart > sundayOf(today);
  const oneDaySupervisorEdit =
    user?.role === "supervisor" && policyWeek && !initialFutureWeek;
  const saveAllDrafts = async () => {
    const batches = groupWeekChanges(Object.values(drafts));
    let savedDays = 0;
    setSavingWeek(true);
    try {
      for (const batch of batches) {
        const report = await save.mutateAsync({
          weekStart,
          supervisorId: ownerId,
          initialWeek: initialWeek && batch.every(draft => isInitialDraft(draft)) || undefined,
          changes: batch,
          reason: correctionReason.trim() || undefined,
        });
        savedDays += report.savedCells;
      }
      setCorrectionReason("");
      if (batches.length > 1) setMessage(text(
        `حُفظت مسودة الأسبوع كاملة في ${savedDays} يوم عمل.`,
        `Saved the full weekly draft for ${savedDays} workdays.`,
        `${savedDays} کام کے دنوں کا ہفتہ وار مسودہ محفوظ ہوا۔`,
      ));
    } catch (err) {
      if (savedDays) setError(text(
        `حُفظ ${savedDays} يوم عمل. يمكنك إعادة محاولة حفظ الأيام المتبقية. `,
        `Saved ${savedDays} workdays. You can retry saving the remaining days. `,
        `${savedDays} کام کے دن محفوظ ہوئے۔ باقی دن دوبارہ محفوظ کریں۔ `,
      ) + supervisorMessage((err as Error).message, language));
    } finally {
      setSavingWeek(false);
    }
  };
  const selectWorker = useCallback((workerId: number, checked: boolean) => {
    setSelectedWorkers((current) =>
      checked
        ? [...current, workerId]
        : current.filter((id) => id !== workerId),
    );
  }, []);
  const editCell = useCallback(
    (workerId: number, date: string, intervals: readonly DirectInterval[], locked?: DayEdit) => {
      setError("");
      setEditor({
        workerId,
        date,
        intervals: intervals.map((interval) => ({ ...interval })),
        originalIntervals: intervals.map((interval) => ({ ...interval })),
        endEdited: intervals.map((interval) => !!interval.preserveEndTime),
        locked,
      });
    },
    [],
  );
  const targetWorker = visibleWorkers.find(worker => worker.id === lockedDay?.workerId);
  const waitingForDay = !!lockedDay && validTarget && !queryError &&
    (isFetching || !isFetchedAfterMount);
  const dayAllowed = !!dayEdit && !!targetWorker && !weekLocked && !queryError &&
    permits(user?.permissions ?? [], dayEdit.periodId == null ? "schedule:create" : "schedule:update") &&
    editable(targetWorker, dayEdit.date) && !restBlocked(targetWorker, dayEdit.date);
  const openedDay = useRef(false);
  useEffect(() => {
    if (openedDay.current || waitingForDay || !dayAllowed || !dayEdit) return;
    openedDay.current = true;
    editCell(dayEdit.workerId, dayEdit.date, [dayEdit.intervals[dayEdit.index]], dayEdit);
  }, [waitingForDay, dayAllowed, dayEdit, editCell]);
  const currentDay = !!editor?.locked && dayAllowed && stillSameDay(editor.locked, dayEdit);
  const dayChanged = !!editor?.locked &&
    JSON.stringify(directPeriod(editor.intervals[0])) !==
      JSON.stringify(directPeriod(editor.originalIntervals[0]));
  const needsDayReason = !!editor?.locked && editor.locked.periodId !== undefined;
  const dirtyDay = !!editor?.locked && (dayChanged || !!correctionReason.trim());
  useEffect(() => {
    if (!dirtyDay) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirtyDay]);
  const closeDay = () => {
    if (!save.isPending && (!dirtyDay || window.confirm(text(
      "لديك تعديلات لم تُحفظ. هل تريد تجاهلها والعودة إلى شفتات؟",
      "Discard your unsaved changes and return to Shifts?",
      "غیر محفوظ تبدیلیاں چھوڑ کر شفٹوں پر واپس جائیں؟",
    )))) onReturn?.();
  };
  const stageEditor = (bulk: boolean) => {
    if (!editor || !data) return;
    if (lockedDay && (bulk || !currentDay || !dayChanged || waitingForDay || save.isPending ||
      (needsDayReason && correctionReason.trim().length < 3))) return;
    try {
      editor.intervals.forEach((interval) =>
        editorPolicyActive
          ? assertPolicyOperationalInterval(interval, allowedIntervalBreak(editorSlots,interval.breakMinutes))
          : assertOperationalInterval(interval),
      );
    } catch (err) {
      setError((err as Error).message);
      return;
    }
    const workerIds = bulk ? selectedWorkers : [editor.workerId],
      targetDates = bulk ? selectedDates : [editor.date];
    if (!workerIds.length || !targetDates.length) {
      setError(text("اختر العمال والأيام في الجدول أولًا", "Select workers and days in the schedule first.", "پہلے شیڈول میں کارکن اور دن منتخب کریں۔"));
      return;
    }
    if (
      oneDaySupervisorEdit &&
      !(initialOnly && editor.intervals.length &&
        workerIds.every(id => targetDates.every(date => emptyWorkday(id,date)))) &&
      new Set([
        ...Object.values(drafts).map((draft) => draft.workDate),
        ...targetDates,
      ]).size > 1
    ) {
      setError(
        text("تعديل المشرف يخص يومًا واحدًا. احفظ تعديل اليوم المختار قبل الانتقال ليوم آخر.", "Supervisors can edit one day at a time. Save this day before editing another.", "نگران ایک وقت میں ایک دن میں تبدیلی کر سکتے ہیں۔ دوسرا دن منتخب کرنے سے پہلے اس دن کی تبدیلیاں محفوظ کریں۔"),
      );
      return;
    }
    const changes: Record<string, Draft> = {};
    let skipped = 0;
    for (const workerId of workerIds)
      for (const date of targetDates) {
        const worker = data.workers.find((w) => w.id === workerId);
        if (
          !worker ||
          !editable(worker, date) ||
          (editor.intervals.length && restBlocked(worker, date))
        ) {
          skipped++;
          continue;
        }
        if(!fits(worker,date,editor.intervals)){
          setError(text("تجاوزت الاستراحات الحد المسموح للعامل يوم ","Daily break limit exceeded on ","روزانہ وقفے کی حد سے تجاوز ") + date);
          return;
        }
        changes[cellKey(workerId, date)] = {
          workerId,
          workDate: date,
          expectedPeriods: drafts[cellKey(workerId, date)]?.expectedPeriods ??
            shiftDaySnapshot(data.assignments.filter(a => a.workerId === workerId && a.workDate === date)),
          intervals: editor.intervals.map((interval) => ({ ...interval })),
        };
      }
    if (lockedDay) {
      if (!editor.locked || skipped || editor.intervals.length !== 1) return;
      setError("");
      save.mutate({
        weekStart, supervisorId: editor.locked.ownerId,
        initialWeek: initialWeek && editor.locked.periodId == null &&
          emptyWorkday(editor.locked.workerId,editor.locked.date) || undefined,
        changes: [dayEditChange(editor.locked, editor.intervals[0])],
        reason: correctionReason.trim() || undefined,
      });
      return;
    }
    setDrafts((current) => ({ ...current, ...changes }));
    setEditor(null);
    setError("");
    setMessage(
      text(
        `أُضيفت التعديلات إلى ${Object.keys(changes).length} يوم عمل. ${skipped ? `تُرك ${skipped} يوم غير متاح للتعديل.` : ""} احفظ التعديلات ثم اعتمد وانشر فتراتك.`,
        `Workdays edited: ${Object.keys(changes).length}. ${skipped ? `Unavailable days skipped: ${skipped}. ` : ""}Save your changes, then approve and publish your shifts.`,
        `تبدیل شدہ دن: ${Object.keys(changes).length}۔ ${skipped ? `ناقابل ترمیم دن چھوڑے گئے: ${skipped}۔ ` : ""}تبدیلیاں محفوظ کریں، پھر شفٹیں منظور اور شائع کریں۔`,
      ),
    );
  };
  const sourceWeek = addCalendarDays(weekStart, -7);
  const copyLastWeek = async (mode: WeekCopyMode) => {
    setChoosingCopy(false);
    if (!ownerId || !canCreate || copying || saving || weekLocked || approve.isPending) return;
    setCopying(true);
    setError("");
    setMessage("");
    setCopyReport(undefined);
    try {
      const [current, previous] = await Promise.all([
        utils.schedules.getWeeklyBoard.fetch({ weekStart }, { staleTime: 0 }),
        utils.schedules.getWeeklyBoard.fetch({ weekStart: sourceWeek }, { staleTime: 0 }),
      ]);
      if (current.periods.some(period => period.status !== "draft")) {
        setError(text("اختر أسبوعًا غير معتمد للنسخ.", "Choose a draft week for copying.", "نقل کرنے کے لیے غیر منظور شدہ ہفتہ منتخب کریں۔"));
        return;
      }
      const scopedCenters = new Set(current.destinations.centers.map(item => item.id));
      const { changes, ...report } = prepareWeekCopy({
        mode,
        current,
        previous,
        dates,
        ownerId,
        drafts,
        canCopy: (worker, draft) => {
          const date = draft.workDate;
          if (oneDaySupervisorEdit && (!initialWeek || !isInitialDraft(draft, current.temporaryPunchEdit))) return "blocked";
          if (scheduleEditProblem({
            role: user?.role ?? "",
            workDate: date,
            today,
            existing: false,
            initialWeek: initialWeek && draft.expectedPeriods?.length === 0,
            temporaryPunchEdit: current.temporaryPunchEdit,
            reason: "تصحيح إداري",
          })) return "blocked";
          if (draft.intervals.some(interval =>
            !scopedCenters.has(interval.costCenterId ?? worker.costCenterId ?? 0))) return "destination";
          return undefined;
        },
      });
      setDrafts(current => ({ ...changes, ...current }));
      setCopyReport(report);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setCopying(false);
    }
  };
  const exportRoster = async (image: boolean) => {
    if (!canExport) {
      setError(text("ليس لديك صلاحية تصدير الجداول", "You do not have permission to export schedules.", "آپ کو شیڈول برآمد کرنے کی اجازت نہیں ہے۔"));
      return;
    }
    if (!center) {
      setError(text("اختر مركز تكلفة واحدًا لتصدير جدوله بصورة مستقلة", "Select one cost center to export its schedule.", "شیڈول برآمد کرنے کے لیے ایک لاگت مرکز منتخب کریں۔"));
      return;
    }
    if (center === "مركز غير محدد") {
      setError(text("حدد مركز التكلفة في بطاقات هؤلاء العمال قبل التصدير", "Set a cost center on these workers’ profiles before exporting.", "برآمد کرنے سے پہلے ان کارکنوں کے پروفائل میں لاگت مرکز درج کریں۔"));
      return;
    }
    if (Object.keys(drafts).length) {
      setError(text("احفظ التعديلات أو تراجع عنها قبل تصدير الجدول الرسمي", "Save or discard changes before exporting the official schedule.", "سرکاری شیڈول برآمد کرنے سے پہلے تبدیلیاں محفوظ یا منسوخ کریں۔"));
      return;
    }
    setExporting(true);
    setError("");
    try {
      const fullCenter = await utils.schedules.getWeeklyBoardExport.fetch({
        weekStart,
        center,
        displayLanguage: language,
      });
      const payload = {
        language,
        center: centerName(center),
        weekStart,
        dates,
        workers: fullCenter.workers,
        assignments: fullCenter.assignments,
      };
      if (image) {
        const parts = await exportWeeklyPng(payload);
        setMessage(
          parts > 1
            ? text(`تم تصدير جدول المركز على ${formatNumber(parts)} صور مرقمة.`, `Schedule exported as ${formatNumber(parts)} numbered images.`, `شیڈول ${formatNumber(parts)} نمبر وار تصاویر میں برآمد ہوا۔`)
            : text("تم تصدير صورة جدول المركز.", "Schedule image exported.", "مرکز کے شیڈول کی تصویر برآمد ہو گئی۔"),
        );
      } else {
        setPrintReady(false);
        setPrintPreview({ center: payload.center, html: buildWeeklyRosterHtml(payload) });
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setExporting(false);
    }
  };

  const copiedWorkers = copyReport?.workers.filter(item => item.copiedDays > 0).length ?? 0;
  const copiedDays = copyReport?.workers.reduce((total, item) => total + item.copiedDays, 0) ?? 0;
  const copyIssues = copyReport?.workers.filter(item => item.issues.size) ?? [];
  const copyReasons: Record<CopyIssue, string> = {
    card: text("ساعات البطاقة غير محددة", "Missing card hours", "کارڈ کے اوقات درج نہیں"),
    duration: text("الساعات المتبقية لا تكفي للفترة الأخيرة", "Insufficient hours for last shift", "آخری شفٹ کے لیے وقت ناکافی ہے"),
    boundary: text("النهاية تتجاوز 04:30", "End exceeds 04:30", "اختتام 04:30 سے آگے ہے"),
    overlap: text("تداخل الفترات", "Overlapping shifts", "شفٹوں میں ٹکراؤ"),
    break: text("راجع الاستراحة", "Review breaks", "وقفہ چیک کریں"),
    saved: text("الفترة الأخيرة محفوظة لدى مشرف آخر", "Another supervisor saved the last shift", "آخری شفٹ دوسرے سپروائزر نے محفوظ کی ہے"),
    blocked: text("اليوم غير متاح للتعديل", "Day unavailable for editing", "اس دن تبدیلی کی اجازت نہیں"),
    alreadyScheduled: text("أيام مجدولة بالفعل", "Already scheduled days", "پہلے سے طے شدہ دن"),
    noPreviousShift: text("لا توجد فترة متاحة من الأسبوع السابق", "No eligible shift from last week", "پچھلے ہفتے کی کوئی دستیاب شفٹ نہیں"),
    calendar: text("راحة أو إجازة", "Rest or approved leave", "آرام یا منظور شدہ چھٹی"),
    destination: text("جهة العمل خارج النطاق", "Work destination out of scope", "کام کی جگہ دائرہ اختیار سے باہر"),
    permission: text("تداخل مع استئذان معتمد", "Overlaps approved time off", "منظور شدہ چھٹی سے ٹکراؤ"),
    inactive: text("العامل غير متاح للجدولة", "Worker unavailable for scheduling", "کارکن شیڈول کے لیے دستیاب نہیں"),
  };

  return (
    <div className="space-y-5" dir={language === "en" ? "ltr" : "rtl"}>
      {lockedDay ? (
        !editor && (
          <Dialog open onOpenChange={open => { if (!open) closeDay(); }}>
            <DialogContent dir={language === "en" ? "ltr" : "rtl"} aria-describedby={undefined}>
              <DialogTitle>{text("دوام العامل", "Worker shift", "ملازم کی شفٹ")}</DialogTitle>
              {waitingForDay || dayAllowed ? (
                <p role="status" className="flex items-center gap-2">
                  <Loader2 className="size-4 animate-spin" />
                  {text("جارٍ تحميل الفترة…", "Loading shift…", "شفٹ لوڈ ہو رہی ہے…")}
                </p>
              ) : (
                <p role="alert">
                  {queryError ? normalizeDigits(supervisorMessage(queryError.message, language)) : text(
                    "هذه الفترة غير متاحة للتعديل. راجع تاريخها وحالة الجدول والمشرف المسؤول.",
                    "This shift cannot be edited. Check the date, schedule status and supervisor.",
                    "شفٹ میں ترمیم ممکن نہیں۔ تاریخ، شیڈول کی حالت اور سپروائزر دیکھیں۔",
                  )}
                </p>
              )}
              <div className="flex flex-wrap gap-2">
                <Button variant="outline" onClick={closeDay}>
                  {text("العودة إلى شفتات", "Back to shifts", "شفٹوں پر واپس")}
                </Button>
                {queryError && validTarget && (
                  <Button onClick={() => void refreshBoard()} disabled={isFetching}>
                    {text("إعادة المحاولة", "Retry", "دوبارہ کوشش کریں")}
                  </Button>
                )}
              </div>
            </DialogContent>
          </Dialog>
        )
      ) : (
      <>
      {onReturn && <Button variant="outline" disabled={saving || copying || approve.isPending}
        onClick={()=>{
          if (!Object.keys(drafts).length || window.confirm(text("لديك تعديلات لم تُحفظ. هل تريد مغادرة الجدول وفقدها؟","Discard unsaved schedule changes?","غیر محفوظ تبدیلیاں ضائع کریں؟"))) onReturn(weekStart, offset);
        }}>{text("العودة إلى شفتات","Back to shifts","شفٹوں پر واپس")}</Button>}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold">
            {text("الجدول الأسبوعي", "Weekly schedule", "ہفتہ وار شیڈول")}
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {text(
              "رتّب فترات العمل من الأحد إلى السبت، وراجع رصيد العامل بين جميع مشرفيه.",
              "Arrange shifts from Sunday to Saturday and review each worker’s hours across supervisors.",
              "اتوار سے ہفتہ تک شفٹیں ترتیب دیں اور تمام سپروائزرز میں کارکن کے اوقات دیکھیں۔",
            )}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            onClick={() => exportRoster(false)}
            disabled={!data || !canExport || exporting}
          >
            <Printer className="h-4 w-4" />{" "}
            {text("طباعة / PDF", "Print / PDF", "پرنٹ / PDF")}
          </Button>
          <Button
            variant="outline"
            onClick={() => exportRoster(true)}
            disabled={!data || !canExport || exporting}
          >
            <Download className="h-4 w-4" /> {text("صورة", "Image", "تصویر")}
          </Button>
          {exporting && (
            <span role="status" className="self-center text-sm">
              {text(
                "جارٍ تجهيز جدول المركز كاملًا…",
                "Preparing the full cost center schedule…",
                "مکمل لاگت مرکز کا شیڈول تیار کیا جا رہا ہے…",
              )}
            </span>
          )}
        </div>
      </div>
      <Card>
        <CardContent className="flex flex-wrap items-end gap-4 pt-5">
          <div className="space-y-2">
            <Label htmlFor="roster-week">
              {text(
                "أي يوم من الأسبوع المطلوب",
                "Any day in the required week",
                "مطلوبہ ہفتے کا کوئی بھی دن",
              )}
            </Label>
            <div className="flex gap-1">
              <Button
                size="icon"
                variant="outline"
                aria-label={text(
                  "الأسبوع السابق",
                  "Previous week",
                  "پچھلا ہفتہ",
                )}
                disabled={saving || copying}
                onClick={() => changeWeek(addCalendarDays(weekStart, -7))}
              >
                <ChevronRight className="h-4 w-4" />
              </Button>
              <Input
                id="roster-week"
                type="date"
                value={weekStart}
                disabled={saving || copying}
                onChange={(e) => e.target.value && changeWeek(e.target.value)}
              />
              <Button
                size="icon"
                variant="outline"
                aria-label={text("الأسبوع التالي", "Next week", "اگلا ہفتہ")}
                disabled={saving || copying}
                onClick={() => changeWeek(addCalendarDays(weekStart, 7))}
              >
                <ChevronLeft className="h-4 w-4" />
              </Button>
            </div>
          </div>
          <div className="space-y-2">
            <Label htmlFor="roster-center">
              {text("مركز التكلفة", "Cost center", "لاگت مرکز")}
            </Label>
            <select
              id="roster-center"
              className="h-9 rounded-md border bg-background px-3 text-sm"
              value={center}
              disabled={
                Object.keys(drafts).length > 0 || saving || copying
              }
              onChange={(e) => {
                setCenter(e.target.value);
                setOffset(0);
                setSelectedWorkers([]);
                setSelectedDates([]);
              }}
            >
              <option value="">
                {text("جميع المراكز", "All cost centers", "تمام لاگت مراکز")}
              </option>
              {centers.map((name) => (
                <option key={name} value={name}>
                  {normalizeDigits(centerName(name))}
                </option>
              ))}
            </select>
          </div>
          <div className="min-w-48 space-y-2">
            <Label htmlFor="roster-search">
              {text("البحث عن عامل", "Search for a worker", "کارکن تلاش کریں")}
            </Label>
            <Input
              id="roster-search"
              value={search}
              disabled={
                Object.keys(drafts).length > 0 || saving || copying
              }
              onChange={(e) => setSearch(e.target.value)}
              placeholder={text(
                "الاسم أو الرقم أو القسم",
                "Name, number or department",
                "نام، نمبر یا شعبہ",
              )}
            />
          </div>
          {canEdit && user?.role !== "supervisor" && (
            <div className="space-y-2">
              <Label htmlFor="roster-supervisor">
                {text(
                  "المشرف المسؤول عن الفترات",
                  "Supervisor responsible for shifts",
                  "شفٹوں کا ذمہ دار سپروائزر",
                )}
              </Label>
              <select
                id="roster-supervisor"
                className="h-9 rounded-md border bg-background px-3 text-sm"
                value={supervisorId ?? ""}
                onChange={(e) => changeOwner(e.target.value)}
                disabled={saving || copying}
              >
                <option value="">
                  {text(
                    "اختر المشرف للتعديل",
                    "Select a supervisor to edit",
                    "ترمیم کے لیے سپروائزر منتخب کریں",
                  )}
                </option>
                {supervisors.map((s) => (
                  <option key={s.id} value={s.id}>
                    {normalizeDigits(s.name ?? `مشرف ${s.id}`)}
                  </option>
                ))}
              </select>
            </div>
          )}
        </CardContent>
      </Card>
      {focusedWorkerId && (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-muted p-3 text-sm"
        >
          <span>
            {text(
              "عرض جدول العامل رقم",
              "Schedule focused on worker",
              "کارکن کا شیڈول دکھایا جا رہا ہے",
            )}{" "}
            {normalizeDigits(String(focusedWorkerId))}
          </span>
          <Button
            size="sm"
            variant="outline"
            disabled={
              Object.keys(drafts).length > 0 || saving || copying
            }
            onClick={() => {
              setFocusedWorkerId(undefined);
              setOffset(0);
              setSelectedWorkers([]);
              setSelectedDates([]);
            }}
          >
            {text("عرض جميع العمال", "Show all workers", "تمام کارکن دکھائیں")}
          </Button>
        </div>
      )}
      {error || queryError ? (
        <div
          role="alert"
          className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800"
        >
          {normalizeDigits(supervisorMessage(error || queryError?.message || "", language))}
        </div>
      ) : null}
      {permits(user?.permissions??[],"schedule:update") &&
        (user?.role==="supervisor" || ((user?.role==="admin"||user?.role==="hr_admin")&&canApprove)) &&
        <ShiftCorrections key={weekStart} supervisorId={user?.role==="supervisor"?user.id:undefined}
          assignments={data?.assignments??[]} workers={visibleWorkers} locked={!!weekLocked}
          drafts={Object.values(drafts)} initialReason={correctionReason}
          blocked={user?.role==="supervisor"&&error.includes("بصمة")}
          onSent={draft=>{
            setError("");setMessage("");
            if(draft) {
              const key=cellKey(draft.workerId,draft.workDate);
              setDrafts(current=>{
                if(current[key]!==draft)return current;
                const remaining={...current};
                delete remaining[key];
                return remaining;
              });
              if(Object.keys(drafts).length===1)setCorrectionReason("");
            }
          }}/>}
      {message && (
        <div
          role="status"
          className="rounded-lg border border-blue-200 bg-blue-50 p-3 text-sm text-blue-900"
        >
          {message}
        </div>
      )}
      {copyReport && (
        <div className="space-y-2 rounded-lg border bg-muted p-3 text-sm">
          <p role="status">{text(
            `جُهّز دوام ${copiedWorkers} عامل لعدد ${copiedDays} يوم عمل. عدد العمال دون فترات جديدة ${copyReport.workers.length - copiedWorkers}.`,
            `Prepared ${copiedDays} workdays for ${copiedWorkers} workers. ${copyReport.workers.length - copiedWorkers} workers have no new shifts.`,
            `${copiedWorkers} کارکنوں کی شفٹیں تیار ہوئیں۔ ${copyReport.workers.length - copiedWorkers} کارکنوں کے لیے نئی شفٹ نہیں۔`,
          )}</p>
          {copyReport.pendingSiblingDays > 0 && <p>{text(
            `في ${copyReport.pendingSiblingDays} يوم مشترك، استخدم الحساب مواعيد المشرف الآخر السابقة. يحفظ كل مشرف فتراته من حسابه.`,
            `Used the other supervisor's prior hours for ${copyReport.pendingSiblingDays} shared workdays. Each supervisor saves their own shifts.`,
            `${copyReport.pendingSiblingDays} مشترکہ دنوں میں دوسرے سپروائزر کے سابقہ اوقات استعمال ہوئے۔ ہر سپروائزر اپنی شفٹیں محفوظ کرے۔`,
          )}</p>}
          {copyIssues.length > 0 && <details>
            <summary className="cursor-pointer font-medium">
              {text("تفاصيل الأيام التي لم تُنسخ", "Days skipped and reasons", "نقل نہ ہونے والے دن اور وجوہات")}
            </summary>
            <ul className="mt-2 max-h-64 space-y-2 overflow-y-auto">
              {copyIssues.map(({ worker, issues }) => <li key={worker.id}>
                <span className="font-medium">{worker.name}</span>{" · "}
                {Array.from(issues, ([reason, days]) =>
                  days.length ? `${copyReasons[reason]} (${days.length})` : copyReasons[reason]
                ).join(" · ")}
              </li>)}
            </ul>
          </details>}
        </div>
      )}
      {weekLocked && (
        <div role="status" className="rounded-lg border bg-muted p-3 text-sm">
          {text(
            "هذا الأسبوع مقفل أو مؤرشف. يمكنك مراجعته وتصديره؛ إعادة فتحه من صلاحية الإدارة.",
            "This week is locked or archived. You can review and export it; only administration may reopen it.",
            "یہ ہفتہ مقفل یا محفوظ ہے۔ آپ اسے دیکھ اور برآمد کر سکتے ہیں؛ دوبارہ کھولنا انتظامیہ کا اختیار ہے۔",
          )}
        </div>
      )}
      {canApprove && whatsappTrial.data && (
        <div role="status" className="rounded-lg border bg-muted p-3 text-sm">
          {text("واتساب التجريبي", "WhatsApp trial", "آزمائشی واٹس ایپ")} ·{" "}
          {whatsappTrial.data.ready
            ? text(`الربط جاهز حتى ${whatsappTrial.data.recipients} مستلمين محددين`, `Ready for up to ${whatsappTrial.data.recipients} selected recipients`, `زیادہ سے زیادہ ${whatsappTrial.data.recipients} منتخب وصول کنندگان کے لیے تیار ہے`)
            : text("غير مفعّل على الخادم", "Disabled on the server", "سرور پر غیر فعال ہے")}
          .
          {whatsappTrial.data.ready &&
            !whatsappTrial.data.autoSend &&
            text(" الإرسال عند اعتماد الأسبوع متوقف؛ يمكن الإرسال يدويًا بعد المراجعة.", " Automatic sending on approval is off. You can send manually after review.", " منظوری پر خودکار ارسال بند ہے۔ جائزے کے بعد دستی طور پر بھیج سکتے ہیں۔")}
          {whatsappTrial.data.ready &&
            !whatsappTrial.data.connectionTest &&
            !whatsappTrial.data.updateTemplateApproved &&
            !whatsappTrial.data.enTemplatesApproved &&
            text(" إرسال التعديلات ينتظر اعتماد قالب التعديل وضبطه.", " Sending changes requires an approved and configured update template.", " تبدیلیاں بھیجنے کے لیے منظور شدہ اور تیار شدہ تبدیلی کا سانچہ درکار ہے۔")}
          {whatsappTrial.data.ready &&
            (whatsappTrial.data.connectionTest
              ? text(" وضع اختبار الاتصال مفعّل، وتحتوي رسالة الاختبار على نص Meta التجريبي دون تفاصيل الجداول.", " Connection test mode is on. The test message contains only Meta’s sample text.", " کنکشن ٹیسٹ فعال ہے۔ پیغام میں صرف Meta کا آزمائشی متن ہوگا۔")
              : !whatsappTrial.data.scheduleTemplateApproved &&
                !whatsappTrial.data.enTemplatesApproved &&
                text(" إرسال الجدول ينتظر اعتماد قالب Meta. يمكنك إعداد الأسبوع واعتماده الآن.", " Schedule delivery awaits Meta template approval. You can still prepare and approve the week.", " شیڈول بھیجنے کے لیے Meta کی منظوری درکار ہے۔ آپ ہفتہ ابھی تیار اور منظور کر سکتے ہیں۔"))}
          {!whatsappTrial.data.connectionTest && canSendWholeWhatsAppTrial && (
            <div className="mt-3 max-w-sm space-y-1">
              <Label htmlFor="whatsapp-pilot-format">
                شكل رسالة التجربة اليدوية بالإنجليزية
              </Label>
              <select
                id="whatsapp-pilot-format"
                className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
                value={whatsAppFormat}
                onChange={(event) =>
                  setWhatsAppFormat(event.target.value as typeof whatsAppFormat)
                }
              >
                <option value="media">صورة مع تفاصيل الجدول نصيًا</option>
                <option value="image">صورة مع رسالة قصيرة</option>
                <option value="text">تفاصيل الجدول نصيًا</option>
              </select>
              <p className="text-xs text-muted-foreground">
                يُطبق الاختيار على المعاينة والإرسال اليدوي للعمال ذوي لغة
                التواصل الإنجليزية؛ العربية تُرسل نصيًا. الإرسال التلقائي عند
                الاعتماد يستخدم التنسيق الافتراضي للخادم.
              </p>
              {period?.status === "published" && (
                <label className="flex items-start gap-2 pt-2 text-sm">
                  <input
                    type="checkbox"
                    checked={forceWeekly}
                    onChange={(event) => setForceWeekly(event.target.checked)}
                    className="mt-1"
                  />
                  <span>
                    إعادة إرسال الجدول الأسبوعي للعمال المحددين حتى لو أُرسل
                    سابقًا{" "}
                    <span className="text-muted-foreground">
                      (قد تصلهم نسخة مكررة)
                    </span>
                  </span>
                </label>
              )}
            </div>
          )}
          {period?.status === "published" &&
            canSendWholeWhatsAppTrial &&
            whatsappTrial.data.ready &&
            !whatsappTrial.data.connectionTest &&
            previewInvalid && (
              <p className="mt-2 text-xs text-muted-foreground" role="status">
                {whatsAppPreview.isLoading || whatsAppPreview.isFetching
                  ? "جارٍ التحقق من رسائل التجربة…"
                  : "لا يمكن الإرسال حتى تكون معاينة جميع رسائل التجربة جاهزة وخالية من الأخطاء."}
              </p>
            )}
          <div className="mt-2 flex flex-wrap gap-2">
            {whatsappTrial.data.ready &&
              whatsappTrial.data.targets.map((target) => (
                <Button
                  key={target.index}
                  size="sm"
                  variant="outline"
                  disabled={sendWhatsAppProbe.isPending}
                  onClick={() =>
                    sendWhatsAppProbe.mutate({ recipientIndex: target.index })
                  }
                >
                  {text("إرسال تجربة إلى الرقم المنتهي بـ", "Send test to number ending in ", "آزمائشی پیغام بھیجیں، آخری ہندسے ")}<bdi>{target.ending}</bdi>
                </Button>
              ))}
            {period?.status === "published" && canSendWholeWhatsAppTrial && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => setShowWhatsAppPreview(true)}
              >
                معاينة رسائل عمال التجربة
              </Button>
            )}
            {period && user?.role === "admin" && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => setShowWhatsAppReviews(true)}
              >
                مراجعة إرسال واتساب
              </Button>
            )}
            {period?.status === "published" && canSendWholeWhatsAppTrial && (
              <Button
                size="sm"
                disabled={
                  !whatsappTrial.data.ready ||
                  (!whatsappTrial.data.connectionTest && previewInvalid) ||
                  sendPublishedWhatsAppTrial.isPending
                }
                onClick={() => {
                  if (
                    window.confirm(
                      whatsappTrial.data.connectionTest
                        ? "إرسال رسالة Meta التجريبية لاختبار الاتصال إلى عمال التجربة المسموح بهم؟ الرسالة لا تحتوي على تفاصيل جدولهم. إذا أرسلتها سابقًا فقد تصلهم نسخة أخرى."
                        : forceWeekly
                          ? "ستُرسل نسخة كاملة من الجدول المعتمد إلى عمال التجربة المحددين حتى لو وصلتهم سابقًا. هل تريد المتابعة؟"
                          : "إرسال الجدول أو التغييرات المعتمدة إلى عمال التجربة؟ لن تُعاد الرسائل المسجلة سابقًا دون تغيير.",
                    )
                  )
                    sendPublishedWhatsAppTrial.mutate({
                      periodId: period.id,
                      format: whatsAppFormat,
                      forceWeekly,
                    });
                }}
              >
                {whatsappTrial.data.connectionTest
                  ? sendPublishedWhatsAppTrial.isPending
                    ? "جارٍ إرسال اختبار الاتصال…"
                    : "إرسال اختبار الاتصال لعمال التجربة"
                  : sendPublishedWhatsAppTrial.isPending
                    ? "جارٍ إرسال جدول التجربة…"
                    : "إرسال جدول التجربة المعتمد"}
              </Button>
            )}
          </div>
        </div>
      )}
      {choosingCopy && (
        <WeekCopyDialog
          language={language}
          sourceWeek={sourceWeek}
          targetWeek={weekStart}
          onCancel={() => setChoosingCopy(false)}
          onCopy={copyLastWeek}
        />
      )}
      <Dialog open={showWhatsAppPreview} onOpenChange={setShowWhatsAppPreview}>
        <DialogContent
          dir="rtl"
          className="max-h-[85vh] overflow-y-auto sm:max-w-3xl"
        >
          <DialogHeader>
            <DialogTitle>معاينة بيانات جدول التجربة</DialogTitle>
            <DialogDescription>
              هذه معاينة لبيانات الأسبوع المعتمد كاملًا، ولا ترسل رسائل. تظهر
              صورة الجدول عند توفرها. إذا أُرسل الجدول سابقًا، فالإرسال العادي
              يرسل الأيام التي تغيرت فقط. لإرسال الأسبوع كاملًا مرة أخرى اختر
              إعادة إرسال الجدول قبل الإرسال.
            </DialogDescription>
          </DialogHeader>
          {whatsAppPreview.isLoading ? (
            <p role="status">جارٍ تجهيز الرسائل…</p>
          ) : whatsAppPreview.error ? (
            <p role="alert">{whatsAppPreview.error.message}</p>
          ) : (
            <>
              {!whatsAppPreview.data?.messages.length && (
                <p>
                  لا يوجد عامل في الأسبوع المعتمد برقم مطابق لقائمة التجربة.
                  راجع أرقام العمال وإعدادات التجربة.
                </p>
              )}
              {whatsAppPreview.data?.messages.map((entry) => (
                <section
                  key={entry.workerId}
                  className="space-y-2 rounded-lg border p-3"
                >
                  <h3 className="font-semibold">
                    {entry.name} · الرقم المنتهي بـ{entry.phoneEnding}
                  </h3>
                  <p className="text-xs text-muted-foreground">
                    {entry.language
                      ? `لغة الرسالة: ${entry.language === "ar" ? "العربية" : "الإنجليزية"}`
                      : "لغة الرسالة غير مدعومة"}
                    {entry.deliveryFormat &&
                      ` · التنسيق: ${{ text: "نص", image: "صورة مع رسالة قصيرة", media: "صورة مع تفاصيل نصية" }[entry.deliveryFormat]}`}
                  </p>
                  {entry.configurationError && (
                    <p role="alert" className="text-destructive">
                      {entry.configurationError}
                    </p>
                  )}
                  {entry.imagePreview?.startsWith("data:image/png;base64,") && (
                    <img
                      src={entry.imagePreview}
                      alt={`معاينة صورة جدول ${entry.name}`}
                      className="mx-auto max-h-[32rem] max-w-full rounded border object-contain"
                      loading="lazy"
                    />
                  )}
                  {entry.error ? (
                    <p role="alert" className="text-destructive">
                      {entry.error}
                    </p>
                  ) : (
                    <table className="w-full text-sm">
                      <thead>
                        <tr className="border-b">
                          <th className="p-2 text-right">اليوم</th>
                          <th className="p-2 text-right">التاريخ</th>
                          <th className="p-2 text-right">الدوام أو الإجازة</th>
                        </tr>
                      </thead>
                      <tbody>
                        {WEEK_DAY_NAMES.map((name, index) => (
                          <tr key={name} className="border-b last:border-0">
                            <td className="p-2">{name}</td>
                            <td className="p-2">
                              <span dir="ltr">{entry.values?.[index * 3]}</span>
                            </td>
                            <td className="p-2">
                              <div>{entry.values?.[index * 3 + 1]}</div>
                              <div>{entry.values?.[index * 3 + 2]}</div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </section>
              ))}
            </>
          )}
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setShowWhatsAppPreview(false)}
            >
              إغلاق المعاينة
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog open={showWhatsAppReviews} onOpenChange={setShowWhatsAppReviews}>
        <DialogContent
          dir="rtl"
          className="max-h-[85vh] overflow-y-auto sm:max-w-3xl"
        >
          <DialogHeader>
            <DialogTitle>مراجعة إرسال واتساب</DialogTitle>
            <DialogDescription>
              تحقق من هاتف العامل أولًا. لا تعِد المحاولة إذا لم تتأكد من وصول
              الرسالة أو عدم وصولها.
            </DialogDescription>
          </DialogHeader>
          {whatsAppReviews.isLoading ? (
            <p>جارٍ تحميل الحالات…</p>
          ) : whatsAppReviews.error ? (
            <p role="alert">
              تعذرت قراءة الحالات. تحقق من تهيئة جدول واتساب في قاعدة البيانات.
            </p>
          ) : (
            <>
              {!whatsAppReviews.data?.length && (
                <p>لا توجد حالات تنتظر المراجعة لهذا الأسبوع.</p>
              )}
              {whatsAppReviews.data?.map((item) => (
                <section
                  key={item.workerId}
                  className="space-y-2 rounded-lg border p-3"
                >
                  <h3 className="font-semibold">
                    {item.name} ·{" "}
                    {item.state === "sending" ? "قيد المعالجة" : "تحتاج مراجعة"}
                  </h3>
                  <p className="text-sm">
                    الحالة المعلقة للجدول:{" "}
                    {item.pendingSnapshot
                      ? "تم تجهيز رسالة قبل انقطاع التأكيد"
                      : "لم تُجهّز بيانات رسالة"}
                    .
                  </p>
                  {item.pendingSnapshot && (
                    <div className="max-h-44 overflow-auto rounded border p-2 text-sm">
                      {item.pendingSnapshot.length === 5 ? (
                        <div>{item.pendingSnapshot.join(" · ")}</div>
                      ) : WEEK_DAY_NAMES.map((day, i) => {
                        const old = item.snapshot?.slice(i * 3, i * 3 + 3);
                        const next = item.pendingSnapshot?.slice(
                          i * 3,
                          i * 3 + 3,
                        );
                        return next &&
                          (!old ||
                            JSON.stringify(old) !== JSON.stringify(next)) ? (
                          <div key={day} className="border-b py-1">
                            {day} · <span dir="ltr">{next[0]}</span> · {next[1]}{" "}
                            · {next[2]}
                          </div>
                        ) : null;
                      })}
                    </div>
                  )}
                  <div className="flex flex-wrap gap-2">
                    {[true, false].map((delivered) => (
                      <Button
                        key={String(delivered)}
                        size="sm"
                        variant="outline"
                        disabled={
                          resolveWhatsAppReview.isPending ||
                          (delivered && !item.pendingSnapshot)
                        }
                        onClick={() => {
                          const reason = window.prompt(
                            delivered
                              ? "بعد التأكد من وصول الرسالة إلى العامل، اكتب سبب اعتماد المراجعة:"
                              : "بعد التأكد أن الرسالة لم تصل، اكتب سبب فتح إعادة المحاولة:",
                          );
                          if (!reason) return;
                          if (reason.trim().length < 8) {
                            setError("اكتب سببًا لا يقل عن 8 أحرف.");
                            return;
                          }
                          if (
                            period &&
                            window.confirm(
                              delivered
                                ? "تأكيد تسجيل الرسالة على أنها وصلت للعامل؟"
                                : "تأكيد عدم وصول الرسالة وفتح إمكانية إعادة إرسالها؟",
                            )
                          )
                            resolveWhatsAppReview.mutate({
                              periodId: period.id,
                              workerId: item.workerId,
                              delivered,
                              reason,
                            });
                        }}
                      >
                        {delivered ? "تأكدت من وصولها" : "تأكدت أنها لم تصل"}
                      </Button>
                    ))}
                  </div>
                </section>
              ))}
            </>
          )}
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setShowWhatsAppReviews(false)}
            >
              إغلاق
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {isLoading ? (
        <div className="flex justify-center gap-2 py-12">
          <Loader2 className="h-5 w-5 animate-spin" />
          {text(
            "جارٍ تحميل الأسبوع…",
            "Loading the week…",
            "ہفتہ لوڈ ہو رہا ہے…",
          )}
        </div>
      ) : !data ? null : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm">
              {text("من", "From", "از")} <b dir="ltr">{weekStart}</b>{" "}
              {text("إلى", "to", "تا")} <b dir="ltr">{data.weekEnd}</b> ·{" "}
              {formatNumber(data.totalWorkers)}{" "}
              {text("عامل", "workers", "کارکن")} ·{" "}
              <span className="text-blue-700">
                {text(
                  "الأزرق: فترات المشرف المختار",
                  "Blue: selected supervisor’s shifts",
                  "نیلا: منتخب سپروائزر کی شفٹیں",
                )}
              </span>{" "}
              ·{" "}
              <span className="text-violet-700">
                {text(
                  "البنفسجي: فترات المشرفين الآخرين",
                  "Purple: other supervisors’ shifts",
                  "جامنی: دوسرے سپروائزرز کی شفٹیں",
                )}
              </span>
            </p>
            {canApprove && period?.status === "draft" && (
              <Button
                disabled={approve.isPending || saving || copying || Object.keys(drafts).length > 0}
                onClick={() => approve.mutate({ periodId: period.id })}
              >
                {text(
                  "اعتماد ونشر الأسبوع",
                  "Approve and publish week",
                  "ہفتہ منظور اور شائع کریں",
                )}
              </Button>
            )}
            <span className="text-sm">
              {period?.status === "published"
                ? text(
                    "معتمد ومنشور",
                    "Approved and published",
                    "منظور اور شائع",
                  )
                : text(
                    "مسودة — يحتاج اعتمادًا",
                    "Draft — approval needed",
                    "مسودہ — منظوری درکار",
                  )}
            </span>
            {canEdit && (
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="outline"
                  onClick={() => setChoosingCopy(true)}
                  disabled={
                    !ownerId ||
                    !canCreate ||
                    copying ||
                    saving ||
                    approve.isPending ||
                    weekLocked ||
                    !!(period && period.status !== "draft") ||
                    !filtersSettled ||
                    (oneDaySupervisorEdit && !initialOnly)
                  }
                >
                  <Copy className="h-4 w-4" />
                  {copying
                    ? text("جارٍ النسخ…", "Copying…", "نقل ہو رہا ہے…")
                    : text(
                        "نسخ الأسبوع السابق لجميع عمال المشرف",
                        "Copy last week for all the supervisor's workers",
                        "سپروائزر کے تمام کارکنوں کے لیے پچھلا ہفتہ نقل کریں",
                      )}
                </Button>
                <Button
                  variant="outline"
                  disabled={!Object.keys(drafts).length || saving || copying}
                  onClick={() => {
                    setDrafts({});
                    setCopyReport(undefined);
                    setCorrectionReason("");
                    setMessage("");
                    setError("");
                  }}
                >
                  {text(
                    "تراجع عن التعديلات",
                    "Discard changes",
                    "تبدیلیاں واپس لیں",
                  )}
                </Button>
                <Button
                  disabled={
                    !Object.keys(drafts).length ||
                    saving ||
                    copying ||
                    !ownerId ||
                    weekLocked ||
                    (needsCorrectionReason &&
                      correctionReason.trim().length < 3)
                  }
                  onClick={() => void saveAllDrafts()}
                >
                  {saving ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Save className="h-4 w-4" />
                  )}
                  {text("حفظ الأسبوع", "Save week", "ہفتہ محفوظ کریں")}{" "}
                  {Object.keys(drafts).length
                    ? `(${Object.keys(drafts).length})`
                    : ""}
                </Button>
              </div>
            )}
            {needsCorrectionReason && (
              <div className="w-full space-y-1">
                <Label htmlFor="past-schedule-reason">
                  {text(
                    "سبب تعديل الدوام",
                    "Reason for schedule change",
                    "شیڈول میں تبدیلی کی وجہ",
                  )}
                </Label>
                <p className="text-xs text-muted-foreground">
                  {user?.role === "admin" || user?.role === "hr_admin"
                    ? text("حفظ تغيير البداية بعد بصمة الحضور يسجّل اعتمادك الإداري وسبب التصحيح.",
                        "Saving a start change after check-in records your administrative approval and reason.",
                        "حاضری کے بعد آغاز کی تبدیلی محفوظ کرنے سے آپ کی انتظامی منظوری اور وجہ درج ہو گی۔")
                    : data?.temporaryPunchEdit
                    ? text("يمكنك مؤقتًا تصحيح فتراتك السابقة بعد البصمة. اكتب السبب واحفظ. يبقى الجدول المنشور معتمدًا عند تصحيح يوم سابق.",
                        "You can temporarily correct past shifts after check-in. Enter a reason and save. Past corrections keep published schedules approved.",
                        "پچھلی شفٹ میں حاضری کے بعد تبدیلی کے لیے وجہ لکھ کر محفوظ کریں۔ شائع شدہ شیڈول منظور رہے گا۔")
                    : text("عدّل الجدول واعتمده قبل إبلاغ العامل. بعد بصمة الدخول تصحح الشؤون الإدارية وقت البداية.",
                        "Approve the schedule before notifying the worker. After check-in, HR must correct the start.",
                        "کارکن کو اطلاع دینے سے پہلے شیڈول منظور کریں۔ حاضری کے بعد آغاز کی تبدیلی انتظامیہ کرے گی۔")}
                </p>
                <Input
                  id="past-schedule-reason"
                  value={correctionReason}
                  minLength={3}
                  maxLength={2000}
                  onChange={(event) => setCorrectionReason(event.target.value)}
                  placeholder={text(
                    "سبب إلزامي يحفظ مع القيم السابقة والجديدة",
                    "Required reason retained with before and after values",
                    "پرانے اور نئے اوقات کے ساتھ محفوظ ہونے والی لازمی وجہ",
                  )}
                />
              </div>
            )}
          </div>
          <div
            className="flex flex-wrap items-center justify-between gap-3 text-sm"
            aria-label={text(
              "صفحات العمال",
              "Worker pages",
              "کارکنوں کے صفحات",
            )}
          >
            <span role="status">
              {text(
                `عرض ${formatNumber(data.totalWorkers ? offset + 1 : 0)}–${formatNumber(offset + visibleWorkers.length)} من ${formatNumber(data.totalWorkers)} عامل · الصفحة ${formatNumber(Math.floor(offset / PAGE_SIZE) + 1)} من ${formatNumber(Math.max(1, Math.ceil(data.totalWorkers / PAGE_SIZE)))}`,
                `Showing ${formatNumber(data.totalWorkers ? offset + 1 : 0)}–${formatNumber(offset + visibleWorkers.length)} of ${formatNumber(data.totalWorkers)} workers · Page ${formatNumber(Math.floor(offset / PAGE_SIZE) + 1)} of ${formatNumber(Math.max(1, Math.ceil(data.totalWorkers / PAGE_SIZE)))}`,
                `${formatNumber(data.totalWorkers)} میں سے ${formatNumber(data.totalWorkers ? offset + 1 : 0)}–${formatNumber(offset + visibleWorkers.length)} کارکن · صفحہ ${formatNumber(Math.floor(offset / PAGE_SIZE) + 1)} از ${formatNumber(Math.max(1, Math.ceil(data.totalWorkers / PAGE_SIZE)))}`,
              )}
            </span>
            <div className="flex gap-2">
              <Button
                variant="outline"
                disabled={
                  !offset ||
                  !canBrowseDrafts ||
                  saving ||
                  copying
                }
                onClick={() => {
                  setOffset(Math.max(0, offset - PAGE_SIZE));
                  setSelectedWorkers([]);
                  setSelectedDates([]);
                }}
              >
                {text("الصفحة السابقة", "Previous page", "پچھلا صفحہ")}
              </Button>
              <Button
                variant="outline"
                disabled={
                  offset + PAGE_SIZE >= data.totalWorkers ||
                  !canBrowseDrafts ||
                  saving ||
                  copying
                }
                onClick={() => {
                  setOffset(offset + PAGE_SIZE);
                  setSelectedWorkers([]);
                  setSelectedDates([]);
                }}
              >
                {text("الصفحة التالية", "Next page", "اگلا صفحہ")}
              </Button>
            </div>
          </div>
          {!!Object.keys(drafts).length && !canBrowseDrafts && (
            <p className="text-xs text-amber-800">
              {text(
                "احفظ تعديلات الصفحة أو تراجع عنها قبل البحث أو تغيير المركز أو الصفحة.",
                "Save or discard this page’s changes before searching or changing cost center or page.",
                "تلاش یا لاگت مرکز یا صفحہ تبدیل کرنے سے پہلے تبدیلیاں محفوظ کریں یا واپس لیں۔",
              )}
            </p>
          )}
          <p className="text-xs text-muted-foreground lg:hidden">
            {text(
              "اسحب الجدول أفقيًا لمشاهدة بقية الأيام ورصيد الأسبوع.",
              "Scroll horizontally to view the remaining days and weekly balance.",
              "باقی دن اور ہفتہ وار اوقات دیکھنے کے لیے جدول کو افقی اسکرول کریں۔",
            )}
          </p>
          <div
            ref={virtual.scrollRef}
            style={virtual.viewportStyle}
            className="overflow-x-auto rounded-xl border bg-background"
            tabIndex={0}
            aria-label={text(
              "جدول عمال الصفحة، مرر لعرض بقية العمال",
              "Worker schedule, scroll to view more workers",
              "کارکنوں کا شیڈول، مزید کارکنوں کو دیکھنے کے لیے اسکرول کریں",
            )}
          >
            <table
              className="w-full min-w-[1120px] table-fixed border-collapse text-sm"
              aria-rowcount={visibleWorkers.length + 1}
            >
              <colgroup>
                <col style={{ width: 224 }} />
                {dates.map((date) => (
                  <col key={date} style={{ width: 112 }} />
                ))}
                <col style={{ width: 112 }} />
              </colgroup>
              <thead
                ref={virtual.headerRef}
                className="sticky top-0 z-20 bg-muted"
              >
                <tr>
                  <th
                    className={`sticky ${language === "en" ? "left-0" : "right-0"} z-20 min-w-48 bg-muted p-3 text-start`}
                  >
                    {text("العامل", "Worker", "کارکن")}{" "}
                    {canEdit && (
                      <label className="mt-2 flex items-center gap-2 font-normal">
                        <input
                          type="checkbox"
                          aria-label={text(
                            "تحديد جميع عمال الصفحة",
                            "Select all workers on this page",
                            "اس صفحے کے تمام کارکن منتخب کریں",
                          )}
                          checked={
                            !!visibleWorkers.length &&
                            visibleWorkers.every((w) =>
                              selectedWorkers.includes(w.id),
                            )
                          }
                          onChange={(e) =>
                            setSelectedWorkers(
                              e.target.checked
                                ? visibleWorkers.map((w) => w.id)
                                : [],
                            )
                          }
                        />
                        {text(
                          "تحديد عمال الصفحة",
                          "Select page workers",
                          "صفحے کے کارکن منتخب کریں",
                        )}
                      </label>
                    )}
                  </th>
                  {dates.map((date, i) => (
                    <th key={date} className="min-w-28 border-r p-3">
                      <div>{weekday(i)}</div>
                      <div className="mt-1 text-xs font-normal" dir="ltr">
                        {date.slice(5)}
                      </div>
                      {canEdit && (
                        <input
                          className="mt-2"
                          type="checkbox"
                          aria-label={text(
                            `تحديد ${weekday(i)}`,
                            `Select ${weekday(i)}`,
                            `${weekday(i)} منتخب کریں`,
                          )}
                          checked={selectedDates.includes(date)}
                          onChange={(e) =>
                            setSelectedDates((current) =>
                              e.target.checked
                                ? oneDaySupervisorEdit
                                  ? [date]
                                  : [...current, date]
                                : current.filter((d) => d !== date),
                            )
                          }
                        />
                      )}
                    </th>
                  ))}
                  <th className="min-w-28 border-r p-3">
                    {text("رصيد الأسبوع", "Weekly balance", "ہفتہ وار اوقات")}
                  </th>
                </tr>
              </thead>
              <tbody>
                {virtual.paddingTop > 0 && (
                  <tr aria-hidden="true">
                    <td
                      colSpan={9}
                      style={{
                        height: virtual.paddingTop,
                        padding: 0,
                        border: 0,
                      }}
                    />
                  </tr>
                )}
                {visibleWorkers
                  .slice(virtual.startIndex, virtual.endIndex)
                  .map((worker, rowIndex) => (
                    <WeeklyRosterRow
                      key={worker.id}
                      worker={worker}
                      destinations={destinations}
                      model={model.get(worker.id)!}
                      dates={dates}
                      selected={selectedWorkers.includes(worker.id)}
                      canSelect={canEdit}
                      editingEnabled={
                        canEdit && filtersSettled && !copying && !!ownerId
                      }
                      ownerId={ownerId}
                      actorRole={user?.role}
                      initialWeek={initialWeek}
                      temporaryPunchEdit={data?.temporaryPunchEdit}
                      today={today}
                      weekLocked={weekLocked}
                      savePending={saving}
                      rowIndex={virtual.startIndex + rowIndex + 2}
                      onSelect={selectWorker}
                      onEdit={editCell}
                      measureRow={virtual.measureRow}
                    />
                  ))}
                {virtual.paddingBottom > 0 && (
                  <tr aria-hidden="true">
                    <td
                      colSpan={9}
                      style={{
                        height: virtual.paddingBottom,
                        padding: 0,
                        border: 0,
                      }}
                    />
                  </tr>
                )}
              </tbody>
            </table>
            {!visibleWorkers.length && (
              <div className="p-10 text-center text-muted-foreground">
                {text(
                  "لا يوجد عمال ضمن هذا الاختيار. راجع ربط العمال بالمشرف وإعدادات مركز التكلفة.",
                  "No workers match this selection. Check supervisor assignments and cost center setup.",
                  "اس انتخاب میں کوئی کارکن نہیں۔ سپروائزر کی ذمہ داریوں اور لاگت مرکز کی ترتیب چیک کریں۔",
                )}
              </div>
            )}
          </div>
          <p className="text-xs leading-6 text-muted-foreground">
            {text(
              "الأوقات المعروضة حضور مخطط، ويشمل الرصيد الأسبوعي الاستراحات المدفوعة لمن تعتمد بطاقته الاحتساب الأسبوعي. تتبع الاستراحة المدفوعة الفترة المحددة وتطبق حدود العامل عبر جميع المشرفين. تعديل أسبوع معتمد يعيده مسودة إلى حين إعادة اعتماده. الزيادة المخططة والفعلية تحتاجان مراجعة المشرف واعتماد الشؤون الإدارية، وتبقى البصمة الفعلية محفوظة. تُستخدم جهة العامل المعتادة تلقائيًا، ويمكن تحديد موقع ومهمة مختلفين لكل فترة من إعداد مكان العمل والمهمة.",
              "The displayed times are planned attendance. Weekly-mode balances include paid breaks. Paid breaks follow the assigned period and share a daily limit across supervisors. Editing an approved week returns it to draft until reapproved. Planned and actual overtime require supervisor review and administration approval; actual clock records remain saved. The worker's usual workplace is used unless a different location or task is selected.",
              "دکھائے گئے اوقات منصوبہ بند حاضری ہیں۔ ہفتہ وار حساب میں ادا شدہ وقفے شامل ہیں۔ تمام نگرانوں پر ایک ہی یومیہ حد لاگو ہوتی ہے۔ منظور شدہ ہفتے میں ترمیم سے وہ دوبارہ منظوری تک مسودہ بن جاتا ہے۔ منصوبہ بند اور حقیقی اضافی وقت کے لیے سپروائزر کا جائزہ اور انتظامیہ کی منظوری ضروری ہے؛ اصل حاضری محفوظ رہتی ہے۔ مختلف مقام یا کام منتخب نہ ہو تو کارکن کی معمول کی جگہ استعمال ہوتی ہے۔",
            )}
          </p>
        </>
      )}
      <Dialog
        open={!!printPreview}
        onOpenChange={(open) => {
          if (!open) setPrintPreview(null);
        }}
      >
        <DialogContent
          dir={language === "en" ? "ltr" : "rtl"}
          className="flex h-[90vh] max-w-[96vw] flex-col sm:max-w-[96vw]"
        >
          <DialogHeader>
            <DialogTitle>
              {text("معاينة الجدول", "Schedule preview", "شیڈول پیش نظارہ")} —{" "}
              {normalizeDigits(printPreview?.center ?? "")}
            </DialogTitle>
            <DialogDescription>
              {text(
                "راجع جدول المركز ثم اختر الطباعة أو الحفظ بصيغة PDF من نافذة الطباعة. مقاس الورق A4 بالاتجاه الأفقي.",
                "Review the cost center schedule, then print or save as PDF. Use A4 landscape.",
                "لاگت مرکز کا شیڈول دیکھیں، پھر پرنٹ کریں یا PDF محفوظ کریں۔ A4 افقی استعمال کریں۔",
              )}
            </DialogDescription>
          </DialogHeader>
          <iframe
            ref={printFrame}
            title={text("معاينة طباعة الجدول الأسبوعي", "Weekly schedule print preview", "ہفتہ وار شیڈول پرنٹ کرنے سے پہلے دیکھیں")}
            srcDoc={printPreview?.html ?? ""}
            onLoad={async () => {
              await printFrame.current?.contentDocument?.fonts.ready;
              setPrintReady(true);
            }}
            className="min-h-0 w-full flex-1 rounded-md border bg-white"
          />
          <DialogFooter>
            <Button variant="outline" onClick={() => setPrintPreview(null)}>
              {text("إغلاق المعاينة", "Close preview", "پیش نظارہ بند کریں")}
            </Button>
            <Button
              disabled={!printReady}
              onClick={() => {
                const previewWindow = printFrame.current?.contentWindow;
                if (!previewWindow) return;
                previewWindow.focus();
                previewWindow.print();
              }}
            >
              <Printer className="h-4 w-4" />{" "}
              {text(
                "طباعة / حفظ PDF",
                "Print / Save PDF",
                "پرنٹ / PDF محفوظ کریں",
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      </>
      )}
      <Dialog
        open={!!editor}
        onOpenChange={(open) => {
          if (open) return;
          if (lockedDay) closeDay();
          else setEditor(null);
        }}
      >
        <DialogContent
          dir={language === "en" ? "ltr" : "rtl"}
          className="max-h-[90vh] overflow-y-auto sm:max-w-2xl"
        >
          <DialogHeader className="sm:text-start">
            <DialogTitle>
              {lockedDay
                ? lockedDay.periodId == null
                  ? text("إضافة فترة", "Add shift", "شفٹ شامل کریں")
                  : text("تعديل الفترة", "Edit shift", "شفٹ تبدیل کریں")
                : text("فترات العمل", "Work shifts", "کام کی شفٹیں")} ·{" "}
              {normalizeDigits(
                data?.workers.find((w) => w.id === editor?.workerId)?.name ??
                  "",
              )}
            </DialogTitle>
            <DialogDescription>
              {lockedDay && (
                <span className="flex flex-wrap items-center justify-center gap-x-2 font-medium text-foreground sm:justify-start">
                  <bdi>{editingWorker?.employeeId}</bdi>
                  {editingWorker?.supervisors.find(s => s.id === editor?.locked?.ownerId)?.name}
                  {editor?.locked?.periodId !== undefined && (
                    <bdi dir="ltr">
                      {editor.originalIntervals[0].startTime} – {editor.originalIntervals[0].endTime}
                    </bdi>
                  )}
                </span>
              )}
              {editor?.date} ·{" "}
              {text(
                "تعديل فترات المشرف المختار فقط. الأوقات قبل 04:30 تتبع اليوم التالي ضمن اليوم التشغيلي. (+1) تعني اليوم التالي.",
                "Edit only the selected supervisor’s shifts. Times before 04:30 are on the next calendar day within the operational day. (+1) means the next day.",
                "صرف منتخب سپروائزر کی شفٹوں میں ترمیم کریں۔ 04:30 سے پہلے کے اوقات عملی دن کے اگلے کیلنڈر دن میں آتے ہیں۔ (+1) کا مطلب اگلا دن ہے۔",
              )}
            </DialogDescription>
          </DialogHeader>
          <fieldset className="min-w-0 space-y-3" disabled={!!lockedDay && save.isPending}>
            {editor?.intervals.map((interval, i) => (
              <div key={i} className="rounded-lg border p-3">
                <div className={lockedDay ? "grid grid-cols-2 items-end gap-2 sm:grid-cols-3" : "flex items-end gap-2"}>
                  <div className="flex-1 space-y-1">
                    <Label htmlFor={`start-${i}`}>
                      {text("من", "From", "سے")}
                    </Label>
                    <Input
                      id={`start-${i}`}
                      type="time"
                      value={interval.startTime}
                      onChange={(e) =>
                        setEditor(
                          (current) =>
                            current && {
                              ...current,
                              intervals: current.intervals.map((v, j) =>
                                j === i
                                  ? editorControlsActive &&
                                    !current.endEdited[j] &&
                                    /^([01]\d|2[0-3]):[0-5]\d$/.test(
                                      current.originalIntervals[j]?.startTime ??
                                        "",
                                    ) &&
                                    /^([01]\d|2[0-3]):[0-5]\d$/.test(
                                      current.originalIntervals[j]?.endTime ??
                                        "",
                                    ) &&
                                    /^([01]\d|2[0-3]):[0-5]\d$/.test(
                                      e.target.value,
                                    )
                                    ? advanceScheduledStart(
                                        current.originalIntervals[j],
                                        {
                                          ...v,
                                          startTime: e.target.value,
                                          endTime:
                                            current.originalIntervals[j]
                                              .endTime,
                                        },
                                      )
                                    : { ...v, startTime: e.target.value }
                                  : v,
                              ),
                            },
                        )
                      }
                    />
                  </div>
                  <div className="flex-1 space-y-1">
                    <Label htmlFor={`end-${i}`}>
                      {text("إلى", "To", "تک")}
                    </Label>
                    <Input
                      id={`end-${i}`}
                      type="time"
                      value={interval.endTime}
                      onChange={(e) =>
                        setEditor(
                          (current) =>
                            current && {
                              ...current,
                              intervals: current.intervals.map((v, j) =>
                                j === i
                                  ? {
                                      ...v,
                                      endTime: e.target.value,
                                      preserveEndTime: true,
                                    }
                                  : v,
                              ),
                              endEdited: current.endEdited.map((value, j) =>
                                j === i ? true : value,
                              ),
                            },
                        )
                      }
                    />
                  </div>
                  <div className={lockedDay ? "col-span-2 space-y-1 sm:col-span-1" : "space-y-1"}>
                    <Label htmlFor={`break-${i}`}>
                      {text("استراحة مدفوعة", "Paid break", "بااجرت وقفہ")}
                    </Label>
                    <select
                      id={`break-${i}`}
                      className="h-9 rounded-md border bg-background px-2 text-sm"
                      value={interval.breakMinutes ?? 0}
                      onChange={(e) =>
                        setEditor(
                          (current) =>
                            current && {
                              ...current,
                              intervals: current.intervals.map((v, j) =>
                                j === i
                                  ? {
                                      ...v,
                                      breakMinutes: Number(e.target.value),
                                    }
                                  : v,
                              ),
                            },
                        )
                      }
                    >
                      <option value={0}>
                        {text("بدون", "None", "کوئی نہیں")}
                      </option>
                      {availableFor(i).map(minutes=><option key={minutes} value={minutes}>
                        {minutes} {text("دقيقة", "minutes","منٹ")}
                      </option>)}
                      {!!interval.breakMinutes &&
                        !availableFor(i).includes(interval.breakMinutes) && (
                          <option value={interval.breakMinutes}>
                            {text(
                              `${interval.breakMinutes} دقيقة — مسجل سابقًا`,
                              `${interval.breakMinutes} minutes — previously saved`,
                              `${interval.breakMinutes} منٹ — پہلے محفوظ`,
                            )}
                          </option>
                        )}
                    </select>
                    <p className="text-xs text-muted-foreground">
                      {text("حد اليوم لكل المشرفين","Daily allowance across supervisors","تمام نگرانوں کے لیے یومیہ وقفہ")} {editorSlots.join(" + ") || "0"} {text("دقيقة","min","منٹ")}
                      {editor && otherPeriods(editor.workerId,editor.date).filter(a=>a.breakMinutes && !a.takeoverBackup).map(a=>
                        <span className="block" key={a.id}>{a.supervisorName} · {a.startTime.slice(0,5)} · {a.breakMinutes} {text("دقيقة","min","منٹ")}</span>)}
                    </p>
                  </div>
                  {!lockedDay && <Button
                    size="icon"
                    variant="ghost"
                    aria-label={text(`حذف الفترة ${i + 1}`, `Remove shift ${i + 1}`, `شفٹ ${i + 1} ہٹائیں`)}
                    onClick={() =>
                      setEditor(
                        (current) =>
                          current && {
                            ...current,
                            intervals: current.intervals.filter(
                              (_, j) => j !== i,
                            ),
                            originalIntervals: current.originalIntervals.filter(
                              (_, j) => j !== i,
                            ),
                            endEdited: current.endEdited.filter(
                              (_, j) => j !== i,
                            ),
                          },
                      )
                    }
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>}
                </div>
                {editingWorker && (
                  <PeriodDestinationEditor
                    index={i}
                    worker={editingWorker}
                    interval={interval}
                    catalog={destinations}
                    onChange={(change) =>
                      setEditor(
                        (current) =>
                          current && {
                            ...current,
                            intervals: current.intervals.map((value, j) =>
                              j === i ? { ...value, ...change } : value,
                            ),
                          },
                      )
                    }
                  />
                )}
              </div>
            ))}
            {lockedDay ? (
              <>
                {needsDayReason && (
                  <div className="space-y-1">
                    {data?.temporaryPunchEdit && (
                      <p className="text-sm text-amber-900">
                        {text("التعديل بعد البصمة متاح مؤقتًا. سيُحفظ السبب وتبقى البصمات الأصلية.",
                          "Direct editing after a punch is temporarily enabled. The reason and original punches are kept.",
                          "حاضری کے بعد عارضی طور پر تبدیلی کی اجازت ہے۔ وجہ اور اصل حاضری محفوظ رہیں گی۔")}
                      </p>
                    )}
                    <Label htmlFor="shift-edit-reason">
                      {text("سبب التعديل", "Reason for the change", "تبدیلی کی وجہ")}
                    </Label>
                    <Input id="shift-edit-reason" required minLength={3} maxLength={2000}
                      placeholder={text("اكتب السبب في 3 أحرف على الأقل", "Enter at least 3 characters", "کم از کم 3 حروف لکھیں")}
                      value={correctionReason} onChange={(event) => setCorrectionReason(event.target.value)}
                    />
                  </div>
                )}
                {period?.status === "published" && !(data?.temporaryPunchEdit && lockedDay.date <= today) && (
                  <p className="text-sm text-amber-900">
                    {text("سيعود جدول الأسبوع إلى مسودة عند الحفظ ويحتاج إلى إعادة الاعتماد.",
                      "Saving returns the published week to draft for reapproval.",
                      "محفوظ کرنے پر شائع شدہ ہفتہ دوبارہ منظوری کے لیے مسودہ بن جائے گا۔")}
                  </p>
                )}
                {!currentDay && (
                  <p role="alert" className="text-sm text-red-700">
                    {text("تغيّر الجدول أو تعذّر التحقق منه. ارجع إلى شفتات وأعد فتح الفترة قبل الحفظ.",
                      "The schedule changed or could not be verified. Reopen the shift before saving.",
                      "شیڈول تبدیل ہو گیا یا اس کی تصدیق نہ ہو سکی۔ محفوظ کرنے سے پہلے شفٹ دوبارہ کھولیں۔")}
                  </p>
                )}
              </>
            ) : (
            <>
            <Button
              variant="outline"
              disabled={(editor?.intervals.length ?? 0) >= 6}
              onClick={() =>
                setEditor(
                  (current) =>
                    current && {
                      ...current,
                      intervals: [
                        ...current.intervals,
                        { startTime: "", endTime: "" },
                      ],
                      originalIntervals: [
                        ...current.originalIntervals,
                        { startTime: "", endTime: "" },
                      ],
                      endEdited: [...current.endEdited, false],
                    },
                )
              }
            >
              <Plus className="h-4 w-4" />
              {text("إضافة فترة", "Add shift", "شفٹ شامل کریں")}
            </Button>
            <p className="text-xs text-muted-foreground">
              {text(
                "حذف جميع الفترات يفرغ دوام هذا المشرف في اليوم. اختر عمالًا وأيامًا من الجدول إذا أردت تطبيق نفس الفترات على مجموعة.",
                "Removing all shifts clears this supervisor’s work for the day. Select workers and days in the schedule to apply the same shifts to a group.",
                "تمام شفٹیں حذف کرنے سے اس دن کے لیے اس سپروائزر کا کام خالی ہو جائے گا۔ ایک جیسی شفٹیں گروپ پر لاگو کرنے کے لیے کارکن اور دن منتخب کریں۔",
              )}
            </p>
            </>
            )}
            {error && (
              <p role="alert" className="text-sm text-red-700">
                {normalizeDigits(error)}
              </p>
            )}
          </fieldset>
          <DialogFooter className="flex-wrap gap-2">
            {lockedDay ? (
              <>
                <Button variant="outline" onClick={closeDay} disabled={save.isPending}>
                  {text("العودة إلى شفتات", "Back to shifts", "شفٹوں پر واپس")}
                </Button>
                {data?.temporaryPunchEdit && editor?.locked?.periodId != null && (
                  <Button variant="destructive"
                    disabled={!currentDay || waitingForDay || save.isPending || correctionReason.trim().length < 3}
                    onClick={() => {
                      const opened = editor.locked;
                      if (!opened?.periodId || !window.confirm(text(
                        "هل تريد إلغاء هذه الفترة فقط مع حفظ البصمات؟",
                        "Cancel only this shift and keep all punches?",
                        "صرف یہ شفٹ منسوخ کریں اور حاضری محفوظ رکھیں؟"))) return;
                      save.mutate({
                        weekStart, supervisorId: opened.ownerId, reason: correctionReason.trim(),
                        changes: [{workerId: opened.workerId, workDate: opened.date,
                          expectedPeriods: opened.expectedPeriods, targetPeriodId: opened.periodId, intervals: []}],
                      });
                    }}>
                    {text("إلغاء الفترة", "Cancel shift", "شفٹ منسوخ کریں")}
                  </Button>
                )}
                <Button onClick={() => stageEditor(false)}
                  disabled={!currentDay || waitingForDay || !dayChanged || save.isPending ||
                    (needsDayReason && correctionReason.trim().length < 3)}>
                  {save.isPending ? <Loader2 className="size-4 animate-spin" /> : <Save className="size-4" />}
                  {text("حفظ الفترة", "Save shift", "شفٹ محفوظ کریں")}
                </Button>
              </>
            ) : (
            <>
            <Button
              variant="outline"
              disabled={!selectedWorkers.length || !selectedDates.length}
              onClick={() => stageEditor(true)}
            >
              {text(
                `تطبيق على المحدد (${selectedWorkers.length} عامل × ${selectedDates.length} يوم)`,
                `Apply to selection (${selectedWorkers.length} workers × ${selectedDates.length} days)`,
                `منتخب پر لاگو کریں (${selectedWorkers.length} کارکن × ${selectedDates.length} دن)`,
              )}
            </Button>
            <Button onClick={() => stageEditor(false)}>
              <CalendarDays className="h-4 w-4" />
              {text(
                "تطبيق على هذا اليوم",
                "Apply to this day",
                "اس دن پر لاگو کریں",
              )}
            </Button>
            </>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
