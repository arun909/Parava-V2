import { expect, test } from "bun:test";
import { forward, inverse } from "./equal-earth.ts";

test("forward then inverse gives the point back", () => {
  for (const [lon, lat] of [
    [0, 0],
    [77, 28],
    [-120, -45],
    [179, 80],
    [30, -23],
  ] as const) {
    const [x, y] = forward(lon, lat);
    const back = inverse(x, y) as [number, number];
    expect(back[0]).toBeCloseTo(lon, 6);
    expect(back[1]).toBeCloseTo(lat, 6);
  }
});

test("the world's edge at the equator is where S&T's 27 km grid ends (±17,226 km, half a cell inside)", () => {
  const [x] = forward(180, 0);
  expect(Math.abs(x - 17_226_000)).toBeLessThan(27_000);
});

test("outside the projected world: null", () => {
  expect(inverse(17_300_000, 0)).toBeNull();
});
