/// <reference types="bun" />
import { describe, expect, test } from "bun:test";
import type { RoutePoint, Sighting } from "@parava/shared";
import {
  DEFAULT_QUERY,
  escapeHtml,
  filterSightings,
  formatLatLon,
  formatQuery,
  greatCircle,
  groupByLocation,
  locationsGeoJson,
  parseQuery,
  recentFileFor,
  routeLegs,
  routePointsGeoJson,
} from "./map-data.ts";

const s = (over: Partial<Sighting>): Sighting => ({
  code: "indpit1",
  subId: "S1",
  at: "2026-11-20 07:15",
  n: 1,
  locId: "L1",
  locName: "Thattekad",
  lat: 10.1,
  lon: 76.7,
  district: "IN-KL-ER",
  notable: false,
  unconfirmed: false,
  ...over,
});

describe("URL state", () => {
  test("round-trips and leaves defaults out", () => {
    const q = { layer: "hotspots" as const, state: "IN-KL", species: "indpit1", days: 7 };
    expect(formatQuery(q)).toBe("?layer=hotspots&state=IN-KL&species=indpit1&days=7");
    expect(parseQuery(formatQuery(q))).toEqual(q);
    expect(formatQuery(DEFAULT_QUERY)).toBe("");
  });

  test("ignores values it doesn't understand", () => {
    expect(parseQuery("?layer=x&state=kerala&species=<b>&days=5")).toEqual(DEFAULT_QUERY);
  });
});

test("picks the species file, then the state file, then notable reports", () => {
  expect(recentFileFor({ ...DEFAULT_QUERY, species: "indpit1", state: "IN-KL" })).toBe(
    "recent/species/indpit1.json",
  );
  expect(recentFileFor({ ...DEFAULT_QUERY, state: "IN-KL" })).toBe("recent/IN-KL.json");
  expect(recentFileFor(DEFAULT_QUERY)).toBe("recent/notable.json");
});

test("filters by age, species and state", () => {
  const now = new Date(2026, 10, 22, 12, 0);
  const list = [
    s({ subId: "a", at: "2026-11-21" }),
    s({ subId: "b", at: "2026-11-01" }),
    s({ subId: "c", at: "2026-11-21", code: "grehor1" }),
    s({ subId: "d", at: "2026-11-21", district: "IN-KA-BL" }),
  ];
  const q = { ...DEFAULT_QUERY, days: 7, species: "indpit1", state: "IN-KL" };
  expect(filterSightings(list, q, now).map((x) => x.subId)).toEqual(["a"]);
  expect(filterSightings(list, DEFAULT_QUERY, now)).toHaveLength(4);
});

test("groups sightings by place, newest place and sighting first", () => {
  const groups = groupByLocation([
    s({ subId: "a", at: "2026-11-01", locId: "L1" }),
    s({ subId: "b", at: "2026-11-10", locId: "L2", notable: true }),
    s({ subId: "c", at: "2026-11-05", locId: "L1" }),
  ]);
  expect(groups.map((g) => [g.locId, g.latest, g.notable])).toEqual([
    ["L2", "2026-11-10", true],
    ["L1", "2026-11-05", false],
  ]);
  expect(groups[1]?.sightings.map((x) => x.subId)).toEqual(["c", "a"]);
  const geo = locationsGeoJson(groups);
  expect(geo.features[1]?.geometry.coordinates).toEqual([76.7, 10.1]);
  expect(geo.features[1]?.properties).toEqual({ i: 1, n: 2, notable: false });
});

test("escapes HTML for popups", () => {
  expect(escapeHtml(`<a href="x">Tom's</a>`)).toBe(
    "&lt;a href=&quot;x&quot;&gt;Tom&#39;s&lt;/a&gt;",
  );
});

describe("migration routes", () => {
  const rp = (month: number, lon: number, lat: number, thin = false): RoutePoint => ({
    month,
    lon,
    lat,
    nRecords: 1000,
    nBins: 50,
    thin,
  });

  test("the migration view survives the URL", () => {
    const q = { ...DEFAULT_QUERY, layer: "migration" as const, species: "amufal1" };
    expect(parseQuery(formatQuery(q))).toEqual(q);
  });

  test("a great circle starts and ends at its ends and stays on the equator", () => {
    const line = greatCircle([0, 0], [90, 0], 10);
    expect(line).toHaveLength(10);
    expect(line[0]?.[0]).toBeCloseTo(0, 6);
    expect(line.at(-1)?.[0]).toBeCloseTo(90, 6);
    for (const [, lat] of line) expect(lat).toBeCloseTo(0, 6);
  });

  test("a great circle between two northern points bows towards the pole", () => {
    const line = greatCircle([30, 40], [120, 40]);
    const mid = line[Math.floor(line.length / 2)] as [number, number];
    expect(mid[1]).toBeGreaterThan(45);
  });

  test("legs go round the year in month order, missing months skipped", () => {
    const legs = routeLegs([rp(3, 80, 25), rp(1, 30, -25, true), rp(2, 60, 0)], 2);
    expect(legs.features.map((f) => [f.properties.from, f.properties.to])).toEqual([
      [1, 2],
      [2, 3],
      [3, 1],
    ]);
    expect(legs.features.map((f) => f.properties.thin)).toEqual([true, false, true]);
    expect(legs.features.map((f) => f.properties.current)).toEqual([false, true, false]);
  });

  test("a leg across months with no centre is dashed", () => {
    const legs = routeLegs([rp(1, 80, 20), rp(2, 81, 21), rp(5, 85, 30)], 1);
    expect(legs.features.map((f) => [f.properties.from, f.properties.to])).toEqual([
      [1, 2],
      [2, 5],
      [5, 1],
    ]);
    expect(legs.features.map((f) => f.properties.thin)).toEqual([false, true, true]);
  });

  test("one point is not a route", () => {
    expect(routeLegs([rp(1, 80, 20)], 1).features).toHaveLength(0);
  });

  test("points carry month labels", () => {
    const g = routePointsGeoJson([rp(11, 91, 22)], 11);
    expect(g.features[0]?.properties).toMatchObject({ label: "Nov", current: true, month: 11 });
  });

  test("lat/lon reads naturally", () => {
    expect(formatLatLon(-25.04, 30.01)).toBe("25.0°S 30.0°E");
  });
});
