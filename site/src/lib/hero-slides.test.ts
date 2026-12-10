import { describe, expect, test } from "bun:test";
import type { RecentFile } from "@parava/shared";
import { inRing, isVisitor, levelOf, ranked, tallyVisitors } from "./hero-slides.ts";

const status: Record<string, string> = {
  blrwar1: "winter-migrant",
  bahgoo: "winter-migrant",
  indpit1: "summer-migrant-and-passage-migrant",
  blakit1: "resident-and-winter-migrant",
  houcro1: "resident",
  gone: "winter-migrant-extirpated",
};

const file: RecentFile = {
  region: "IN-KL",
  fetchedAt: "2026-11-22T08:55:39.454Z",
  back: 30,
  locs: [
    ["L1", "Kole", 10.5, 76.1, "IN-KL-TS"],
    ["L2", null, 9.9, 76.3, "IN-KL-ER"],
  ],
  rows: [
    ["blrwar1", 0, "2026-11-21 07:00", 2, "S1", 0],
    ["blrwar1", 1, "2026-11-20 07:00", 1, "S2", 0],
    ["bahgoo", 0, "2026-11-01 07:00", 40, "S3", 0], // too old for a 7-day window
    ["blakit1", 0, "2026-11-21 07:00", 3, "S1", 0], // resident with a migrant part
    ["houcro1", 1, "2026-11-21 07:00", 9, "S2", 0],
    ["gone", 1, "2026-11-21 07:00", 1, "S2", 0],
  ],
};

describe("isVisitor", () => {
  test("seasonal and passage migrants only", () => {
    expect(isVisitor("winter-migrant")).toBe(true);
    expect(isVisitor("summer-migrant-and-passage-migrant")).toBe(true);
    expect(isVisitor("resident-and-winter-migrant")).toBe(false);
    expect(isVisitor("within-india-migrant")).toBe(false);
    expect(isVisitor("winter-migrant-extirpated")).toBe(false);
    expect(isVisitor(null)).toBe(false);
  });
});

// Places by latitude: north of 10° is one district, south of it another.
const districtOf = (lat: number) => (lat > 10 ? "N" : "S");

describe("tallyVisitors", () => {
  test("counts visitors per district and districts per species within the window", () => {
    const t = tallyVisitors([file], (c) => status[c], 7, districtOf);
    expect(ranked(t.byDistrict)).toEqual([
      ["N", 1],
      ["S", 1],
    ]);
    expect(ranked(t.bySpecies)).toEqual([["blrwar1", 2]]);
  });

  test("a longer window takes in older reports", () => {
    const t = tallyVisitors([file], (c) => status[c], 30, districtOf);
    expect(t.byDistrict.get("N")).toEqual(new Set(["blrwar1", "bahgoo"]));
  });

  test("reports outside every district are left out", () => {
    const t = tallyVisitors(
      [file],
      (c) => status[c],
      7,
      () => null,
    );
    expect(t.byDistrict.size).toBe(0);
  });
});

test("inRing: inside and outside a square", () => {
  const sq: [number, number][] = [
    [0, 0],
    [2, 0],
    [2, 2],
    [0, 2],
    [0, 0],
  ];
  expect(inRing(sq, 1, 1)).toBe(true);
  expect(inRing(sq, 3, 1)).toBe(false);
});

test("levelOf steps", () => {
  expect([0, 1, 9, 10, 24, 25, 44, 45, 90].map(levelOf)).toEqual([0, 1, 1, 2, 2, 3, 3, 4, 4]);
});
