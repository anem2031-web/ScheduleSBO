import { describe, expect, it } from "vitest";
import { addCalendarDays } from "@shared/weekly-schedule";
import type { BoardAssignment, BoardWorker } from "./weekly-board-model";
import { copyWeekForWorker, type CopyIssue } from "./copy-week";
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
