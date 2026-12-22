import { describe, expect, test } from "bun:test";
import {
  assemblePath,
  bandDates,
  csvFields,
  parseCentroids,
  parseConfig,
  parseIndiaShare,
  windowedWeeks,
} from "./assemble.ts";
import { decodeGpkgGeometry, nearWindow, simplifyRange } from "./gpkg.ts";

// The shape of S&T's 2023 config.json (single values wrapped in arrays, as R writes them)
const CONFIG = JSON.stringify({
  SPECIES_CODE: ["bahgoo"],
  summarize_as_resident: [false],
  season_dates: [
    {
      season: "nonbreeding",
      pass: true,
      quality: 3,
      start_date: "2023-11-22",
      end_date: "2023-03-08",
    },
    {
      season: "breeding",
      pass: true,
      quality: 2,
      start_date: "2023-05-17",
      end_date: "2023-08-16",
    },
    {
      season: "postbreeding_migration",
      pass: false,
      quality: 0,
      start_date: "2023-08-23",
      end_date: "2023-11-15",
    },
  ],
  quality: { breeding: [2], nonbreeding: [3] },
});

describe("parseConfig", () => {
  test("seasons with dates, review and quality", () => {
    const c = parseConfig(CONFIG);
    expect(c.resident).toBe(false);
    expect(c.seasons).toEqual([
      { season: "nonbreeding", start: "11-22", end: "03-08", pass: true, quality: 3 },
      { season: "breeding", start: "05-17", end: "08-16", pass: true, quality: 2 },
      { season: "postbreeding_migration", start: "08-23", end: "11-15", pass: false, quality: 0 },
    ]);
  });
  test("a resident", () => {
    expect(
      parseConfig(JSON.stringify({ summarize_as_resident: [true], season_dates: [] })).resident,
    ).toBe(true);
  });
});

test("csvFields keeps quoted commas", () => {
  expect(csvFields('a,"Korea, Republic of",3')).toEqual(["a", "Korea, Republic of", "3"]);
});

test("parseCentroids: week, rounded position, in week order", () => {
  const csv = [
    "species_code,date,longitude,latitude,prev_dist_km",
    "bahgoo,2023-01-11,82.123,25.456,10",
    "bahgoo,2023-01-04,82.5,25.1,34.2",
  ].join("\n");
  expect(parseCentroids(csv)).toEqual([
    ["01-04", 82.5, 25.1],
    ["01-11", 82.12, 25.46],
  ]);
});

test("parseIndiaShare: India's country rows only", () => {
  const csv = [
    "species_code,region_type,region_code,region_name,continent_code,continent_name,season,abundance_mean,total_pop_percent,continent_pop_percent,range_occupied_percent,range_total_percent,range_days_occupation,max_week,max_week_percent_pop",
    "bahgoo,country,IND,India,AS,Asia,nonbreeding,0.5,0.62,0.7,0.3,0.2,100,2023-01-18,0.71",
    'bahgoo,country,KOR,"Korea, Republic of",AS,Asia,nonbreeding,0.1,0.01,0.01,0.1,0.1,10,2023-01-18,0.02',
    "bahgoo,state,IN-BR,Bihar,AS,Asia,nonbreeding,0.5,0.1,0.1,0.3,0.2,100,2023-01-18,0.12",
  ].join("\n");
  expect(parseIndiaShare(csv)).toEqual([
    { season: "nonbreeding", share: 0.62, peak: "01-18", peakShare: 0.71 },
  ]);
});

/** A GeoPackage blob: header with a 32-byte envelope, then a little-endian WKB MultiPolygon. */
function gpkgBlob(polys: number[][][][]): Uint8Array {
  const bytes: Uint8Array[] = [];
  const push = (b: Uint8Array) => bytes.push(b);
  push(new Uint8Array([0x47, 0x50, 0, 0b011, 0xe6, 0x10, 0, 0]));
  push(new Uint8Array(32));
  const u32 = (v: number) => {
    const b = new Uint8Array(4);
    new DataView(b.buffer).setUint32(0, v, true);
    push(b);
  };
  const f64 = (v: number) => {
    const b = new Uint8Array(8);
    new DataView(b.buffer).setFloat64(0, v, true);
    push(b);
  };
  push(new Uint8Array([1]));
  u32(6);
  u32(polys.length);
  for (const poly of polys) {
    push(new Uint8Array([1]));
    u32(3);
    u32(poly.length);
    for (const ring of poly) {
      u32(ring.length);
      for (const [x, y] of ring) {
        f64(x as number);
        f64(y as number);
      }
    }
  }
  const out = new Uint8Array(bytes.reduce((n, b) => n + b.length, 0));
  let at = 0;
  for (const b of bytes) {
    out.set(b, at);
    at += b.length;
  }
  return out;
}

describe("gpkg", () => {
  const square = [
    [70, 15],
    [70.5, 15],
    [90, 15],
    [90, 30],
    [70, 30],
    [70, 15],
  ];
  test("decodes a MultiPolygon", () => {
    expect(decodeGpkgGeometry(gpkgBlob([[square]]))).toEqual([[square]]);
  });
  test("simplifies: drops points on a straight edge and tiny rings", () => {
    const tiny = [
      [100, 10],
      [100.1, 10],
      [100.1, 10.1],
      [100, 10],
    ];
    expect(simplifyRange([[square], [tiny]])).toEqual([
      [
        [
          [70, 15],
          [90, 15],
          [90, 30],
          [70, 30],
          [70, 15],
        ],
      ],
    ]);
  });
});

test("assemblePath with no centroids: ranges only, and says why", () => {
  const p = assemblePath({
    code: "bahgoo",
    version: 2023,
    config: CONFIG,
    centroids: null,
    regionalStats: null,
    ranges: [],
    built: "2026-12-15",
  });
  expect(p.weeks).toEqual([]);
  expect(p.trust.ok).toBe(false);
  expect(p.trust.reason).toContain("no weekly centres");
});

describe("windowed weeks", () => {
  test("band dates from the file, or the 52 weeks from 4 January", () => {
    expect(bandDates("band,date\n1,2023-01-04\n2,2023-01-11")).toEqual(["01-04", "01-11"]);
    const d = bandDates(null);
    expect(d).toHaveLength(52);
    expect([d[0], d[1], d[51]]).toEqual(["01-04", "01-11", "12-27"]);
  });
  test("weeks with nothing in the window are skipped; the share is kept", () => {
    expect(
      windowedWeeks({
        population: "Central Asian Flyway",
        window: [40, -15, 110, 75],
        dates: ["01-04", "01-11"],
        centres: [{ lon: 80.123, lat: 21.456, share: 0.3333 }, null],
      }),
    ).toEqual([["01-04", 80.12, 21.46, 0.33]]);
  });
  test("assemblePath takes the window's centres over S&T's world centroids", () => {
    const p = assemblePath({
      code: "barswa",
      version: 2023,
      config: CONFIG,
      centroids: "species_code,date,longitude,latitude,prev_dist_km\nbarswa,2023-01-04,0,0,0",
      regionalStats: null,
      ranges: [],
      windowed: {
        population: "Central Asian Flyway",
        window: [40, -15, 110, 75],
        dates: ["01-04"],
        centres: [{ lon: 84, lat: 15, share: 0.34 }],
      },
      built: "2026-12-15",
    });
    expect(p.weeks).toEqual([["01-04", 84, 15, 0.34]]);
    expect(p.population).toBe("Central Asian Flyway");
    expect(p.window).toEqual([40, -15, 110, 75]);
  });
});

test("nearWindow keeps whole polygons that reach the widened window", () => {
  const sq = (x: number, y: number) => [
    [
      [x, y],
      [x + 1, y],
      [x + 1, y + 1],
      [x, y],
    ],
  ];
  const coords = [sq(80, 20), sq(-60, 10), sq(35, 20)];
  expect(nearWindow(coords, [40, -15, 110, 75])).toEqual([sq(80, 20), sq(35, 20)]);
  expect(nearWindow(coords, null)).toHaveLength(3);
});

test("a window holding the birds in too few weeks falls back to the world centroids", () => {
  const dates = bandDates(null);
  const world = [
    "species_code,date,longitude,latitude,prev_dist_km",
    ...dates.map((d) => `manduc,2023-${d},120,35,0`),
  ].join("\n");
  const p = assemblePath({
    code: "manduc",
    version: 2023,
    config: CONFIG,
    centroids: world,
    regionalStats: null,
    ranges: [],
    windowed: {
      population: "Central Asian Flyway",
      window: [40, -15, 110, 75],
      dates,
      centres: dates.map((_, i) => (i < 20 ? { lon: 100, lat: 30, share: 0.01 } : null)),
    },
    built: "2026-12-15",
  });
  expect(p.weeks).toHaveLength(52);
  expect(p.weeks[0]).toEqual(["01-04", 120, 35]);
  expect(p.population).toBeNull();
  expect(p.window).toBeNull();
});
