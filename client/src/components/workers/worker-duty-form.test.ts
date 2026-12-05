import { describe, expect, it } from "vitest";
import {
  workerDutyDraftFromStored,
  workerDutyDraftInput,
} from "./worker-duty-form";

describe("Worker duty hours entry", () => {
  it("reconstructs gross hours from canonical net minutes without subtracting twice", () => {
    const draft = workerDutyDraftFromStored({
      requiredMinutes: 555,
      hoursIncludeBreak: true,
      breakMinutes: 45,
    });
    expect(draft).toEqual({
      hours: "10",
      hoursIncludeBreak: true,
      breakMinutes: "45",
    });
    expect(workerDutyDraftInput(draft).value.requiredMinutes).toBe(555);
  });
  it("keeps the entered number when changing inclusion and removes the override for net hours", () => {
    const draft = { hours: "10", hoursIncludeBreak: true, breakMinutes: "45" };
    expect(workerDutyDraftInput(draft).value.requiredMinutes).toBe(555);
    const net = workerDutyDraftInput({ ...draft, hoursIncludeBreak: false });
    expect(net.input).toEqual({
      requiredDailyHours: 10,
      hoursIncludeBreak: false,
      breakMinutes: undefined,
    });
    expect(net.value.requiredMinutes).toBe(600);
  });
  it("supports zero-minute breaks and restores the editable default for legacy net cards", () => {
    expect(
      workerDutyDraftInput({
        hours: "9.5",
        hoursIncludeBreak: true,
        breakMinutes: "0",
      }).value.requiredMinutes,
    ).toBe(570);
    expect(workerDutyDraftFromStored({ requiredMinutes: 540 })).toEqual({
      hours: "9",
      hoursIncludeBreak: false,
      breakMinutes: "30",
    });
  });
  it("rejects incomplete, fractional and oversized break durations before sending a request", () => {
    for (const breakMinutes of ["", "1.5", "121", "-1"]) {
      expect(() =>
        workerDutyDraftInput({
          hours: "10",
          hoursIncludeBreak: true,
          breakMinutes,
        }),
      ).toThrow();
    }
    expect(() =>
      workerDutyDraftInput({
        hours: "0.5",
        hoursIncludeBreak: true,
        breakMinutes: "30",
      }),
    ).toThrow();
  });
});
