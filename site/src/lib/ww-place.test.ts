import { expect, test } from "bun:test";
import type { MultiPolygonCoords } from "@parava/shared";
import { cell25 } from "@parava/shared";
import { type AreaFile, placeOf, sharesIn, squaresIn } from "./ww-place";

const box = (w: number, s: number, e: number, n: number): MultiPolygonCoords => [
  [
    [
      [w, s],
      [e, s],
      [e, n],
      [w, n],
      [w, s],
    ],
  ],
];
const file: AreaFile = {
  state: box(76, 10, 77, 11),
  around: box(77, 10, 77.4, 11),
  districts: { "IN-X-A": box(76, 10, 76.4, 11), "IN-X-B": box(76.4, 10, 77, 11) },
};

test("a state, a district, and a district with no shape", () => {
  expect(placeOf(file, "").bounds).toEqual([
    [76, 10],
    [77, 11],
  ]);
  expect(placeOf(file, "").districts).toHaveLength(2);
  const d = placeOf(file, "IN-X-A");
  expect(d.bounds[1]).toEqual([76.4, 11]);
  expect(d.mask).toHaveLength(2); // the next state and the other district
  const none = placeOf(file, "IN-X-C");
  expect(none.noShape).toBe(true);
  expect(none.rings).toEqual(placeOf(file, "").rings);
});

test("squares: those touching the place, marked in the part that is in it", () => {
  const within = cell25(10.1, 76.1);
  const across = cell25(10.1, 76.3); // 76.25-76.5, cut at 76.4
  const beyond = cell25(10.1, 76.6);
  const squares = squaresIn(placeOf(file, "IN-X-A").rings, [within, across, beyond]);
  expect([...squares.keys()]).toEqual([within, across]);
  expect(squares.get(across)?.[0]).toBeLessThan(76.4);
  const shares = { shown: [], thin: [within, beyond], thinDet: 0, lists: 0, det: 0 };
  expect(sharesIn(shares, squares).thin).toEqual([within]);
});

test("squares: a place too small for the test points still has its square", () => {
  const cell = cell25(10.1, 76.1);
  const squares = squaresIn(box(76.101, 10.101, 76.102, 10.102).flat(), [cell]);
  expect(squares.has(cell)).toBe(true);
});
