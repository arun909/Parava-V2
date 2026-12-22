import { describe, expect, test } from "bun:test";
import { shiftDirection } from "../../../../shared/src/arrival_shift.ts";
import { emptyCounts, type WeekCounts } from "../phenology/compute.ts";
import { DAYS_PER_WEEK, frameOf, regionShift, t975, trendOf, yearArrival } from "./compute.ts";
import { ARRIVAL_SHIFT_RULES as RULES } from "./rules.ts";

/** A frame's counts from per-week shares (index = frame week), 100 outings a week. */
function frame(shares: number[]): WeekCounts {
  const c = emptyCounts();
  for (let i = 0; i < 48; i++) {
    c.lists[i] = 100;
    c.hits[i] = Math.round((shares[i] ?? 0) * 100);
  }
  return c;
}

describe("frameOf", () => {
  test("a winter season is framed from mid-summer, so it isn't split", () => {
    const f = frameOf({ arriveWeek: 40, peakWeek: 2, departWeek: 12 }, 6);
    // Season 40..12 is 21 weeks; the 27-week off-season (13..39) is framed from week 26
    expect(f.startIdx).toBe(25);
    expect(f.a).toBe(14);
    expect(f.d).toBe(34);
    expect(f.lo).toBe(8);
    // The peak (week 2) is frame week 24; the year's peak is searched 6 weeks past it
    expect(f.peakTo).toBe(30);
  });
});

describe("yearArrival", () => {
  const f = { startIdx: 0, a: 20, d: 30, lo: 14, peakTo: 30 };
  test("first sustained crossing of half the peak, interpolated", () => {
    const s = new Array(48).fill(0);
    s[19] = 0.1;
    s[20] = 0.3;
    for (let i = 21; i <= 30; i++) s[i] = 0.4;
    const e = yearArrival(frame(s), f, RULES);
    // Half of 0.4 is 0.2: crossed halfway between week 19 (0.1) and 20 (0.3)
    expect(e?.week).toBe(20);
    expect(e?.x).toBeCloseTo(19.5, 6);
  });
  test("a one-week blip isn't the arrival; a higher second wave doesn't hide the first", () => {
    const s = new Array(48).fill(0);
    s[16] = 0.3; // blip
    for (let i = 20; i <= 23; i++) s[i] = 0.3; // first wave
    s[24] = 0.1;
    s[25] = 0.1;
    s[26] = 0.1;
    for (let i = 27; i <= 30; i++) s[i] = 0.5; // higher second wave
    expect(yearArrival(frame(s), f, RULES)?.week).toBe(20);
  });
  test("already above half at the search start, too few outings or hits: no arrival", () => {
    const high = new Array(48).fill(0.4);
    expect(yearArrival(frame(high), f, RULES)).toBeNull();
    const s = new Array(48).fill(0);
    for (let i = 20; i <= 30; i++) s[i] = 0.4;
    const thin = frame(s);
    thin.lists[15] = 10;
    expect(yearArrival(thin, f, RULES)).toBeNull();
    const few = frame(s.map((x) => x / 10)); // 4 hits at the peak
    expect(yearArrival(few, f, RULES)).toBeNull();
  });
});

describe("trendOf", () => {
  test("an exact line has its slope and no spread", () => {
    const t = trendOf([2010, 2011, 2012, 2013].map((year) => ({ year, y: 2 * (year - 2010) })));
    expect(t?.slope).toBeCloseTo(2, 9);
    expect(t?.lo).toBeCloseTo(2, 9);
    expect(t?.hi).toBeCloseTo(2, 9);
  });
  test("noise widens the interval around the slope", () => {
    const ys = [0, 3, -1, 4, 2, 6, 3, 8];
    const t = trendOf(ys.map((y, i) => ({ year: 2010 + i, y })));
    expect(t?.slope).toBeCloseTo(37.5 / 42, 9);
    expect(t?.lo).toBeLessThan(t?.slope as number);
    expect(t?.hi).toBeGreaterThan(t?.slope as number);
    expect((t?.hi as number) - (t?.slope as number)).toBeCloseTo(
      (t?.slope as number) - (t?.lo as number),
      9,
    );
  });
  test("too few points or one year: none", () => {
    expect(
      trendOf([
        { year: 2010, y: 1 },
        { year: 2011, y: 2 },
      ]),
    ).toBeNull();
    expect(trendOf([1, 2, 3].map((y) => ({ year: 2010, y })))).toBeNull();
  });
  test("t quantiles", () => {
    expect(t975(1)).toBe(12.706);
    expect(t975(10)).toBe(2.228);
    expect(t975(60)).toBeCloseTo(2.0003, 3);
    expect(t975(1000)).toBeCloseTo(1.9623, 3);
  });
});

describe("regionShift", () => {
  const season = { arriveWeek: 20, peakWeek: 24, departWeek: 30 };
  /** Calendar-year counts: arrival in week 20 + shift(y), on through week 30. */
  const years = (shift: (y: number) => number, from = 2000, to = 2025) => {
    const m = new Map<number, WeekCounts>();
    for (let y = from; y <= to; y++) {
      const c = emptyCounts();
      for (let i = 0; i < 48; i++) {
        c.lists[i] = 50;
        const w = i + 1;
        if (w >= 20 + shift(y) && w <= 30) c.hits[i] = 25;
      }
      m.set(y, c);
    }
    return m;
  };
  test("a steady arrival: no change, ok", () => {
    const r = regionShift(
      years(() => 0),
      [2000, 2025],
      2025,
      season,
      RULES,
    );
    expect(r).toMatchObject({ status: "ok", yearFrom: 2000, yearTo: 2025, daysPerDecade: 0 });
  });
  test("a week earlier every 5 years: about -15 days a decade", () => {
    const r = regionShift(
      years((y) => -Math.floor((y - 2000) / 5)),
      [2000, 2025],
      2025,
      season,
      RULES,
    );
    if ("reason" in r) throw new Error(r.reason);
    // Two weeks a decade
    expect(r.daysPerDecade).toBeCloseTo(-2 * DAYS_PER_WEEK, -1);
    expect(r.daysPerDecadeHi).toBeLessThan(0);
    expect(shiftDirection(r.daysPerDecade, r.daysPerDecadeLo, r.daysPerDecadeHi)).toBe("earlier");
  });
  test("arrivals past the last full year are left out; too short a span has no trend", () => {
    const r = regionShift(
      years(() => 0, 2019, 2026),
      [2019, 2026],
      2025,
      season,
      RULES,
    );
    expect(r).toEqual({ reason: "arrivals span 2019-2025, < 8 years" });
  });
});

describe("shiftDirection", () => {
  test("earlier or later only when the interval excludes zero and the shift is big enough", () => {
    expect(shiftDirection(-10, -15, -5)).toBe("earlier");
    expect(shiftDirection(10, 5, 15)).toBe("later");
    expect(shiftDirection(-10, -25, 5)).toBe("no_clear_change");
    expect(shiftDirection(-2, -2.5, -1.5)).toBe("no_clear_change");
  });
});
