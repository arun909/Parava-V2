/**
 * District shapes for the landing page's "This week" map: the official Survey of India district
 * boundaries, simplified hard, written to site/src/data/india-districts.json (committed) as
 *   { districts: [[LGD code, name, state, label [lon, lat], polygons]] }
 * with polygons as [lon, lat] rings (outer rings only; holes don't show at this size).
 *
 * The site places each eBird report in the district it falls in and shades districts by what
 * was reported there. `label` is a point inside the district, for a badge.
 *
 * Coordinates are rounded to 0.01° (about 1 km). Run: bun pipeline/src/db/export-districts.ts
 */
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DuckDBInstance } from "@duckdb/node-api";
import { defaultPaths, sourcesDir } from "./paths.ts";

/** Simplification tolerance in degrees: under a pixel on the hero map (about 0.07° a pixel). */
const TOLERANCE = 0.05;
/** Drop islands and slivers smaller than this many square degrees. */
const MIN_AREA = 0.0005;

type Ring = [number, number][];

const out = new URL("../../../site/src/data/india-districts.json", import.meta.url).pathname;

function latestDistrictsFile(): string {
  const dir = join(sourcesDir(defaultPaths()), "soi-boundaries");
  const releases = existsSync(dir) ? readdirSync(dir).sort() : [];
  const latest = releases.at(-1);
  const file = latest && join(dir, latest, "SOI_Districts.parquet");
  if (!file || !existsSync(file)) throw new Error(`No SOI_Districts.parquet under ${dir}`);
  return file;
}

const round = (n: number) => Math.round(n * 100) / 100;

/** "NORTH TWENTY FOUR PARGANAS" → "North Twenty Four Parganas"; diacritics dropped. */
const titleCase = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/(^|[\s(-])(\p{L})/gu, (_, a: string, b: string) => a + b.toUpperCase());

const file = latestDistrictsFile();
const db = await DuckDBInstance.create(":memory:");
const conn = await db.connect();
await conn.run("INSTALL spatial; LOAD spatial;");

const rows = (
  await conn.runAndReadAll(`
    WITH d AS (
      SELECT DISTRICT_L AS code, District AS name, STATE_C AS state, geometry AS g
      FROM read_parquet('${file}')
    ),
    parts AS (
      SELECT code, unnest(ST_Dump(g), recursive := true) FROM d
    ),
    kept AS (
      SELECT code, ST_Collect(list(geom)) AS g FROM parts
      WHERE ST_Area(geom) >= ${MIN_AREA} GROUP BY code
    )
    SELECT d.code, d.name, d.state,
      ST_X(ST_PointOnSurface(d.g)) AS lx, ST_Y(ST_PointOnSurface(d.g)) AS ly,
      ST_AsGeoJSON(ST_SimplifyPreserveTopology(kept.g, ${TOLERANCE})) AS j
    FROM d JOIN kept USING (code)
    ORDER BY d.code
  `)
).getRowObjectsJson() as {
  code: string;
  name: string;
  state: string;
  lx: number;
  ly: number;
  j: string;
}[];

const districts = rows.flatMap((r) => {
  const g = JSON.parse(r.j) as { type: string; coordinates: unknown };
  const polys = (
    g.type === "Polygon" ? [g.coordinates] : g.type === "MultiPolygon" ? g.coordinates : []
  ) as Ring[][];
  const rings = polys
    .map((p) =>
      (p[0] ?? [])
        .map(([x, y]) => [round(x), round(y)] as [number, number])
        .filter((pt, i, a) => i === 0 || pt[0] !== a[i - 1]?.[0] || pt[1] !== a[i - 1]?.[1]),
    )
    .filter((ring) => ring.length >= 4);
  if (rings.length === 0) return [];
  return [
    [
      String(r.code),
      titleCase(r.name),
      titleCase(r.state),
      [round(Number(r.lx)), round(Number(r.ly))],
      rings,
    ],
  ];
});

mkdirSync(dirname(out), { recursive: true });
writeFileSync(
  out,
  `${JSON.stringify({
    $comment:
      "Simplified from Survey of India district boundaries by pipeline/src/db/export-districts.ts. Do not edit by hand.",
    source: file.split("/sources/")[1],
    districts,
  })}\n`,
);
const points = districts.reduce((n, d) => n + (d[4] as Ring[]).flat().length, 0);
console.log(`Wrote ${out}: ${districts.length} districts, ${points} points`);
