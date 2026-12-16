import { describe, expect, it } from "vitest";
import { normalizeWorkerDuty, weeklyTargetMinutes, weeklyTargetStart } from "../../../shared/worker-duty";
import { settleWeek } from "../overtime/malqa-week";
import { targetRevisions } from "./weekly-target";

const duty = (requiredDailyHours: number, breakMinutes=30) =>
  normalizeWorkerDuty({requiredDailyHours,hoursIncludeBreak:true,breakMinutes});
const start = "2026-12-20";
const previous = { effectiveFrom: "2026-12-13", mode: "weekly" as const, weeklyMinutes: 3780 };
describe("Weekly overtime from the worker card", () => {
  it.each([[8.5,51],[9.5,57],[10.5,63]])("uses six days including paid breaks at %s hours", (hours,target) => {
    expect(weeklyTargetMinutes(duty(hours))).toBe(target*60);
    expect(weeklyTargetMinutes(duty(hours,45))).toBe(target*60);
    expect(weeklyTargetMinutes(duty(hours,0))).toBe(target*60);
  });
  it("uses whole minutes before multiplication and keeps rest work separate", () => {
    expect(weeklyTargetMinutes(duty(515/60))).toBe(3090);
    const days = Array.from({length:6},()=>({card:570,worked:600}));
    const target = weeklyTargetMinutes(duty(9.5));
    expect(settleWeek([...days,{card:570,worked:420,rest:true}],0,target))
      .toMatchObject({target:3420,attendance:3600,extra:180,deficit:0});
    expect(settleWeek(days,60,target).extra).toBe(120);
  });
  it("respects the first eligible Sunday and leaves an already correct target alone", () => {
    expect(weeklyTargetStart("2026-12-17")).toBe(start);
    expect(weeklyTargetStart(start)).toBe(start);
    expect(weeklyTargetStart("2026-12-31")).toBe("2027-01-03");
    expect(targetRevisions(start,duty(10.5),[],[previous])).toEqual([]);
    expect(targetRevisions(start,duty(9.5),[],[{...previous,mode:"daily"}])).toEqual([]);
  });
  it("does not silently revert a daily switch when a weekly target was pre-scheduled", () => {
    const later = {...previous,effectiveFrom:"2026-12-27",weeklyMinutes:3060};
    const changes = targetRevisions(start,duty(9.5),[],[previous,later],"daily");
    expect(changes.map(x=>[x.effectiveFrom,x.mode])).toEqual([[start,"daily"],["2026-12-27","daily"]]);
  });
  it("uses the latest hours on a Sunday and respects subsequent daily and weekly switches", () => {
    const hours = [
      {...duty(9.5),effectiveFrom:"2026-12-17"},
      {...duty(8.5),effectiveFrom:"2026-12-17"},
      {...duty(9.5),effectiveFrom:"2026-12-30"},
    ];
    const policies = [previous,
      {...previous,mode:"daily" as const,effectiveFrom:"2026-12-27"},
      {...previous,effectiveFrom:"2027-01-10"}];
    expect(targetRevisions(start,duty(10.5),hours,policies)).toEqual([
      {effectiveFrom:start,mode:"weekly",weeklyMinutes:3060},
      {effectiveFrom:"2027-01-10",mode:"weekly",weeklyMinutes:3420},
    ]);
  });
});
