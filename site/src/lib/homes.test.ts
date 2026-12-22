/// <reference types="bun" />
import { expect, test } from "bun:test";
import type { PathFile, RangeSeasonResult } from "@parava/shared";
import { homesOf, rangesFrame } from "./homes";

const square = [
  [
    [
      [70, 10],
      [71, 10],
      [71, 11],
      [70, 10],
    ],
  ],
];
const season = (name: string, start: string, end: string) => ({
  season: name,
  start,
  end,
  pass: true,
  quality: 2,
});
const file = {
  weeks: [
    ["01-04", 77, 10],
    ["06-01", 77, 20],
  ],
  seasons: [
    season("breeding", "05-24", "07-26"),
    season("nonbreeding", "10-25", "03-15"),
    season("prebreeding_migration", "03-22", "05-17"),
  ],
  ranges: [
    { season: "nonbreeding", coords: square },
    { season: "breeding", coords: square },
  ],
  india: [{ season: "breeding", share: 0.98, peak: null, peakShare: null }],
  trust: { ok: true, reason: null },
} as unknown as PathFile;
const sightings = {
  overlap: 0.08,
  distinct: true,
  winter: { freq: 0.01, nBreeding: 0 },
  summer: { freq: 0.02, nBreeding: 654 },
  cells: { winter: [["g25_400_1000", 50, 2, 0]], summer: [["g25_401_1000", 50, 0, 0]] },
} as unknown as RangeSeasonResult;

test("modelled: both grounds, breeding first, then the route", () => {
  const h = homesOf(file, sightings, null);
  expect(h?.rows.map((r) => r.part)).toEqual(["breeding", "nonbreeding", "route"]);
  expect(h?.rows[0]?.when).toBe("24 May – 26 Jul");
  expect(h?.rows[0]?.notes).toEqual([
    "98% of the world's birds are in India then",
    "Signs of breeding in India on 654 bird trips",
  ]);
  expect(h?.rows[1]?.notes).toEqual(["Hardly any are in India then"]);
  expect(h?.rows[2]?.when).toBe("About 1,100 km");
  expect(h?.rows[2]?.notes[0]).toBe("To breed: 22 Mar – 17 May");
  expect(h?.overlap).toContain("mostly different (8% overlap)");
});

test("a path that can't be trusted: no route, and why", () => {
  const h = homesOf({ ...file, trust: { ok: false, reason: "Two areas." } }, null, null);
  expect(h?.rows.map((r) => r.part)).toEqual(["breeding", "nonbreeding"]);
  expect(h?.noRoute).toBe("Two areas.");
});

test("not modelled: sightings in India, only squares with the bird", () => {
  const h = homesOf(null, sightings, "Not modelled.");
  expect(h?.source).toBe("sightings");
  expect(h?.ranges.map((r) => r.coords.length)).toEqual([0, 1]);
  expect(h?.noRoute).toBe("Not modelled.");
  expect(rangesFrame(h?.ranges ?? [])).toEqual([
    [70, 10],
    [70.25, 10.25],
  ]);
  expect(homesOf(null, null, null)).toBeNull();
  expect(rangesFrame([])).toBeNull();
});
