import { describe, it, expect } from "vitest";
import { settleWeek, isMalqa } from "./malqa-week";
const day = (worked: number) => ({ card: 570, worked: worked * 60 });
describe("Malqa weekly ledger in minutes", () => {
  it("separates rest duty and credits paid leave once", () => {
    expect(
      settleWeek(
        [
          day(11),
          day(10),
          { ...day(0), leave: true },
          day(11),
          day(10),
          day(12),
          { ...day(8), rest: true },
        ],
        0,
      ),
    ).toMatchObject({ attendance: 3240, leave: 570, extra: 30, total: 3810 });
  });
  it("does not offset a short week with rest duty", () =>
    expect(settleWeek([day(60), { ...day(8), rest: true }], 0).deficit).toBe(
      180,
    ));
  it("credits the replacement rest without counting work twice", () =>
    expect(
      settleWeek([day(53.5), { ...day(0), comp: true, rest: true }], 0),
    ).toMatchObject({ total: 3780, deficit: 0, extra: 0 }));
  it("waives the deficit for a full leave week", () =>
    expect(
      settleWeek(
        Array.from({ length: 6 }, () => ({ ...day(0), leave: true })),
        0,
      ),
    ).toMatchObject({ leave: 3420, deficit: 0, exempt: true }));
  it.each([
    [4, 330, 570],
    [10, 0, 600],
  ])("tops up %i hours to card only", (worked, leave, total) =>
    expect(settleWeek([{ ...day(worked), partial: true }], 0)).toMatchObject({
      leave,
      total,
    }),
  );
  it.each([
    [65, 2, 0],
    [68, 2, 3],
    [70, 3, 4],
  ])(
    "deduplicates approved daily overtime for %i hours",
    (worked, daily, extra) =>
      expect(settleWeek([day(worked)], daily * 60).extra).toBe(extra * 60),
  );
  it("uses the worker target down to the minute",()=>{
    expect(settleWeek([day(58)],0,3450)).toMatchObject({target:3450,extra:30,deficit:0});
    expect(settleWeek([day(58)],0,3501)).toMatchObject({target:3501,extra:0,deficit:21});
  });
  it("keeps Khokan's seven rest hours outside both regular shifts",()=>{
    const entries=[day(13.5),{...day(7),rest:true},day(13.5),day(13.5),day(14),day(14),day(13.5)];
    expect(settleWeek(entries,0,3780)).toMatchObject({attendance:4920,extra:1140});
  });
  it("matches only the selected center", () => {
    expect(isMalqa("مركز الملقا")).toBe(true);
    expect(isMalqa("تولان")).toBe(false);
  });
});
