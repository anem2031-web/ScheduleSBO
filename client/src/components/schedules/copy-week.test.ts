import { describe, expect, it } from "vitest";
import { addCalendarDays } from "@shared/weekly-schedule";
import type { BoardAssignment, BoardWorker } from "./weekly-board-model";
import { copyWeekForWorker, groupWeekChanges, prepareWeekCopy, type CopyIssue } from "./copy-week";
import { directIntervalMinutes } from "@shared/weekly-schedule";

const dates = Array.from({ length: 7 }, (_, i) => addCalendarDays("2026-12-20", i));
const worker = { id: 7, weeklyRestDay: 1, calendar: [], requiredDailyMinutes:540,
  cardBreakMinutesByDate:Object.fromEntries(dates.map(date=>[date,30])) } as unknown as BoardWorker;
function shift(day: number, overrides = {}) {
  return { id: day+1, workerId: 7, supervisorId: 12, workDate: addCalendarDays(dates[day], -7),
    startTime: "15:00", endTime: "00:30", breakMinutes: 30, locationId: 4,
    departmentId: 8, costCenterId: 2, jobTitleId: 6, ...overrides } as BoardAssignment;
}
const input = {
  worker, previousWorker: { ...worker, weeklyRestDay: 3 }, dates, ownerId: 12,
  previous: dates.map((_,i) => shift(i)), saved: [], drafts: {},
};
describe("copy regular days into the new week", () => {
  it("relocates both Monday periods to Wednesday without copying Wednesday rest overtime", () => {
    const previous = [...input.previous, shift(1, {id:20,startTime:"07:00",endTime:"11:00",breakMinutes:0})];
    const changes = copyWeekForWorker({...input, previous});
    expect(changes).toHaveLength(6);
    expect(changes.some(c => c.workDate === dates[1])).toBe(false);
    expect(changes.find(c => c.workDate === dates[3])?.intervals).toMatchObject([
      {startTime:"07:00",endTime:"11:00",breakMinutes:0},
      {startTime:"15:00", endTime:"20:30",breakMinutes:30,locationId:4,departmentId:8,costCenterId:2,jobTitleId:6},
    ]);
  });
  it("preserves manual changes, saved periods, leave, other owners and the approved calendar", () => {
    const calendar = [
      {date:dates[1],code:"WORKDAY_OVERRIDE",label:"Work"},
      {date:dates[2],code:"REST",label:"Rest"},
      {date:dates[4],code:"ANNUAL_LEAVE",label:"Leave"},
    ] as BoardWorker["calendar"];
    const previous = input.previous.map(p => p.id === 7 ? {...p,supervisorId:15} : p);
    const changes = copyWeekForWorker({...input, worker:{...worker,calendar}, previous,
      drafts:{["7:"+dates[0]]:{workerId:7,workDate:dates[0],intervals:[]}},
      saved:[shift(5,{workDate:dates[5]})]});
    expect(changes.map(c => c.workDate)).toEqual([dates[1],dates[3]]);
  });
  it("never copies exceptional work on the rest day or a standby period", () => {
    expect(copyWeekForWorker({...input, previousWorker:worker, previous:[shift(1),shift(2,{takeoverBackup:true})]})).toEqual([]);
  });
});

describe("weekly copy modes", () => {
  const base = { ...input, previousWorker: worker };
  it("keeps short and extended shifts across midnight only when copying as is", () => {
    const previous = [shift(0, { endTime: "23:00" }), shift(2, { endTime: "02:00" })];
    const exact = copyWeekForWorker({ ...base, previous, mode: "as-is" });
    expect(exact.map(c => c.intervals[0].endTime)).toEqual(["23:00", "02:00"]);
    const normalized = copyWeekForWorker({ ...base, previous, mode: "card" });
    expect(normalized.map(c => c.intervals[0].endTime)).toEqual(["00:30", "00:30"]);
    for (const day of [...exact, ...normalized]) {
      expect(day.intervals[0].startTime).toBe("15:00");
      expect(day.copiedDuty).toEqual({ requiredMinutes: 540, includedBreak: 30 });
    }
  });

  it.each(["card", "as-is"] as const)("uses new rest, leave and breaks in %s mode", mode => {
    const destination = {
      ...worker,
      calendar: [{ date: dates[4], code: "ANNUAL_LEAVE", label: "Leave" }] as BoardWorker["calendar"],
      policyBreakSlotsByDate: { [dates[0]]: [], [dates[2]]: [20], [dates[3]]: [30] },
    };
    const previousWorker = {
      ...input.previousWorker,
      calendar: [{ date: addCalendarDays(dates[5], -7), code: "ANNUAL_LEAVE", label: "Leave" }] as BoardWorker["calendar"],
    };
    const copies = copyWeekForWorker({
      ...input, mode, worker: destination, previousWorker,
      previous: [shift(0), shift(1, { startTime: "13:00", breakMinutes: 0 }), shift(2),
        shift(3, { startTime: "07:00" }), shift(4), shift(5), shift(6)],
      saved: [shift(6, { workDate: dates[6] })],
    });
    expect(copies.map(c => c.workDate)).toEqual([dates[0], dates[2], dates[3]]);
    expect(copies.map(c => c.intervals[0].breakMinutes)).toEqual([0, 20, 30]);
    expect(copies[2].intervals[0]).toMatchObject({
      startTime: "13:00", endTime: mode === "as-is" ? "00:30" : "22:30",
    });
  });

  it.each(["card", "as-is"] as const)("allocates the new break once across supervisors in %s mode", mode => {
    const morning = shift(0, { id: 8, startTime: "07:00", endTime: "14:00", supervisorId: 99 });
    const night = shift(0, { startTime: "17:30", endTime: "00:00", breakMinutes: 0 });
    const previous = [night, morning];
    const [am] = copyWeekForWorker({ ...base, previous, mode, ownerId: 99 });
    expect(am.intervals[0]).toMatchObject({ startTime: "07:00", endTime: "14:00", breakMinutes: 0 });
    const saved = [{ ...morning, ...am.intervals[0], workDate: dates[0] }];
    const [pm] = copyWeekForWorker({ ...base, previous, mode, saved });
    expect(pm.intervals[0]).toMatchObject({
      startTime: "17:30", endTime: mode === "as-is" ? "00:00" : "20:00", breakMinutes: 30,
    });
    expect(morning.breakMinutes).toBe(30);
    expect(night.breakMinutes).toBe(0);
  });

  it("reports a conflicting saved shift in as-is mode without dropping valid days", () => {
    const issues: CopyIssue[] = [];
    const copies = copyWeekForWorker({
      ...base, mode: "as-is", previous: [shift(0), shift(2)],
      saved: [shift(0, { supervisorId: 99, workDate: dates[0], startTime: "07:00", endTime: "16:00" })],
      onIssue: (_, issue) => issues.push(issue),
    });
    expect(issues).toEqual(["overlap"]);
    expect(copies.map(c => c.workDate)).toEqual([dates[2]]);
  });
});

describe("fit copies to the destination card", () => {
  const base = {...input,previousWorker:worker};
  const am=shift(0,{startTime:"07:00",endTime:"14:00",breakMinutes:0,supervisorId:99,id:30});
  const pm=shift(0,{startTime:"17:30",endTime:"00:00"});
  it("copies Salim's six 14:30 shifts to 23:00 for 51 gross hours including six breaks",()=>{
    const salim={...worker,weeklyRestDay:0,requiredDailyMinutes:480};
    const previous=dates.map((_,i)=>shift(i,{startTime:"14:30",endTime:"00:00"}));
    const copies=copyWeekForWorker({...base,worker:salim,previousWorker:salim,previous});
    expect(copies).toHaveLength(6);
    for(const c of copies) expect(c.intervals).toMatchObject([{startTime:"14:30",endTime:"23:00",breakMinutes:30}]);
    expect(copies.reduce((n,c)=>n+directIntervalMinutes(c.intervals[0]),0)).toBe(51*60);
    expect(previous[1].endTime).toBe("00:00");
  });
  it.each([12,99])("preserves Khokan's morning across supervisors, copying owner %i first",first=>{
    const previous=[pm,am];
    const pending:string[]=[];
    const [a]=copyWeekForWorker({...base,previous,ownerId:first,onPendingSibling:d=>pending.push(d)});
    expect(pending).toEqual([dates[0]]);
    const saved=[shift(0,{...a.intervals[0],workDate:dates[0],id:70,supervisorId:first,status:"planned"})];
    const [b]=copyWeekForWorker({...base,previous,ownerId:first===12?99:12,saved});
    expect(a.intervals).toHaveLength(1);
    expect(b.intervals).toHaveLength(1);
    expect(b.expectedPeriods?.[0].id).toBe(70);
    const periods=[...a.intervals,...b.intervals].sort((l,r)=>l.startTime.localeCompare(r.startTime));
    expect(periods).toMatchObject([{startTime:"07:00",endTime:"14:00",breakMinutes:0},
      {startTime:"17:30",endTime:"20:00",breakMinutes:30}]);
  });
  it("prefers the already saved morning and counts the morning break only once",()=>{
    const saved=[{...am,workDate:dates[0],endTime:"13:00",breakMinutes:30}];
    const [copy]=copyWeekForWorker({...base,previous:[{...pm,breakMinutes:0},am],saved});
    expect(copy.intervals).toMatchObject([{startTime:"17:30",endTime:"21:00",breakMinutes:0}]);
  });
  it("uses dated hours, extends short shifts past midnight and handles zero or net breaks",()=>{
    const card={...worker,requiredMinutesByDate:{[dates[0]]:600,[dates[2]]:480},
      cardBreakMinutesByDate:{[dates[0]]:30,[dates[2]]:0,[dates[3]]:null}};
    const copies=copyWeekForWorker({...base,worker:card,previous:[shift(0),shift(2),shift(3)]});
    expect(copies.map(c=>c.intervals[0])).toMatchObject([
      {endTime:"01:30",breakMinutes:30},{endTime:"23:00",breakMinutes:0},{endTime:"00:30",breakMinutes:30}]);
  });
  it("does not force impossible hours, silently move starts or discard valid days",()=>{
    const issues:CopyIssue[]=[];
    const previous=[{...am,endTime:"16:30"},pm,shift(2,{startTime:"19:30"}),shift(3),shift(4,{startTime:"19:00"})];
    const copies=copyWeekForWorker({...base,previous,onIssue:(_,issue)=>issues.push(issue)});
    expect(issues).toEqual(["duration","boundary"]);
    expect(copies.map(c=>c.intervals[0].endTime)).toEqual(["00:30","04:30"]);
  });
  it("reports missing hours, overlapping shifts and a protected saved evening",()=>{
    const issues:CopyIssue[]=[];
    const onIssue=(_:string,issue:CopyIssue)=>issues.push(issue);
    expect(copyWeekForWorker({...base,previous:[pm],worker:{...worker,requiredDailyMinutes:null},onIssue})).toEqual([]);
    expect(copyWeekForWorker({...base,previous:[{...am,endTime:"18:00"},pm],onIssue})).toEqual([]);
    expect(copyWeekForWorker({...base,previous:[am,pm],saved:[{...pm,workDate:dates[0]}],ownerId:99,onIssue})).toEqual([]);
    expect(issues).toEqual(["card","overlap","saved"]);
  });
});

describe("copy across all supervisor pages", () => {
  const cards = Array.from({ length: 44 }, (_, index) => ({
    ...worker,
    id: index + 1,
    weeklyRestDay: 0,
    status: "active" as const,
    requiredDailyMinutes: index === 0 ? 480 : 540,
    supervisors: [{ id: 12, effectiveFrom: "2026-12-13", effectiveTo: null, isActive: true }],
    permissions: [],
  }));
  const previous = {
    workers: cards,
    assignments: cards.slice(0, 41).flatMap(person => dates.slice(1).map((_, index) =>
      shift(index + 1, { id: 10 * person.id + index, workerId: person.id, startTime: "14:30", endTime: "00:00" }))),
  };
  const inputs = {
    current: { workers: cards, assignments: [] },
    previous, dates, ownerId: 12, drafts: {}, canCopy: () => undefined,
  };
  it("uses the complete scope, trims each worker's hours and reports skipped workers", () => {
    const copy = prepareWeekCopy(inputs);
    expect(Object.keys(copy.changes)).toHaveLength(246);
    expect(copy.workers.filter(entry => entry.copiedDays)).toHaveLength(41);
    expect(copy.workers.filter(entry => !entry.copiedDays)).toHaveLength(3);
    expect(copy.workers.at(-1)?.issues.has("noPreviousShift")).toBe(true);
    expect(copy.changes["1:2026-12-21"].intervals[0].endTime).toBe("23:00");
    expect(copy.changes["41:2026-12-21"].intervals[0].endTime).toBe("00:00");
    expect(groupWeekChanges(Object.values(copy.changes))).toHaveLength(1);
  });
  it("propagates the as-is choice to every page", () => {
    const copy = prepareWeekCopy({ ...inputs, mode: "as-is" });
    expect(Object.keys(copy.changes)).toHaveLength(246);
    expect(Object.values(copy.changes).every(c => c.intervals[0].endTime === "00:00")).toBe(true);
  });
  it("keeps saved hours on any page and reports the saved days", () => {
    const saved = shift(2, { workerId: 16, workDate: dates[2], id: 450, endTime: "02:00" });
    const copy = prepareWeekCopy({
      ...inputs, current: { workers: cards, assignments: [saved] },
    });
    expect(copy.changes[`16:${dates[2]}`]).toBeUndefined();
    expect(copy.workers.find(item => item.worker.id === 16)?.issues.get("alreadyScheduled")).toEqual([dates[2]]);
    expect(copy.workers.find(item => item.worker.id === 16)?.copiedDays).toBe(5);
  });
  it("retains worker weeks under the mutation limit for bigger rosters", () => {
    const changes = Object.values(prepareWeekCopy(inputs).changes);
    const extra = changes.map(draft => ({ ...draft, workerId: draft.workerId + 100 }));
    const batches = groupWeekChanges([...changes, ...extra]);
    expect(batches).toHaveLength(2);
    expect(batches.every(batch => batch.length <= 350)).toBe(true);
    expect(batches.flat()).toEqual([...changes, ...extra]);
    const first = new Set(batches[0].map(draft => draft.workerId));
    expect(batches[1].some(draft => first.has(draft.workerId))).toBe(false);
  });
});
