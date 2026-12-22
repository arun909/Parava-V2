import { describe, expect, test } from "bun:test";
import { bestOf, dayParts, grades, monthWords, vsAverage } from "./birding-times";

describe("best months and hours", () => {
  test("as a difference from the average; none when too few are known", () => {
    expect(vsAverage([12, 8, 10, 10, 10, 10, null])).toEqual([20, -20, 0, 0, 0, 0, null]);
    expect(vsAverage([12, 8, null, null, null, null])).toEqual(Array(6).fill(null));
    expect(vsAverage([])).toEqual([]);
  });
  test("graded against the average; no best when all are much the same", () => {
    const g = grades([20, 10, 9, null, -9, -10]);
    expect(g).toEqual(["best", "best", "good", null, "good", "low"]);
    expect(bestOf(g)).toEqual([0, 1]);
    expect(bestOf(grades([5, -5, 0]))).toEqual([]);
  });
  test("months in words, running on over the new year", () => {
    expect(monthWords([0, 2, 11])).toBe("December, January and March");
    expect(monthWords([0, 1, 10, 11])).toBe("November to February");
    expect(monthWords([11])).toBe("December");
    expect(monthWords([])).toBe("");
  });
  test("hours as parts of the day, to the end of the last one", () => {
    expect(dayParts([6, 7, 8, 16])).toEqual([
      { part: "Early morning", time: "6–9 am" },
      { part: "Late afternoon", time: "4–5 pm" },
    ]);
    expect(dayParts([10, 11])).toEqual([{ part: "Morning", time: "10 am–12 pm" }]);
  });
});
