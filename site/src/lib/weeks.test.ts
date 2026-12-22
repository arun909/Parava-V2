import { expect, test } from "bun:test";
import { weekDates, weekRuns } from "./weeks";

test("weeks as dates", () => {
  expect(weekDates(40)).toBe("22–31 Oct");
  expect(weekDates(8)).toBe("22–28 Feb");
  expect(weekDates(4, 6)).toBe("22 Jan–14 Feb");
  expect(weekDates(37, 39)).toBe("1–21 Oct");
});

test("runs of consecutive weeks", () => {
  expect(weekRuns([4, 5, 6, 9])).toEqual([
    [4, 6],
    [9, 9],
  ]);
  expect(weekRuns([])).toEqual([]);
});
