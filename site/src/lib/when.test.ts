import { describe, expect, test } from "bun:test";
import type { BinShare, DmDistrictFile } from "@parava/shared";
import {
  bestMonths,
  districtBins,
  monthWords,
  movementWords,
  nowWords,
  oddsWords,
} from "./when.ts";

const bins = (...shares: (number | null)[]): BinShare[] =>
  shares.map((share) => ({ lists: 100, det: 0, share, status: share === null ? "thin" : "ok" }));

test("oddsWords", () => {
  expect(oddsWords(0.17)).toEqual(["Seen on", "1 in 6"]);
  expect(oddsWords(0.0213)).toEqual(["Seen on", "1 in 45"]);
  expect(oddsWords(0.62)).toEqual(["Seen on", "6 in 10"]);
  expect(oddsWords(0.0004)).toEqual(["Fewer than", "1 in 1,000"]);
});

test("months against the bird's best", () => {
  const b = bins(0.2, 0.16, 0.06, 0.01, 0, null, 0, 0, 0, 0, 0.02, 0.18);
  expect(bestMonths(b)).toBe("Dec–Feb");
  expect([0, 2, 3, 4, 5].map((m) => monthWords(b, m))).toEqual([
    "One of its best months",
    "A fair month for it",
    "A poor month for it",
    "Not reported in this month",
    null,
  ]);
  expect(bestMonths(bins(...new Array(12).fill(0.1)))).toBe("Much the same all year");
});

test("nowWords: in season across the year end, between seasons, all year", () => {
  const winter = { arriveWeek: 37, peakWeek: 4, departWeek: 12 };
  const spring = { arriveWeek: 14, peakWeek: 15, departWeek: 18 };
  expect(nowWords([winter], 47)).toBe("In season now, usually until 22–31 Mar");
  expect(nowWords([winter], 20)).toBe("Out of season now, expected around 1–7 Oct");
  expect(nowWords([winter, spring], 13)).toBe("Out of season now, expected around 8–14 Apr");
  expect(nowWords([], 1)).toBe("Here all year");
});

test("movementWords", () => {
  expect(movementWords("winter-migrant")).toBe("Winter visitor");
  expect(movementWords("resident-and-winter-migrant")).toBe("Winter visitor. Also resident");
  expect(movementWords("resident")).toBe("Resident: lives here all year");
  expect(movementWords(null)).toBe("Not known whether it migrates");
});

describe("districtBins", () => {
  const file = {
    months: [
      { month: 1, nLists: 50, limited: false },
      { month: 2, nLists: null, limited: false },
      { month: 3, nLists: 12, limited: true },
    ],
    species: [{ taxonId: "pv1", local: "visitor", best: [1], share: [0.1, null, null] }],
  } as unknown as DmDistrictFile;
  test("thin and hidden months are told apart", () => {
    expect(districtBins(file, "pv1")?.bins.map((b) => b.status)).toEqual(["ok", "thin", "hidden"]);
    expect(districtBins(file, "pv2")).toBeNull();
  });
});
