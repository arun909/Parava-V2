import { expect, test } from "bun:test";
import {
  bestMonth,
  chance,
  monthShares,
  odds,
  statesWords,
  stayWords,
  trendWords,
  weightWords,
} from "./find-me";

const flat = (n: number) => new Array(48).fill(n);

test("monthly shares are out of that month's outings", () => {
  const outings = flat(10);
  outings.fill(1000, 0, 4);
  outings.fill(0, 4, 8);
  const shares = monthShares(flat(5), outings);
  expect(shares[0]).toBe(0.005);
  expect(shares[1]).toBeNull();
  expect(shares[11]).toBe(0.5);
});

test("odds and the word for them", () => {
  expect(odds(0.0834)).toBe("1 in 12");
  expect(odds(0.7)).toBe("7 in 10");
  expect(odds(0.98)).toBe("9 in 10");
  expect(chance(0.25)).toEqual({ word: "Easy", detail: "1 in 4 bird trips" });
  expect(chance(0.0001).word).toBe("Very hard");
  expect(chance(0).word).toBe("Not seen");
  expect(chance(null).word).toBe("Secret");
});

test("best month", () => {
  const s: (number | null)[] = new Array(12).fill(0.1);
  expect(bestMonth(s)).toBe("Any month");
  s[0] = 0.2;
  expect(bestMonth(s)).toBe("January");
  s[5] = null;
  expect(bestMonth(s)).toBe("January");
  expect(bestMonth(new Array(12).fill(0))).toBeNull();
});

test("weight against a sparrow", () => {
  expect(weightWords(17.9, 26.5)).toBe("18 g, lighter than a sparrow");
  expect(weightWords(38, 26.5)).toBe("38 g, heavier than a sparrow");
  expect(weightWords(7200, 26.5)).toBe("7.2 kg, same as 270 sparrows");
});

test("when a migrant is here", () => {
  expect(stayWords(37, 10)).toBe("Early Oct to mid Mar");
  expect(stayWords(12, 48)).toBe("Late Mar to late Dec");
  expect(stayWords(null, 10)).toBeNull();
});

test("states", () => {
  expect(statesWords(["Kerala"], 37)).toBe("Kerala");
  expect(statesWords(["Kerala", "Goa"], 37)).toBe("2 states and UTs");
  expect(statesWords(["Kerala", "Goa"], 2)).toBe("Every state");
  expect(statesWords([], 37)).toBeNull();
});

test("trends: lately first, then long term, nothing when neither is known", () => {
  expect(trendWords("inconclusive", "decline")).toBe("▼ Going down");
  expect(trendWords("increase", "insufficient")).toBe("▲ Bigger than before 2000");
  expect(trendWords("insufficient", "inconclusive")).toBeNull();
  expect(trendWords(null, null)).toBeNull();
});
