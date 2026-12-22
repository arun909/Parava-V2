import { describe, expect, test } from "bun:test";
import { arrivalsOf, seasonMonths } from "./arrival.ts";

const region = (scope: string, kind: string, over = {}) => ({
  scope,
  kind,
  arriveWeek: 38,
  peakWeek: 1,
  departWeek: 14,
  second: null,
  arriveSdDays: 6,
  departSdDays: 9,
  confidence: "high",
  ...over,
});
const trend = (scope: string, direction: string, daysPerDecade: number, over = {}) => ({
  scope,
  kind: "state",
  season: "main",
  status: "ok",
  direction,
  daysPerDecade,
  ...over,
});
const ok = (result: unknown) => ({ status: "ok" as const, result });

test("seasonMonths: across the year end, part months and two seasons", () => {
  const months = (...s: [number, number][]) =>
    seasonMonths(
      s.map(([arriveWeek, departWeek]) => ({ arriveWeek, peakWeek: arriveWeek, departWeek })),
    ).flatMap((on, i) => (on ? [i + 1] : []));
  // From the last week of October (too little of it) to the second of March
  expect(months([40, 10])).toEqual([1, 2, 3, 11, 12]);
  expect(months([13, 20], [41, 44])).toEqual([4, 5, 11]);
  expect(months()).toEqual([]);
});

describe("arrivalsOf", () => {
  test("null without a phenology result", () => {
    expect(arrivalsOf(undefined)).toBeNull();
    expect(arrivalsOf({ phenology: { status: "not_applicable" } })).toBeNull();
  });

  test("India and states only, with second seasons, all-year places and rough dates", () => {
    const second = { arriveWeek: 20, peakWeek: 21, departWeek: 22 };
    const a = arrivalsOf({
      phenology: ok({
        regions: [
          region("IN", "national", { second }),
          region("IN-KL", "state", { confidence: "low" }),
          region("IN-TN", "state", { arriveWeek: null, departWeek: null, confidence: "low" }),
          region("lat-09-12", "band"),
        ],
      }),
    });
    expect(Object.keys(a ?? {})).toEqual(["IN", "IN-KL", "IN-TN"]);
    expect(a?.IN?.seasons[1]).toEqual(second);
    expect(a?.["IN-KL"]?.confidence).toBe("low");
    expect(a?.["IN-KL"]?.arriveDays).toBe(6);
    expect(a?.["IN-TN"]?.seasons).toEqual([]);
    expect(a?.["IN-TN"]?.shift).toBeNull();
  });

  test("a shift is told only when clear and on enough years", () => {
    const a = arrivalsOf({
      phenology: ok({
        regions: ["IN", "IN-KL", "IN-TN", "IN-GA"].map((s) =>
          region(s, s === "IN" ? "national" : "state"),
        ),
      }),
      arrival_shift: ok({
        regions: [
          trend("IN-KL", "earlier", -6.4),
          trend("IN-TN", "no_clear_change", 1),
          trend("IN-GA", "later", 9, { status: "limited" }),
        ],
      }),
    });
    expect(a?.["IN-KL"]?.shift).toBe("About 6 days earlier each decade");
    expect(a?.["IN-TN"]?.shift).toBe("No clear change");
    expect(a?.["IN-GA"]?.shift).toBeNull();
    expect(a?.IN?.shift).toBe("Earlier in 1 of 2 states measured");
  });
});
