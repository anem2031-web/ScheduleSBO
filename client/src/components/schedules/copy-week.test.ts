import { describe, expect, it } from "vitest";
import { addCalendarDays } from "@shared/weekly-schedule";
import type { BoardAssignment, BoardWorker } from "./weekly-board-model";
import { copyWeekForWorker } from "./copy-week";

const dates = Array.from({ length: 7 }, (_, i) => addCalendarDays("2026-12-20", i));
const worker = { id: 7, weeklyRestDay: 1, calendar: [] } as unknown as BoardWorker;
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
      {startTime:"15:00", endTime:"00:30",breakMinutes:30,locationId:4,departmentId:8,costCenterId:2,jobTitleId:6},
      {startTime:"07:00",endTime:"11:00",breakMinutes:0},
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
