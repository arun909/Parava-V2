import { describe, expect, test } from "bun:test";
import { tilesFor } from "./gbif-map.ts";

describe("tilesFor", () => {
  test("India and Central Asia need the two north-eastern tiles", () => {
    expect(tilesFor([45, -5, 125, 75])).toEqual([
      [2, 0],
      [2, 1],
      [3, 0],
      [3, 1],
    ]);
  });

  test("a window inside one tile needs only that tile", () => {
    expect(tilesFor([60, 0.5, 89, 40])).toEqual([[2, 0]]);
  });

  test("tile edges don't pull in neighbours", () => {
    expect(tilesFor([0, 0, 90, 90])).toEqual([[2, 0]]);
  });
});
