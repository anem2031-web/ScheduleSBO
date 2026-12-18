import { it, expect } from "vitest";
import {
  describeDay,
  reportRange,
  attendanceReport,
  timeReport,
  approvedTimeByDay,
} from "./attendance-report";
import type { PolicyDayEvaluation } from "../policies/policy-evaluation";
import { calculatePolicyDay } from "../policies/policy-engine";
import { DEFAULT_POLICY_RULES } from "../../../shared/work-policy";

it("applies daily grace to live arrivals without settling an open period", () => {
  const entry = (minute: string, grace = 5) => {
    const input: PolicyDayEvaluation["input"] = {
      workDate: "2026-12-18", now: Date.parse("2026-12-18T13:00:00Z"),
      requiredMinutes: 570, biometricComplete: true, biometricAvailable: true,
      rules: {...DEFAULT_POLICY_RULES, lateGraceMinutes: grace},
      periods: [{ id: 1, startTime: "15:00", endTime: "01:00", breakMinutes: 30 }],
      punches: [{ id: "a", eventType: "check_in", eventTimeUtc: "2026-12-18T12:" + minute + ":00Z" }],
    };
    return {input, result: calculatePolicyDay(input)} as PolicyDayEvaluation;
  };
  expect(describeDay(entry("05"))).toMatchObject({displayLate: 0, provisionalLate: false});
  expect(describeDay(entry("09", 10))).toMatchObject({displayLate: 0, provisionalLate: false});
  const open = entry("09");
  expect(describeDay(open)).toMatchObject({
    displayLate: 9, provisionalLate: true, late: 0, status: "present", pendingEvidence: true,
  });
  expect(describeDay({...open, officialAbsent: true})).toMatchObject({
    displayLate: 0, provisionalLate: false, status: "conflict",
  });
  open.input.now = Date.parse("2026-12-18T12:08:59Z");
  expect(describeDay(open)).toMatchObject({first: null, displayLate: 0});
});

it("combines two short arrivals once against daily grace, then replaces the estimate at checkout", () => {
  const input: PolicyDayEvaluation["input"] = {
    workDate:"2026-12-18", now:Date.parse("2026-12-18T15:00:00Z"),
    rules:{...DEFAULT_POLICY_RULES,lateGraceMinutes:5},
    requiredMinutes:480, biometricComplete:true, biometricAvailable:true,
    periods:[
      {id:1,startTime:"07:00",endTime:"11:00",breakMinutes:0},
      {id:2,startTime:"17:00",endTime:"21:00",breakMinutes:0},
    ],
    punches:[
      {id:"a",eventType:"check_in",eventTimeUtc:"2026-12-18T04:03:00Z"},
      {id:"b",eventType:"check_out",eventTimeUtc:"2026-12-18T08:00:00Z"},
      {id:"c",eventType:"check_in",eventTimeUtc:"2026-12-18T14:04:00Z"},
    ],
  };
  const read = () => describeDay({input,result:calculatePolicyDay(input)} as PolicyDayEvaluation);
  expect(read()).toMatchObject({displayLate:7,late:0,provisionalLate:true});
  input.now = Date.parse("2026-12-18T18:05:00Z");
  input.punches.push({id:"d",eventType:"check_out",eventTimeUtc:"2026-12-18T18:00:00Z"});
  expect(read()).toMatchObject({displayLate:7,late:7,provisionalLate:false});
});
it("counts break-only presence for an approved shift without inventing an entry or exit", () => {
  const input: PolicyDayEvaluation["input"] = {
    workDate: "2026-12-18", now: Date.parse("2026-12-18T15:00:00Z"),
    requiredMinutes: 570, biometricComplete: true, biometricAvailable: true,
    periods: [{id: 1, startTime: "15:00", endTime: "01:00", breakMinutes: 30, approvedSchedule: true}],
    punches: [{id: "a", eventType: "break_out", eventTimeUtc: "2026-12-18T14:30:00Z"}],
  };
  const read = () => describeDay({input,result:calculatePolicyDay(input)} as PolicyDayEvaluation);
  expect(read()).toMatchObject({status:"present",first:null,last:null,review:true,pendingEvidence:true});
  input.periods[0].approvedSchedule = false;
  expect(read().status).not.toBe("present");
});
it("keeps first and last punches while reporting excluded makeup and paid breaks separately", () => {
  const input: PolicyDayEvaluation["input"] = {
    workDate: "2026-12-14",
    requiredMinutes: 570,
    periods: [
      { id: 1, startTime: "15:00", endTime: "01:00", breakMinutes: 30 },
    ],
    punches: [
      { id: "a", eventType: "check_in", eventTimeUtc: "2026-12-14T12:30:00Z" },
      { id: "b", eventType: "break_out", eventTimeUtc: "2026-12-14T16:00:00Z" },
      { id: "c", eventType: "break_in", eventTimeUtc: "2026-12-14T16:30:00Z" },
      { id: "d", eventType: "check_out", eventTimeUtc: "2026-12-14T22:30:00Z" },
    ],
  };
  const result = calculatePolicyDay(input);
  expect(describeDay({ input, result } as PolicyDayEvaluation)).toMatchObject({
    observedLate:30,
    first: input.punches[0].eventTimeUtc,
    last: input.punches[3].eventTimeUtc,
    minutes: 540,
    includingPaidBreaks: 570,
    late: 30,
    breaks: 30,
    excludedMakeup: 30,
    extra: 0,
  });
  expect(describeDay({input,result,ledger:{overtime:{mode:"weekly",weeklyMinutes:3780}}} as PolicyDayEvaluation))
    .toMatchObject({weekly:true,extra:null,late:30});
  expect(describeDay()).toMatchObject({
    minutes: null,
    includingPaidBreaks: null,
    excludedMakeup: null,
  });
});
it("reports actual approved time independently from planned and pending time",()=>{
  const row={workerId:3,overtimeDate:"2026-12-06",overtimeKind:"actual",status:"approved",totalMinutes:40};
  const totals=approvedTimeByDay([row,{...row,totalMinutes:15,status:"paid"},
    {...row,overtimeKind:"planned"},{...row,status:"pending"},{...row,status:"rejected"},
    {...row,workerId:4}]);
  expect(totals.get("3/2026-12-06")).toBe(55);
  expect(totals.get("4/2026-12-06")).toBe(40);
});
it("requires both attendance and overtime access",async()=>{
  for(const permission of ["attendance:read","overtime:read"])
    await expect(timeReport({role:"guard",id:1,permissions:[permission]},"2026-12-06","week")).rejects.toMatchObject({code:"FORBIDDEN"});
});
it("uses Sunday through Saturday and calendar months", () => {
  expect(reportRange("2026-12-31", "week")).toEqual({
    from: "2026-12-27",
    to: "2027-01-02",
  });
  expect(reportRange("2024-02-15", "month").to).toBe("2024-02-29");
  expect(() => reportRange("2026-02-29", "today")).toThrow();
});
it("only counts confirmed absences without conflicting evidence", () => {
  const day = {
    input: { punches: [] },
    result: { periods: [], missingAttendance: true },
  } as unknown as PolicyDayEvaluation;
  expect(describeDay(day).status).not.toBe("absent");
  day.officialAbsent = true;
  expect(describeDay(day).status).toBe("absent");
  day.input.punches.push({
    id: "1",
    eventType: "check_in",
    eventTimeUtc: "2026-12-14T05:00:00Z",
  });
  expect(describeDay(day).status).toBe("conflict");
  day.officialAbsent = false;
  expect(describeDay(day).status).toBe("present");
});
it("denies accounts without attendance access", async () => {
  await expect(
    attendanceReport(
      { id: 1, role: "worker", permissions: [] },
      "2026-12-14",
      "month",
    ),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
});
