import { describe, expect, test } from "bun:test";
import { boundsOf, coarse, type DistrictShape, districtAt } from "./district-shapes";

const box = (w: number, s: number, e: number, n: number) => [
  [
    [w, s],
    [e, s],
    [e, n],
    [w, n],
    [w, s],
  ],
];
const shapes = [
  { code: "A", name: "Bilaspur", state: "Himachal Pradesh", n: 200, area: [box(76, 31, 77, 32)] },
  { code: "B", name: "Bilaspur", state: "Chhattisgarh", n: 150, area: [box(81, 21, 83, 23)] },
  { code: "C", name: "New one", state: "Kerala", n: 0, area: null },
] as unknown as DistrictShape[];

describe("district shapes", () => {
  test("the district a location is in", () => {
    expect(districtAt(shapes, 82, 22)?.code).toBe("B");
    expect(districtAt(shapes, 0, 51)).toBeNull();
  });
  test("rounding drops repeats and rings too small to see", () => {
    const tiny = box(76.001, 31.001, 76.002, 31.002);
    const out = coarse([box(76.001, 31, 77, 32), tiny] as never);
    expect(out).toHaveLength(1);
    expect(boundsOf(out)).toEqual([76, 31, 77, 32]);
  });
});
