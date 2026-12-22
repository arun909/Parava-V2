/**
 * World map for the landing-page hero, from Natural Earth 1:50m (public domain), simplified
 * hard and written to site/src/data/world-land.json (committed):
 *
 *  - land: polygons of [lon, lat] rings.
 *  - borders: country boundaries on land, as lines of [lon, lat] points.
 *
 * Borders follow India's point of view: only lines Natural Earth marks as international
 * boundaries for India (FCLASS_IN) are kept, and anything inside or touching India's
 * Survey of India outline (site/src/data/india-outline.json, from export-outline.ts) is
 * cut away. India's own border is always that outline, drawn by the hero on top.
 *
 * The hero's world runs from SEAM to SEAM + 360 (an Atlantic seam puts India left of
 * centre), so anything west of the seam is cut there and shifted east by 360°.
 *
 * SEAM and the latitude range must match site/src/components/HeroMap.astro.
 * Run: bun pipeline/src/db/export-world.ts (after export-outline.ts)
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DuckDBInstance } from "@duckdb/node-api";

const BASE = "https://cdn.jsdelivr.net/gh/nvkelso/natural-earth-vector@v5.1.2/geojson";
const LAND = `${BASE}/ne_50m_land.geojson`;
const BORDERS = `${BASE}/ne_50m_admin_0_boundary_lines_land.geojson`;

/** Longitude where the hero's world map is cut. Through the Atlantic, past Iceland. */
const SEAM = -30;
/** Latitudes kept: no Antarctica, no high Arctic. */
const S_LAT = -58;
const N_LAT = 80;
/** Simplification tolerance in degrees. */
const TOLERANCE = 0.2;
/** Drop islands smaller than this many square degrees. */
const MIN_AREA = 0.4;
/** Borders closer than this to India's outline (degrees) are dropped: India draws its own. */
const INDIA_MARGIN = 0.15;

type Pt = [number, number];
type Ring = Pt[];
type Polygon = Ring[];

const out = new URL("../../../site/src/data/world-land.json", import.meta.url).pathname;
const indiaFile = new URL("../../../site/src/data/india-outline.json", import.meta.url).pathname;

async function download(url: string, name: string): Promise<string> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Fetching ${url}: ${res.status}`);
  const file = join(tmpdir(), `${name}-${process.pid}.geojson`);
  writeFileSync(file, await res.text());
  return file;
}
const landFile = await download(LAND, "ne_50m_land");
const bordersFile = await download(BORDERS, "ne_50m_borders");
// Rings too short to be polygons (tiny holes left by the outline's simplification) are
// dropped, and the rest is repaired before buffering.
const india = JSON.stringify({
  type: "MultiPolygon",
  coordinates: (JSON.parse(readFileSync(indiaFile, "utf8")) as { india: Polygon[] }).india.map(
    (p) => p.filter((ring) => ring.length >= 4),
  ),
});

const round = (n: number) => Math.round(n * 100) / 100;

/** Round to 0.01° and drop repeated points. */
const clean = (pts: Pt[]): Pt[] =>
  pts
    .map(([x, y]) => [round(x), round(y)] as Pt)
    .filter((pt, i, a) => {
      const prev = a[i - 1];
      return !prev || pt[0] !== prev[0] || pt[1] !== prev[1];
    });

const shift = (pts: Pt[]): Pt[] => pts.map(([x, y]) => [round(x + 360), y]);

const db = await DuckDBInstance.create(":memory:");
const conn = await db.connect();
await conn.run("INSTALL spatial; LOAD spatial;");
await conn.run(
  `CREATE TABLE india AS SELECT ST_Buffer(ST_MakeValid(ST_GeomFromGeoJSON('${india}')), ${INDIA_MARGIN}) AS g`,
);

/** Geometries inside one longitude band, simplified, as GeoJSON parts of `type`. */
async function band(
  file: string,
  w: number,
  e: number,
  type: "POLYGON" | "LINESTRING",
  where = "true",
): Promise<string[]> {
  const env = `ST_MakeEnvelope(${w}, ${S_LAT}, ${e}, ${N_LAT})`;
  // Borders: cut away India first, then clip to the band.
  const geom = type === "LINESTRING" ? "ST_Difference(geom, (SELECT g FROM india))" : "geom";
  const rows = (
    await conn.runAndReadAll(`
      WITH src AS (SELECT * FROM ST_Read('${file}') WHERE ${where}),
      clipped AS (
        SELECT ST_Intersection(${geom}, ${env}) AS g FROM src WHERE ST_Intersects(geom, ${env})
      ),
      parts AS (SELECT unnest(ST_Dump(g), recursive := true) FROM clipped)
      SELECT ST_AsGeoJSON(ST_SimplifyPreserveTopology(geom, ${TOLERANCE})) AS j
      FROM parts
      WHERE ST_GeometryType(geom) = '${type}'
        ${type === "POLYGON" ? `AND ST_Area(geom) >= ${MIN_AREA}` : ""}
    `)
  ).getRowObjectsJson() as { j: string }[];
  return rows.map((r) => r.j);
}

const polygonsOf = (j: string): Polygon[] => {
  const g = JSON.parse(j) as { type: string; coordinates: Polygon };
  return g.type === "Polygon" ? [g.coordinates.map(clean)] : [];
};
const lineOf = (j: string): Pt[] => {
  const g = JSON.parse(j) as { type: string; coordinates: Pt[] };
  return g.type === "LineString" ? clean(g.coordinates) : [];
};

const land = [
  ...(await band(landFile, SEAM, 180, "POLYGON")).flatMap(polygonsOf),
  ...(await band(landFile, -180, SEAM, "POLYGON")).flatMap(polygonsOf).map((p) => p.map(shift)),
].filter((p) => (p[0]?.length ?? 0) >= 4);

// Only lines India recognises as international boundaries.
const recognised = `FCLASS_IN = 'International boundary (verify)'
  OR (FCLASS_IN IS NULL AND FEATURECLA = 'International boundary (verify)')`;
const borders = [
  ...(await band(bordersFile, SEAM, 180, "LINESTRING", recognised)).map(lineOf),
  ...(await band(bordersFile, -180, SEAM, "LINESTRING", recognised)).map(lineOf).map(shift),
].filter((l) => l.length >= 2);

rmSync(landFile, { force: true });
rmSync(bordersFile, { force: true });

mkdirSync(dirname(out), { recursive: true });
writeFileSync(
  out,
  `${JSON.stringify({
    $comment:
      "Natural Earth 1:50m land and boundary lines (public domain), clipped and simplified by pipeline/src/db/export-world.ts. Do not edit by hand.",
    source: [LAND, BORDERS],
    seam: SEAM,
    lat: [S_LAT, N_LAT],
    land,
    borders,
  })}\n`,
);
const points = land.flat().reduce((n, r) => n + r.length, 0);
const borderPoints = borders.reduce((n, l) => n + l.length, 0);
console.log(
  `Wrote ${out}: ${land.length} polygons (${points} points), ${borders.length} borders (${borderPoints} points)`,
);
