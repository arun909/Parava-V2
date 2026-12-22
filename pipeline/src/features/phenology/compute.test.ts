import { describe, expect, test } from "bun:test";
import {
  circularRuns,
  confidenceOf,
  emptyCounts,
  regionPhenology,
  seasonYears,
  shapeOf,
  smoothCircular,
  type WeekCounts,
  yearEdges,
} from "./compute.ts";
import { PHENOLOGY_RULES as R } from "./rules.ts";

/** Counts with `lists` outings every week and hits[w] = fn(week 1-48). */
const curve = (fn: (week: number) => number, lists = 100): WeekCounts => {
  const c = emptyCounts();
  for (let i = 0; i < 48; i++) {
    c.lists[i] = lists;
    c.hits[i] = fn(i + 1);
  }
  return c;
};
const inWeeks = (w: number, from: number, to: number) =>
  from <= to ? w >= from && w <= to : w >= from || w <= to;

describe("circularRuns", () => {
  const mark = (weeks: number[]) => Array.from({ length: 48 }, (_, i) => weeks.includes(i + 1));
  test("finds runs and wraps the year end", () => {
    expect(circularRuns(mark([5, 6, 7]), 0)).toEqual([{ start: 4, len: 3 }]);
    expect(circularRuns(mark([47, 48, 1, 2]), 0)).toEqual([{ start: 46, len: 4 }]);
    expect(circularRuns(mark([]), 2)).toEqual([]);
  });
  test("bridges gaps up to maxGap, including across the year end", () => {
    expect(circularRuns(mark([5, 6, 9, 10]), 2)).toEqual([{ start: 4, len: 6 }]);
    expect(circularRuns(mark([5, 6, 10, 11]), 2)).toHaveLength(2);
    expect(circularRuns(mark([46, 1, 2]), 2)).toEqual([{ start: 45, len: 5 }]);
  });
  test("a run that covers the year with small gaps is the whole year", () => {
    const all = Array.from({ length: 48 }, (_, i) => i !== 10);
    expect(circularRuns(all, 2)).toEqual([{ start: 0, len: 48 }]);
  });
});

describe("shapeOf", () => {
  test("winter visitor: season wraps the year end", () => {
    const sm = smoothCircular(
      curve((w) => (inWeeks(w, 40, 12) ? 50 : 0)),
      R.smoothHalfWidth,
    );
    const s = shapeOf(sm, R);
    expect(s.main).toEqual({ arriveWeek: 40, peakWeek: s.peakWeek, departWeek: 12 });
    expect(inWeeks(s.peakWeek, 40, 12)).toBe(true);
    expect(s.flags).toContain("wraps_year_end");
    expect(s.flags).not.toContain("two_peaks");
  });
  test("half of the peak, not any presence, marks arrival", () => {
    // Trickle of 10% from week 10, the bulk (60%) from week 14 to 30
    const s = shapeOf(
      smoothCircular(
        curve((w) => (w >= 14 && w <= 30 ? 60 : w >= 10 && w <= 33 ? 10 : 0)),
        0,
      ),
      R,
    );
    expect(s.main?.arriveWeek).toBe(14);
    expect(s.main?.departWeek).toBe(30);
    expect(s.flags).toEqual([]);
  });
  test("passage: two seasons, the higher is the main one", () => {
    const s = shapeOf(
      smoothCircular(
        curve((w) => (w >= 14 && w <= 17 ? 40 : w >= 38 && w <= 42 ? 60 : 0)),
        0,
      ),
      R,
    );
    expect(s.main).toMatchObject({ arriveWeek: 38, departWeek: 42 });
    expect(s.second).toMatchObject({ arriveWeek: 14, departWeek: 17 });
    expect(s.flags).toContain("two_peaks");
  });
  test("present all year: no arrival", () => {
    const s = shapeOf(
      smoothCircular(
        curve((w) => 40 + (w % 5)),
        1,
      ),
      R,
    );
    expect(s.main).toBeNull();
    expect(s.flags).toEqual(["all_year", "year_round_base"]);
  });
  test("year_round_base when the trough stays high", () => {
    const s = shapeOf(
      smoothCircular(
        curve((w) => (inWeeks(w, 44, 8) ? 60 : 20)),
        0,
      ),
      R,
    );
    expect(s.main).toMatchObject({ arriveWeek: 44, departWeek: 8 });
    expect(s.flags).toEqual(["wraps_year_end", "year_round_base"]);
  });
});

describe("seasonYears and yearEdges", () => {
  test("a season-year frame starting mid-year keeps a winter whole", () => {
    const years = new Map<number, WeekCounts>();
    for (let y = 2016; y <= 2018; y++)
      years.set(
        y,
        curve((w) => (inWeeks(w, 40, 12) ? 50 : 0)),
      );
    const frames = seasonYears(years, [2016, 2018], 26, 0);
    expect(frames.map((f) => f.year)).toEqual([2016, 2017]); // 2018's frame runs past the window
    // In the frame, index 0 is week 27: arrival (week 40) at 13, departure (week 12) at 33
    const f = frames[0]?.counts as WeekCounts;
    expect(yearEdges(f, 13, 33, 7, 39, R)).toEqual({ arrive: 13, depart: 33 });
  });
  test("an edge that runs into the search limit, or thin weeks, can't be measured", () => {
    const c = curve((w) => (w >= 5 && w <= 20 ? 30 : 0));
    expect(yearEdges(c, 6, 18, 6, 25, R)).toBeNull(); // arrival lies before index 6
    const thin = curve((w) => (w >= 5 && w <= 20 ? 3 : 0), 5);
    expect(yearEdges(thin, 4, 19, 0, 30, R)).toBeNull();
  });
});

describe("regionPhenology", () => {
  const years = (shift: (y: number) => number, hits = 30, lists = 40) => {
    const m = new Map<number, WeekCounts>();
    for (let y = 2016; y <= 2025; y++) {
      const s = shift(y);
      m.set(
        y,
        curve((w) => (inWeeks(w, 40 + s, 10 + s) ? hits : 1), lists),
      );
    }
    return m;
  };
  test("steady years: arrival, departure, small spread, high confidence", () => {
    const r = regionPhenology({ scope: "IN-RJ-JP", years: years(() => 0) }, [2016, 2025], R);
    if ("reason" in r) throw new Error(r.reason);
    expect(r).toMatchObject({ arriveWeek: 40, departWeek: 10, arriveDoy: 295, departDoy: 73 });
    expect(r.arriveSdDays).toBe(0);
    expect(r.yearsUsed).toBe(9);
    expect(r.status).toBe("ok");
    expect(r.confidence).toBe("high");
  });
  test("years that move about widen the spread", () => {
    const r = regionPhenology(
      { scope: "IN-RJ-JP", years: years((y) => (y % 2 ? 2 : -2)) },
      [2016, 2025],
      R,
    );
    if ("reason" in r) throw new Error(r.reason);
    expect(r.arriveSdDays).toBeGreaterThan(10);
    expect(r.confidence).not.toBe("high");
  });
  test("too few outings or hits: a reason instead", () => {
    const twoYears = new Map([...years(() => 0, 2, 2)].slice(0, 2));
    const few = regionPhenology({ scope: "x", years: twoYears }, [2016, 2025], R);
    expect("reason" in few && few.reason).toContain("outings <");
    const rare = new Map<number, WeekCounts>([[2020, curve((w) => (w === 5 ? 3 : 0))]]);
    expect(regionPhenology({ scope: "x", years: rare }, [2016, 2025], R)).toEqual({
      reason: "3 outings with it < 50",
    });
  });
});

test("confidence from years and spread", () => {
  expect(confidenceOf(6, 7, R)).toBe("high");
  expect(confidenceOf(6, 15, R)).toBe("medium");
  expect(confidenceOf(2, null, R)).toBe("low");
  expect(confidenceOf(4, 30, R)).toBe("low");
});
