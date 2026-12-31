import { describe, it, expect } from "vitest";
import { advanceScheduledStart, policyCalendarRest, scheduleEditProblem } from "../../../shared/policy-scheduling";

describe("dated scheduling policy", () => {
  it("allows preparation but protects untargeted replacements next week", () => {
    expect(scheduleEditProblem({role:"supervisor",today:"2026-12-03",workDate:"2026-12-07",existing:false})).toBeNull();
    expect(scheduleEditProblem({role:"supervisor",today:"2026-12-03",workDate:"2026-12-07",existing:true})).toContain("الأسبوع الحالي");
  });
  it("allows selected shifts only through the end of next week, including across New Year", () => {
    const base = {role:"supervisor",today:"2026-12-30",existing:true,selectedConfirmedPeriod:true};
    expect(scheduleEditProblem({...base,workDate:"2027-01-03"})).toBeNull();
    expect(scheduleEditProblem({...base,workDate:"2027-01-09"})).toBeNull();
    expect(scheduleEditProblem({...base,workDate:"2027-01-10"})).not.toBeNull();
    expect(scheduleEditProblem({...base,workDate:"2026-12-29"})).not.toBeNull();
  });
  it("requires administration and a reason for a historical correction", () => {
    expect(scheduleEditProblem({role:"supervisor",today:"2026-12-03",workDate:"2026-12-02",existing:true})).toContain("الإدارية");
    expect(scheduleEditProblem({role:"hr_admin",today:"2026-12-03",workDate:"2026-12-02",existing:true})).toContain("سبب");
    expect(scheduleEditProblem({role:"hr_admin",today:"2026-12-03",workDate:"2026-12-02",existing:true,reason:"تصحيح وقت البدء"})).toBeNull();
  });
  it("preserves overnight duration when the official start moves earlier", () => {
    expect(advanceScheduledStart({startTime:"15:00",endTime:"01:00"},{startTime:"14:30",endTime:"01:00"})).toEqual({startTime:"14:30",endTime:"00:30"});
  });
  it("retains an explicitly entered end and does not move another day", () => {
    expect(advanceScheduledStart({startTime:"15:00",endTime:"01:00"},{startTime:"14:30",endTime:"00:15"}).endTime).toBe("00:15");
  });
  it("a moved rest's original date is an ordinary working day", () => {
    expect(policyCalendarRest("2026-12-07",1,"WORKDAY_OVERRIDE")).toBe(false);
    expect(policyCalendarRest("2026-12-08",1,"REST")).toBe(true);
    expect(policyCalendarRest("2026-12-07",1,null)).toBe(true);
  });
});
