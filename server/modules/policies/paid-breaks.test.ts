import { describe, expect, it } from "vitest";
import { breakEvidence } from "./break-report";
import {
  calculatePolicyDay,
  type PolicySimulationInput,
} from "./policy-engine";
import { reviewTransition } from "./policies.service";
import { settlementEvidence } from "../overtime/actual-settlement";

const workDate = "2026-12-13";
const punch = (
  eventType: PolicySimulationInput["punches"][number]["eventType"],
  time: string,
) => ({
  id: eventType + time,
  eventType,
  eventTimeUtc: workDate + "T" + time + ":00+03:00",
});
const input = (): PolicySimulationInput => ({
  workDate,
  requiredMinutes: 540,
  biometricComplete: true,
  biometricAvailable: true,
  periods: [
    {
      id: 11,
      startTime: "08:00",
      endTime: "18:00",
      supervisorId: 12,
      breakMinutes: 30,
    },
  ],
  punches: [punch("check_in", "08:00"), punch("check_out", "18:00")],
});
const split = (): PolicySimulationInput => ({
  ...input(),
  periods: [
    {
      id: 11,
      startTime: "08:00",
      endTime: "13:00",
      supervisorId: 12,
      breakMinutes: 30,
    },
    {
      id: 12,
      startTime: "17:00",
      endTime: "22:00",
      supervisorId: 13,
      breakMinutes: 0,
    },
  ],
  punches: [
    punch("check_in", "08:00"),
    punch("check_out", "13:00"),
    punch("check_in", "17:00"),
    punch("check_out", "22:00"),
  ],
});

describe("paid breaks and biometric evidence", () => {
  it.each([10, 20, 30])(
    "reserves the full 30 minutes when %i are taken",
    (minutes) => {
      const day = input();
      day.punches.push(
        punch("break_out", "11:00"),
        punch("break_in", "11:" + minutes),
      );
      const result = calculatePolicyDay(day);
      expect(result.periods[0]).toMatchObject({
        expectedBreakMinutes: 30,
        observedBreakMinutes: minutes,
        paidBreakMinutes: 30,
        breakWorkCandidateMinutes: 0,
        actualMinutes: 570,
        overtimeMinutes: 30,
      });
      expect(result.issues).toEqual([]);
    },
  );
  it("records only excess and never creates break work for an extended break", () => {
    const day = input();
    day.punches.push(punch("break_out", "11:00"), punch("break_in", "11:45"));
    const result = calculatePolicyDay(day);
    expect(result.issues).toMatchObject([
      { kind: "break_excess", minutes: 15, periodId: 11 },
    ]);
    expect(result.periods[0]).toMatchObject({
      paidBreakMinutes: 30,
      breakWorkCandidateMinutes: 0,
    });
  });
  it("keeps planned overtime, a longer shift and the worked break separate", () => {
    const day = input();
    day.punches[1] = punch("check_out", "19:00");
    const result = calculatePolicyDay(day);
    expect(result.periods[0]).toMatchObject({
      paidBreakMinutes: 30,
      breakWorkCandidateMinutes: 30,
      observedBreakMinutes: 0,
    });
    expect(settlementEvidence({ result } as any, 11)).toMatchObject({
      planned: 30,
      overrun: 60,
      break_work: 30,
    });
    expect(result.issues).toEqual([]);
    result.issues.push({
      code: "official_absence_conflict",
      kind: "missing_punch",
      minutes: 0,
      note: "",
    });
    expect(settlementEvidence({ result } as any, 11)).toBeNull();
  });
  it("requires a complete scan and two real matching raw punches", () => {
    const day = input();
    const [start, end] = day.punches;
    for (const change of [
      { biometricComplete: false },
      { biometricAvailable: false },
      { fullDayLeave: true },
      { punches: [start] },
      { punches: [end] },
      { punches: [punch("check_in", "08:15"), end] },
      { punches: [start, punch("check_out", "17:45")] },
      {
        punches: [],
        records: [
          {
            id: 1,
            checkInTime: start.eventTimeUtc,
            checkOutTime: end.eventTimeUtc,
          },
        ],
      },
      { punches: [start, punch("break_out", "11:00"), end] },
      { punches: [start, punch("break_in", "11:05"), end] },
      {
        punches: [
          start,
          punch("break_out", "11:00"),
          punch("break_out", "11:20"),
          end,
        ],
      },
      { periods: [{ ...day.periods[0], breakMinutes: 0 }] },
      { periods: [{ ...day.periods[0], approvedSchedule: false }] },
    ])
      expect(
        calculatePolicyDay({ ...day, ...change }).periods[0]
          .breakWorkCandidateMinutes,
      ).toBe(0);
  });
  it("respects explicit morning ownership when an employee breaks in the evening instead", () => {
    const day = split();
    day.punches.push(punch("break_out", "19:00"), punch("break_in", "19:20"));
    const result = calculatePolicyDay(day);
    expect(result.periods.map((p) => p.expectedBreakMinutes)).toEqual([30, 0]);
    expect(result.periods.map((p) => p.breakWorkCandidateMinutes)).toEqual([
      0, 0,
    ]);
    expect(result.issues).toContainEqual(
      expect.objectContaining({
        kind: "break_unplanned",
        periodId: 12,
        minutes: 20,
      }),
    );
    expect(result.issues.some((i) => i.kind === "break_excess")).toBe(false);
  });
  it("pays each configured break for a split day and uses the correct period supervisor",()=>{
    const day=split();
    day.breakSlots=[30,15];
    day.periods[1].breakMinutes=15;
    day.punches.push(punch("break_out","11:00"),punch("break_in","11:20"),punch("break_out","19:00"),punch("break_in","19:15"));
    const result=calculatePolicyDay(day);
    expect(result.periods.map(p=>[p.supervisorId,p.paidBreakMinutes])).toEqual([[12,30],[13,15]]);
    expect(result.issues.filter(i=>i.kind.startsWith("break"))).toHaveLength(0);
  });
  it("counts a second outing separately even when the total is below the allowance",()=>{
    const day=input();
    day.punches.push(punch("break_out","10:00"),punch("break_in","10:10"),punch("break_out","11:00"),punch("break_in","11:10"));
    const result=calculatePolicyDay(day);
    expect(result.issues.filter(i=>i.kind.startsWith("break"))).toMatchObject([{kind:"break_unplanned",minutes:10}]);
    expect(result.periods[0]).toMatchObject({paidBreakMinutes:30,observedBreakMinutes:20,deductedBreakMinutes:40});
  });
  it("separates excess and a second outing without charging either twice",()=>{
    const day=input();
    day.punches.push(punch("break_out","10:00"),punch("break_in","10:45"),punch("break_out","11:00"),punch("break_in","11:10"));
    const result=calculatePolicyDay(day);
    expect(result.periods[0]).toMatchObject({breakExcessMinutes:15,deductedBreakMinutes:55,paidBreakMinutes:30});
    expect(result.issues.filter(i=>i.kind.startsWith("break")).map(i=>i.minutes).sort((a,b)=>a-b)).toEqual([10,15]);
  });
  it("reports the saved evidence only for a matching period with a complete source",()=>{
    const day=input();
    const shift={id:11,startTime:"08:00",endTime:"18:00",supervisorId:12,breakMinutes:30};
    day.punches.push(punch("break_out","11:00"),punch("break_in","11:33"));
    const result=calculatePolicyDay(day);
    const row=breakEvidence(shift,day,result,[]);
    expect(row).toMatchObject({status:"matched",observed:33,excess:0,paid:33});
    expect(row.movements).toHaveLength(2);
    expect(breakEvidence({...shift,supervisorId:99},day,result,[])).toMatchObject({status:"waiting",movements:[],observed:null});
    day.biometricComplete=false;
    day.punches=day.punches.filter(p=>!p.eventType.startsWith("break"));
    const incomplete=calculatePolicyDay(day);
    expect(incomplete.issues.filter(i=>i.kind.startsWith("break"))).toHaveLength(0);
    expect(breakEvidence(shift,day,incomplete,[])).toMatchObject({status:"waiting",paid:null,worked:0});
  });
  it("routes only a legacy unauthorized second scheduled break to administration", () => {
    const day = split();
    day.periods[1].breakMinutes = 30;
    day.punches.push(
      punch("break_out", "11:00"),
      punch("break_in", "11:30"),
      punch("break_out", "19:00"),
      punch("break_in", "19:20"),
    );
    const result = calculatePolicyDay(day);
    expect(result.issues).toMatchObject([
      { kind: "break_second", periodId: 12, minutes: 30 },
    ]);
    expect(result.periods.map((p) => p.paidBreakMinutes)).toEqual([30, 0]);
    expect(result.actualMinutes).toBe(540);
  });
  it("requires a separate settlement after rejection and blocks duplicate or outdated decisions", () => {
    const hr = {
      kind: "break_second",
      status: "awaiting_hr",
      issueHash: "abc",
    };
    const action = {
      id: "id",
      decision: "confirmed" as const,
      reason: "reviewed",
      issueHash: "abc",
    };
    expect(reviewTransition(hr, action)).toBe("awaiting_settlement");
    expect(reviewTransition(hr, { ...action, decision: "excused" })).toBe(
      "resolved",
    );
    expect(() =>
      reviewTransition(hr, { ...action, decision: "refer_salary" }),
    ).toThrow();
    expect(() =>
      reviewTransition(hr, { ...action, issueHash: "different" }),
    ).toThrow();
    for (const decision of [
      "refer_overtime",
      "refer_salary",
      "excused",
    ] as const) {
      expect(
        reviewTransition(
          { ...hr, status: "awaiting_settlement" },
          { ...action, decision },
        ),
      ).toBe("resolved");
      expect(() =>
        reviewTransition(
          { ...hr, status: "resolved" },
          { ...action, decision },
        ),
      ).toThrow();
    }
  });
});
