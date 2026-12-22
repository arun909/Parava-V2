import { describe, expect, test } from "bun:test";
import { type Bins, bin, centre } from "./centre.ts";

const WORLD: [number, number, number, number] = [-180, -90, 180, 90];
const bins = (entries: [number, number, number][]): Bins =>
  new Map(entries.map(([lon, lat, n]) => [bin(lon, lat), n]));

describe("centre", () => {
  test("one square is its own centre", () => {
    const c = centre(bins([[80, 20, 10]]), bins([[80, 20, 1000]]), WORLD);
    expect(c?.lon).toBeCloseTo(80, 6);
    expect(c?.lat).toBeCloseTo(20, 6);
    expect(c?.nBins).toBe(1);
  });

  test("two equal squares on the equator meet halfway", () => {
    const sp = bins([
      [70, 0, 10],
      [90, 0, 10],
    ]);
    const c = centre(
      sp,
      bins([
        [70, 0, 100],
        [90, 0, 100],
      ]),
      WORLD,
    );
    expect(c?.lon).toBeCloseTo(80, 6);
    expect(c?.lat).toBeCloseTo(0, 6);
  });

  test("heavy birding pulls less than it would on raw counts", () => {
    // Same share of lists in both squares, but the western one is birded 100 times more
    const sp = bins([
      [70, 0, 1000],
      [90, 0, 10],
    ]);
    const effort = bins([
      [70, 0, 100_000],
      [90, 0, 1_000],
    ]);
    const c = centre(sp, effort, WORLD);
    // Raw counts would put it at about 70.2; sqrt weighting gives 10:1 instead of 100:1
    expect(c?.lon).toBeGreaterThan(71);
    expect(c?.lon).toBeLessThan(73);
  });

  test("squares with too little birding are skipped but still counted as records", () => {
    const c = centre(
      bins([
        [80, 20, 5],
        [100, 40, 3],
      ]),
      bins([
        [80, 20, 500],
        [100, 40, 10],
      ]),
      WORLD,
    );
    expect(c?.lon).toBeCloseTo(80, 6);
    expect(c?.nRecords).toBe(8);
    expect(c?.nBins).toBe(1);
  });

  test("records outside the window are ignored", () => {
    const sp = bins([
      [10, 50, 1000], // Europe
      [80, 20, 10],
    ]);
    const c = centre(
      sp,
      bins([
        [10, 50, 1000],
        [80, 20, 1000],
      ]),
      [45, -5, 125, 75],
    );
    expect(c?.lon).toBeCloseTo(80, 6);
    expect(c?.nRecords).toBe(10);
  });

  test("nothing qualifying gives null", () => {
    expect(centre(bins([]), bins([]), WORLD)).toBeNull();
    expect(centre(bins([[80, 20, 5]]), bins([]), WORLD)).toBeNull();
  });
});
