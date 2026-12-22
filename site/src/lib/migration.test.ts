import { describe, expect, test } from "bun:test";
import { migrantKind } from "@parava/shared";
import { inMultiPolygon, isMoving, monthRuns, nearMultiPolygon, packSeason } from "./migration.ts";

describe("migrantKind", () => {
  test("first migratory part decides the kind", () => {
    expect(migrantKind("winter-migrant")).toEqual({ kind: "winter", note: null });
    expect(migrantKind("passage-migrant")).toEqual({ kind: "passage", note: null });
    expect(migrantKind("summer-migrant")).toEqual({ kind: "summer", note: null });
    expect(migrantKind("within-india-migrant")).toEqual({ kind: "within", note: null });
  });

  test("the rest of the status becomes a note", () => {
    expect(migrantKind("winter-migrant-and-localized-summer-migrant")).toEqual({
      kind: "winter",
      note: "Some breed in India",
    });
    expect(migrantKind("within-india-migrant-and-winter-migrant")).toEqual({
      kind: "within",
      note: "More arrive in winter",
    });
    expect(migrantKind("resident-and-winter-migrant")).toEqual({
      kind: "winter",
      note: "Also resident",
    });
  });

  test("residents and local movers are not migrants here", () => {
    expect(migrantKind("resident")).toBeNull();
    expect(migrantKind("resident-and-altitudinal-migrant")).toBeNull();
    expect(migrantKind("local-migrant")).toBeNull();
    expect(migrantKind("resident-extirpated")).toBeNull();
    expect(migrantKind(null)).toBeNull();
  });
});

describe("seasons", () => {
  test("packed with the second season; none for a bird there all year", () => {
    const one = { arriveWeek: 40, departWeek: 12, second: null, confidence: "high" } as const;
    expect(packSeason(one)).toEqual([0, 40, 12]);
    const second = { arriveWeek: 14, peakWeek: 15, departWeek: 17 };
    expect(packSeason({ ...one, second, confidence: "low" })).toEqual([1, 40, 12, 14, 17]);
    expect(packSeason({ ...one, arriveWeek: null })).toBeNull();
  });

  test("moving: within a week, round the year end, either season", () => {
    expect(isMoving([0, 40, 12], "arriving", 41)).toBe(true);
    expect(isMoving([0, 40, 12], "arriving", 42)).toBe(false);
    expect(isMoving([0, 40, 12], "leaving", 11)).toBe(true);
    expect(isMoving([0, 1, 12], "arriving", 48)).toBe(true);
    expect(isMoving([0, 40, 44, 14, 17], "leaving", 17)).toBe(true);
    expect(isMoving(undefined, "arriving", 40)).toBe(false);
  });
});

describe("monthRuns", () => {
  const months = (...ms: number[]) => Array.from({ length: 12 }, (_, i) => ms.includes(i + 1));

  test("a run over the year end stays whole", () => {
    expect(monthRuns(months(11, 12, 1, 2, 3))).toBe("Nov–Mar");
  });
  test("single months and several runs", () => {
    expect(monthRuns(months(11))).toBe("Nov");
    expect(monthRuns(months(3, 10, 11))).toBe("Mar, Oct–Nov");
  });
  test("all and none", () => {
    expect(monthRuns(months(1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12))).toBe("all year");
    expect(monthRuns(months())).toBe("");
  });
});

describe("inMultiPolygon", () => {
  const square = [
    [
      [
        [0, 0],
        [10, 0],
        [10, 10],
        [0, 10],
        [0, 0],
      ],
    ],
  ];
  test("inside and outside", () => {
    expect(inMultiPolygon(5, 5, square)).toBe(true);
    expect(inMultiPolygon(15, 5, square)).toBe(false);
  });
  test("near: inside, or within the distance of the outline", () => {
    expect(nearMultiPolygon(5, 5, square, 100)).toBe(true);
    expect(nearMultiPolygon(10.5, 5, square, 100)).toBe(true); // ~55 km east of the edge
    expect(nearMultiPolygon(15, 5, square, 100)).toBe(false);
  });
});
