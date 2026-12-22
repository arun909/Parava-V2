import { describe, expect, test } from "bun:test";
import {
  inSeason,
  type MultiPolygonCoords,
  NOT_MODELLED,
  noPathReason,
  type PathIndexEntry,
  type PathSeason,
  type PathWeek,
  pathBounds,
  pathGeoJson,
  pathTrust,
  seasonDates,
  sharePct,
} from "./path.ts";

const box = (w: number, s: number, e: number, n: number): MultiPolygonCoords => [
  [
    [
      [w, s],
      [e, s],
      [e, n],
      [w, n],
      [w, s],
    ],
  ],
];

const SEASONS: PathSeason[] = [
  { season: "nonbreeding", start: "11-22", end: "03-08", pass: true, quality: 3 },
  { season: "prebreeding_migration", start: "03-15", end: "05-10", pass: true, quality: 2 },
  { season: "breeding", start: "05-17", end: "08-16", pass: true, quality: 3 },
  { season: "postbreeding_migration", start: "08-23", end: "11-15", pass: true, quality: 2 },
];

/** 52 weeks: winter in India (80E 22N), summer in Mongolia (100E 46N), straight between. */
function weeks(summer: [number, number] = [100, 46]): PathWeek[] {
  const out: PathWeek[] = [];
  const start = Date.UTC(2023, 0, 4);
  for (let i = 0; i < 52; i++) {
    const d = new Date(start + i * 7 * 86_400_000).toISOString().slice(5, 10);
    // 0 in winter, 1 in summer
    const t =
      d >= "05-17" && d <= "08-16"
        ? 1
        : d >= "03-15" && d < "05-17"
          ? 0.5
          : d > "08-16" && d <= "11-15"
            ? 0.5
            : 0;
    out.push([d, 80 + (summer[0] - 80) * t, 22 + (summer[1] - 22) * t]);
  }
  return out;
}

const RANGES = [
  { season: "breeding" as const, coords: box(90, 40, 110, 52) },
  { season: "nonbreeding" as const, coords: box(70, 15, 90, 30) },
];

describe("inSeason", () => {
  test("a season within the year", () => {
    expect(inSeason("06-01", SEASONS[2] as PathSeason)).toBe(true);
    expect(inSeason("09-01", SEASONS[2] as PathSeason)).toBe(false);
  });
  test("a season over the year end", () => {
    expect(inSeason("12-25", SEASONS[0] as PathSeason)).toBe(true);
    expect(inSeason("02-01", SEASONS[0] as PathSeason)).toBe(true);
    expect(inSeason("06-01", SEASONS[0] as PathSeason)).toBe(false);
  });
});

describe("pathTrust", () => {
  test("a bird with one population between two areas: drawn", () => {
    expect(
      pathTrust({ resident: false, weeks: weeks(), seasons: SEASONS, ranges: RANGES }),
    ).toEqual({
      ok: true,
      reason: null,
    });
  });
  test("a resident: not drawn", () => {
    expect(pathTrust({ resident: true, weeks: weeks(), seasons: SEASONS, ranges: RANGES }).ok).toBe(
      false,
    );
  });
  test("the breeding average outside the breeding range (two populations): not drawn", () => {
    const t = pathTrust({
      resident: false,
      weeks: weeks([40, 10]),
      seasons: SEASONS,
      ranges: RANGES,
    });
    expect(t.ok).toBe(false);
    expect(t.reason).toContain("more than one area");
  });
  test("a failed breeding season: not drawn", () => {
    const seasons = SEASONS.map((s) => (s.season === "breeding" ? { ...s, pass: false } : s));
    expect(pathTrust({ resident: false, weeks: weeks(), seasons, ranges: RANGES }).ok).toBe(false);
  });
  test("breeding and wintering in the same place: not drawn", () => {
    const ranges = [
      { season: "breeding" as const, coords: box(70, 15, 90, 30) },
      { season: "nonbreeding" as const, coords: box(70, 15, 90, 30) },
    ];
    const t = pathTrust({ resident: false, weeks: weeks([81, 23]), seasons: SEASONS, ranges });
    expect(t.ok).toBe(false);
    expect(t.reason).toContain("overlap");
  });
});

describe("pathGeoJson", () => {
  test("a leg per week, closing the year, and a label per month", () => {
    const { legs, months } = pathGeoJson({ weeks: weeks(), seasons: SEASONS });
    expect(legs.features).toHaveLength(52);
    expect(months.features.map((f) => f.properties.label)).toEqual([
      "Jan",
      "Feb",
      "Mar",
      "Apr",
      "May",
      "Jun",
      "Jul",
      "Aug",
      "Sep",
      "Oct",
      "Nov",
      "Dec",
    ]);
    expect(legs.features[25]?.properties.season).toBe("breeding");
  });
});

test("pathBounds covers the areas and the path", () => {
  expect(pathBounds({ weeks: weeks(), ranges: RANGES }, true)).toEqual([70, 15, 110, 52]);
});

test("words", () => {
  expect(seasonDates(SEASONS[0] as PathSeason)).toBe("22 Nov – 8 Mar");
  expect(sharePct(0.004)).toBe("<1%");
  expect(sharePct(0.336)).toBe("34%");
});

describe("windowed paths", () => {
  test("a leg touching a week with few of the population in the window is unsure", () => {
    const w = weeks().map((x, i): PathWeek => [x[0], x[1], x[2], i === 30 ? 0.1 : 0.5]);
    const { legs } = pathGeoJson({ weeks: w, seasons: SEASONS });
    expect(legs.features[29]?.properties.unsure).toBe(true);
    expect(legs.features[30]?.properties.unsure).toBe(true);
    expect(legs.features[31]?.properties.unsure).toBe(false);
  });
  test("framing keeps to the window's part of the ranges", () => {
    const ranges = [...RANGES, { season: "breeding" as const, coords: box(-10, 40, 20, 60) }];
    expect(pathBounds({ weeks: weeks(), ranges, window: [40, -15, 110, 75] }, true)).toEqual([
      70, 15, 110, 52,
    ]);
  });
});

describe("noPathReason", () => {
  const entry = (e: Partial<PathIndexEntry>): PathIndexEntry => ({
    code: "x",
    path: false,
    model: true,
    reason: null,
    ...e,
  });
  test("a bird with a path line: none", () => {
    expect(noPathReason(entry({ path: true }), "winter-migrant", true)).toBeNull();
  });
  test("areas only or not modelled: the index's reason", () => {
    expect(noPathReason(entry({ reason: "Two areas." }), "winter-migrant", true)).toBe(
      "Two areas.",
    );
    expect(
      noPathReason(entry({ model: false, reason: NOT_MODELLED }), "winter-migrant", true),
    ).toBe(NOT_MODELLED);
  });
  test("no entry: from the status", () => {
    expect(noPathReason(undefined, "resident", false)).toContain("all year");
    expect(noPathReason(undefined, "resident-and-altitudinal-migrant", false)).toContain("hills");
    expect(noPathReason(undefined, "local-migrant", false)).toContain("local");
    expect(noPathReason(undefined, "uncertain", false)).toContain("uncertain");
    expect(noPathReason(undefined, "resident-extirpated", false)).toContain("no longer");
    expect(noPathReason(undefined, "winter-migrant", true)).toContain("built");
  });
});
