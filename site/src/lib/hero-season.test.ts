import { expect, test } from "bun:test";
import { seasonMonths } from "./hero-season";

const list = (f: boolean[]) => f.flatMap((here, i) => (here ? [i + 1] : []));

test("a winter season runs over the new year", () => {
  expect(list(seasonMonths([{ arriveWeek: 44, departWeek: 6 }]))).toEqual([1, 2, 11, 12]);
});
test("two seasons are joined", () => {
  expect(
    list(
      seasonMonths([
        { arriveWeek: 9, departWeek: 12 },
        { arriveWeek: 37, departWeek: 41 },
      ]),
    ),
  ).toEqual([3, 10, 11]);
});
