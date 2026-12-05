import { describe, expect, it } from "vitest";
import {
  normalizeWorkerDuty,
  reconstructWorkerDuty,
} from "../../shared/worker-duty";

describe("Canonical worker duty hours", () => {
  it("preserves the old net-hours meaning when inclusion is absent or false", () => {
    expect(normalizeWorkerDuty({ requiredDailyHours: 9.5 })).toMatchObject({
      requiredMinutes: 570,
      enteredMinutes: 570,
      hoursIncludeBreak: false,
      breakMinutes: null,
    });
    expect(
      normalizeWorkerDuty({
        requiredDailyHours: 9.5,
        hoursIncludeBreak: false,
        breakMinutes: 90,
      }),
    ).toMatchObject({ requiredMinutes: 570, breakMinutes: null });
  });
  it("subtracts the default or custom break once from an entered gross duration", () => {
    expect(
      normalizeWorkerDuty({ requiredDailyHours: 10, hoursIncludeBreak: true }),
    ).toMatchObject({
      requiredMinutes: 570,
      enteredMinutes: 600,
      breakMinutes: 30,
    });
    expect(
      normalizeWorkerDuty({
        requiredDailyHours: 10,
        hoursIncludeBreak: true,
        breakMinutes: 45,
      }),
    ).toMatchObject({
      requiredMinutes: 555,
      enteredMinutes: 600,
      breakMinutes: 45,
    });
    expect(
      normalizeWorkerDuty({
        requiredDailyHours: 9,
        hoursIncludeBreak: true,
        breakMinutes: 0,
      }),
    ).toMatchObject({ requiredMinutes: 540, breakMinutes: 0 });
  });
  it("reconstructs the exact entered number after decimal-hours storage rounding", () => {
    const duty = normalizeWorkerDuty({
      requiredDailyHours: 9,
      hoursIncludeBreak: true,
      breakMinutes: 25,
    });
    const storedHours = Number(duty.requiredHoursPerDay.toFixed(2));
    const restored = reconstructWorkerDuty({
      requiredMinutes: Math.round(storedHours * 60),
      hoursIncludeBreak: true,
      breakMinutes: 25,
    });
    expect(restored.requiredDailyHours).toBe(9);
    expect(restored.requiredMinutes).toBe(515);
    expect(normalizeWorkerDuty({...restored,breakMinutes:restored.breakMinutes??undefined}).requiredMinutes).toBe(515);
  });
  it.each([
    { requiredDailyHours: 0.5, hoursIncludeBreak: true },
    { requiredDailyHours: 1, hoursIncludeBreak: true, breakMinutes: 60 },
    { requiredDailyHours: 2, hoursIncludeBreak: true, breakMinutes: 91 },
    { requiredDailyHours: 9, breakMinutes: -1 },
    { requiredDailyHours: 9, breakMinutes: 121 },
    { requiredDailyHours: 9, breakMinutes: 30.5 },
    { requiredDailyHours: NaN },
    { requiredDailyHours: 25 },
  ])("rejects invalid duty input %j", (input) => {
    expect(() => normalizeWorkerDuty(input)).toThrow();
  });
});
