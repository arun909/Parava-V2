import { describe, expect, test } from "bun:test";
import { EBD_ERAS, EBD_TIERS, ebdEra, ebdTier } from "./ebd.ts";

describe("ebdEra", () => {
  test("splits the years at 2014 and 2020", () => {
    expect([2000, 2013, 2014, 2019, 2020, 2026].map(ebdEra)).toEqual([
      "sparse",
      "sparse",
      "growing",
      "growing",
      "dense",
      "dense",
    ]);
  });

  test("puts years before the first era in it", () => {
    expect(ebdEra(1990)).toBe("sparse");
  });

  test("eras are in order", () => {
    const from = EBD_ERAS.map((e) => e.from);
    expect(from).toEqual([...from].sort((a, b) => a - b));
  });
});

describe("ebdTier", () => {
  test("A from 1,000 records, B from 100, C from 1, none below", () => {
    expect([5000, 1000, 999, 100, 99, 1, 0].map(ebdTier)).toEqual([
      "A",
      "A",
      "B",
      "B",
      "C",
      "C",
      "none",
    ]);
  });

  test("tiers are highest first", () => {
    const min = EBD_TIERS.map((t) => t.min);
    expect(min).toEqual([...min].sort((a, b) => b - a));
  });
});
