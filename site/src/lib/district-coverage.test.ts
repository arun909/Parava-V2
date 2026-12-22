import { expect, test } from "bun:test";
import type { DmMonth } from "@parava/shared";
import { districtCoverage } from "./district-coverage";

const year = (lists: (number | null)[]) => ({
  years: [2016, 2025] as [number, number],
  months: lists.map(
    (nLists, i): DmMonth => ({
      month: i + 1,
      nLists,
      nSpecies: null,
      nResident: null,
      nVisitor: null,
      visitorShare: null,
      limited: false,
    }),
  ),
});
const band = (lists: (number | null)[], season: string) =>
  districtCoverage(year(lists)).find((c) => c.season === season);

test("bands follow outings per month per year", () => {
  expect(band(Array(12).fill(100), "year")?.band).toBe("good");
  expect(band(Array(12).fill(99), "year")?.band).toBe("fair");
  expect(band(Array(12).fill(10), "year")?.band).toBe("fair");
});

test("uncounted months make a season thin, never 'none'", () => {
  const lists = Array(12).fill(50);
  for (const m of [6, 7, 8, 9]) lists[m - 1] = null;
  expect(band(lists, "monsoon")).toMatchObject({ band: "thin", outings: 0, uncounted: 4 });
  expect(band(lists, "winter")?.band).toBe("fair");
});
