import { expect, test } from "bun:test";
import { dayWords, northWords } from "./glance";

test("dayWords", () => {
  expect(dayWords(1)).toBe("1 Jan");
  expect(dayWords(265)).toBe("22 Sep");
});

test("northWords rounds to 50 km and names the direction", () => {
  expect(northWords(22.62, 32.04)).toBe("1,050 km north");
  expect(northWords(30, 20)).toBe("1,100 km south");
});
