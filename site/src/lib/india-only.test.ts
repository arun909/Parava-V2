import { describe, expect, test } from "bun:test";
import { insideTest, outlineInIndia } from "./india-only";

const box = (w: number, s: number, e: number, n: number) => [
  [w, s],
  [e, s],
  [e, n],
  [w, n],
  [w, s],
];
const INDIA = [box(70, 10, 80, 20)];

describe("India-only map", () => {
  test("inside: in a ring, not in its hole", () => {
    const inside = insideTest([box(0, 0, 10, 10), box(4, 4, 6, 6)]);
    expect([inside(1, 1), inside(5, 5), inside(11, 5)]).toEqual([true, false, false]);
  });

  test("a range inside India keeps its whole outline", () => {
    expect(outlineInIndia([[box(72, 12, 75, 15)]], INDIA)).toEqual([box(72, 12, 75, 15)]);
  });

  test("a range across the border is cut there and follows it", () => {
    const pts = outlineInIndia([[box(75, 12, 90, 15)]], INDIA).flat() as [number, number][];
    expect(Math.max(...pts.map((p) => p[0]))).toBeCloseTo(80, 2);
    // Both cuts, at the border
    for (const y of [12, 15]) {
      expect(pts.some((p) => Math.abs(p[0] - 80) < 0.01 && Math.abs(p[1] - y) < 0.01)).toBe(true);
    }
  });

  test("a range that covers India is India's outline; one elsewhere is nothing", () => {
    expect(outlineInIndia([[box(60, 0, 90, 30)]], INDIA)).toEqual(INDIA);
    expect(outlineInIndia([[box(100, 0, 110, 5)]], INDIA)).toEqual([]);
  });
});
