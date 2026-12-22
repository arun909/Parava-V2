import { expect, test } from "bun:test";
import { inLangScript } from "./names.ts";

test("accepts names in their language's script", () => {
  expect(inLangScript("नवरंग", "hi")).toBe(true);
  expect(inLangScript("காவி மைனா", "ta")).toBe(true);
  expect(inLangScript("കാവി", "ml")).toBe(true);
  expect(inLangScript("পাহাড়ি তিতির", "bn")).toBe(true);
  expect(inLangScript("পাহাড়ি তিতির", "as")).toBe(true);
  expect(inLangScript("ಹಳದಿ-ಕೊಕ್ಕು", "kn")).toBe(true);
});

test("rejects English, transliterations, other scripts and empty names", () => {
  expect(inLangScript("Hill Partridge", "hi")).toBe(false);
  expect(inLangScript("navrang", "hi")).toBe(false);
  expect(inLangScript("नवरंग", "ta")).toBe(false);
  expect(inLangScript("नवरंग Pitta", "hi")).toBe(false);
  expect(inLangScript(" - ", "hi")).toBe(false);
  expect(inLangScript("नवरंग", "xx")).toBe(false);
});
