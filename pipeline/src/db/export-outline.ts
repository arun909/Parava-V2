/**
 * India outline for the landing-page hero map: the official Survey of India state
 * boundaries merged into one national outline, simplified hard, and written to
 * site/src/data/india-outline.json (committed) as polygons of [lon, lat] rings, plus the
 * lines between states (not the coast or the national border) for faint internal lines.
 *
 * Coordinates are rounded to 0.01° (about 1 km): plenty for a drawing a few hundred
 * pixels wide. Run: bun pipeline/src/db/export-outline.ts
 */
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DuckDBInstance } from "@duckdb/node-api";
import { defaultPaths, sourcesDir } from "./paths.ts";

/** Simplification tolerance in degrees. */
const TOLERANCE = 0.03;
/** Drop islands and slivers smaller than this many square degrees. */
const MIN_AREA = 0.004;
/** State lines closer than this to India's own edge (degrees) are dropped. */
const STATE_EDGE_MARGIN = 0.03;
/** Drop state-line scraps shorter than this (degrees). */
const MIN_STATE_LINE = 0.1;

type Ring = [number, number][];
type Polygon = Ring[];

const out = new URL("../../../site/src/data/india-outline.json", import.meta.url).pathname;

function latestStatesFile(): string {
  const dir = join(sourcesDir(defaultPaths()), "soi-boundaries");
  const releases = existsSync(dir) ? readdirSync(dir).sort() : [];
  const latest = releases.at(-1);
  const file = latest && join(dir, latest, "SOI_States.parquet");
  if (!file || !existsSync(file)) throw new Error(`No SOI_States.parquet under ${dir}`);
  return file;
}

const round = (n: number) => Math.round(n * 100) / 100;

function toPolygons(geojson: string): Polygon[] {
  const g = JSON.parse(geojson) as { type: string; coordinates: unknown };
  const polys = (g.type === "Polygon" ? [g.coordinates] : g.coordinates) as Polygon[];
  return polys.map((p) =>
    p.map((ring) =>
      ring
        .map(([x, y]) => [round(x), round(y)] as [number, number])
        .filter((pt, i, a) => i === 0 || pt[0] !== a[i - 1]?.[0] || pt[1] !== a[i - 1]?.[1]),
    ),
  );
}

const file = latestStatesFile();
const db = await DuckDBInstance.create(":memory:");
const conn = await db.connect();
await conn.run("INSTALL spatial; LOAD spatial;");
await conn.run(
  `CREATE TABLE s AS SELECT STATE AS name, geometry AS g FROM read_parquet('${file}')`,
);

// Merge states into one outline, then drop tiny pieces before simplifying.
const [indiaRow] = (
  await conn.runAndReadAll(`
    WITH parts AS (
      SELECT unnest(ST_Dump(ST_Union_Agg(g)), recursive := true) FROM s
    )
    SELECT ST_AsGeoJSON(ST_SimplifyPreserveTopology(ST_Collect(list(geom)), ${TOLERANCE})) AS j
    FROM parts WHERE ST_Area(geom) >= ${MIN_AREA}
  `)
).getRowObjectsJson() as [{ j: string }];

const india = toPolygons(indiaRow.j).filter((p) => (p[0]?.length ?? 0) >= 4);

// Lines between states: every state's edge, minus anything on India's own edge (the coast
// and the national border), simplified like the outline.
const stateRows = (
  await conn.runAndReadAll(`
    WITH edges AS (SELECT ST_Union_Agg(ST_Boundary(g)) AS e, ST_Union_Agg(g) AS all_states FROM s),
    inner_lines AS (
      SELECT ST_Difference(e, ST_Buffer(ST_Boundary(all_states), ${STATE_EDGE_MARGIN})) AS l FROM edges
    ),
    parts AS (SELECT unnest(ST_Dump(ST_LineMerge(l)), recursive := true) FROM inner_lines)
    SELECT ST_AsGeoJSON(ST_SimplifyPreserveTopology(geom, ${TOLERANCE})) AS j
    FROM parts WHERE ST_GeometryType(geom) = 'LINESTRING' AND ST_Length(geom) >= ${MIN_STATE_LINE}
  `)
).getRowObjectsJson() as { j: string }[];
const states = stateRows
  .map((r) => (JSON.parse(r.j) as { coordinates: [number, number][] }).coordinates)
  .map((line) =>
    line
      .map(([x, y]) => [round(x), round(y)] as [number, number])
      .filter((pt, i, a) => {
        const prev = a[i - 1];
        return !prev || pt[0] !== prev[0] || pt[1] !== prev[1];
      }),
  )
  .filter((line) => line.length >= 2);
mkdirSync(dirname(out), { recursive: true });
writeFileSync(
  out,
  `${JSON.stringify({
    $comment:
      "Simplified from Survey of India state boundaries by pipeline/src/db/export-outline.ts. Do not edit by hand.",
    source: file.split("/sources/")[1],
    india,
    states,
  })}\n`,
);
const points = india.flat().reduce((n, r) => n + r.length, 0);
console.log(
  `Wrote ${out}: ${india.length} polygons, ${points} points, ${states.length} state lines`,
);
