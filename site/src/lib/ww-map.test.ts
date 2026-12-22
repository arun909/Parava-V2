import { describe, expect, test } from "bun:test";
import { cell25 } from "@parava/shared";
import {
  cellsGeoJson,
  hasRangeFor,
  movementGeoJson,
  rangeGeoJson,
  rangeSeasonsFor,
  zeroPoints,
} from "./ww-map";

const A = cell25(10.1, 76.6);
const B = cell25(28.6, 77.2);

describe("where map shapes", () => {
  test("cells: shown with their step, thin ones flagged", () => {
    const g = cellsGeoJson({
      shown: [
        { cell: A, lists: 100, det: 30, share: 0.3 },
        { cell: B, lists: 40, det: 0, share: 0 },
      ],
      thin: [cell25(20.1, 80.1)],
      thinDet: 0,
      lists: 140,
      det: 30,
    });
    expect(g.features.map((f) => [f.properties.step, f.properties.thin])).toEqual([
      [3, false],
      [-1, false],
      [-1, true],
    ]);
    // Only the square that was checked and had none gets a dot, in its middle
    expect(zeroPoints(g).features.map((f) => f.geometry.coordinates)).toEqual([[77.125, 28.625]]);
    const ring = g.features[0]?.geometry.coordinates[0]?.[0];
    expect(ring).toHaveLength(5);
    expect(ring?.[0]).toEqual([76.5, 10]);
  });

  test("ranges follow the season shown", () => {
    const file = {
      code: "x",
      version: 2023,
      resident: false,
      built: "",
      ranges: [
        { season: "breeding", coords: [] },
        { season: "nonbreeding", coords: [] },
      ],
    };
    expect(rangeGeoJson(file, "winter").features.map((f) => f.properties.season)).toEqual([
      "nonbreeding",
    ]);
    expect(rangeGeoJson(file, "all").features).toHaveLength(2);
    expect(rangeGeoJson(null, "all").features).toHaveLength(0);
    expect(rangeSeasonsFor("monsoon")).toEqual(["breeding", "resident"]);
    expect(hasRangeFor({ model: true, resident: false, seasons: ["breeding"] }, "winter")).toBe(
      false,
    );
    expect(hasRangeFor({ model: true, resident: true, seasons: ["resident"] }, "winter")).toBe(
      true,
    );
  });

  test("movement line only when the sightings show a movement; closes the year", () => {
    const months = Array.from(
      { length: 12 },
      (_, i) => [77, 10 + i, 50] as [number, number, number],
    );
    const g = movementGeoJson({ ok: true, reason: null, shiftKm: 900, months });
    expect(g.points.features).toHaveLength(12);
    expect(g.line.features[0]?.geometry.coordinates).toHaveLength(13);
    expect(movementGeoJson({ ok: false, reason: "x", shiftKm: 10, months }).line.features).toEqual(
      [],
    );
    expect(movementGeoJson(null).points.features).toEqual([]);
  });
});
