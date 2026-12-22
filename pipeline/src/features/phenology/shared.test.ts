import { describe, expect, test } from "bun:test";
import {
  arrivingLeaving,
  bandScope,
  nearWeek,
  scopeKind,
  weekDelta,
  weekEndDoy,
  weekStartDoy,
} from "../../../../shared/src/phenology.ts";

describe("shared/src/phenology.ts", () => {
  test("week48 to day of year", () => {
    expect([weekStartDoy(1), weekEndDoy(1)]).toEqual([1, 7]);
    expect([weekStartDoy(4), weekEndDoy(4)]).toEqual([22, 31]);
    expect([weekStartDoy(8), weekEndDoy(8)]).toEqual([53, 59]); // 22-28 Feb
    expect(weekStartDoy(28)).toBe(203); // 22 Jul
    expect([weekStartDoy(48), weekEndDoy(48)]).toEqual([356, 365]);
  });
  test("scope codes", () => {
    expect(bandScope(28.4)).toBe("lat-27-30");
    expect(bandScope(8.1)).toBe("lat-06-09");
    expect(bandScope(9)).toBe("lat-09-12");
    expect(["IN", "IN-KL", "IN-KL-TV", "lat-06-09"].map(scopeKind)).toEqual([
      "national",
      "state",
      "district",
      "band",
    ]);
  });
  test("weeks wrap the year", () => {
    expect(weekDelta(47, 2)).toBe(3);
    expect(weekDelta(2, 47)).toBe(-3);
    expect(nearWeek(48, 1)).toBe(true);
    expect(nearWeek(46, 1)).toBe(false);
  });
  test("arriving and leaving, either season", () => {
    const e = { arriveWeek: 40, departWeek: 12, second: null };
    expect(arrivingLeaving(e, 41)).toEqual({ arriving: true, leaving: false });
    expect(arrivingLeaving(e, 11)).toEqual({ arriving: false, leaving: true });
    expect(arrivingLeaving(e, 25)).toEqual({ arriving: false, leaving: false });
    const passage = {
      arriveWeek: 15,
      departWeek: 18,
      second: { arriveWeek: 38, peakWeek: 40, departWeek: 42 },
    };
    expect(arrivingLeaving(passage, 38).arriving).toBe(true);
    expect(arrivingLeaving(passage, 43).leaving).toBe(true);
  });
});
