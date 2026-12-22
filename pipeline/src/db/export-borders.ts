/**
 * Borders for the site's MapLibre maps, written as GeoJSON lines to site/public/borders/
 * (committed: the sources are open, and the maps need them without the warehouse).
 *
 *  - india.geojson     India's boundary as the Survey of India draws it, coast included.
 *  - states.geojson    Lines between states and union territories.
 *  - districts.geojson Lines between districts, minus the state lines.
 *  - world.geojson     Other countries' borders on land (Natural Earth 1:10m): only lines
 *                      Natural Earth marks as international boundaries from India's point of
 *                      view (FCLASS_IN), with anything at or inside India's boundary cut away,
 *                      so India's own edge is always india.geojson.
 *  - areas/{state}.json The state and its districts as polygons, by eBird code, and the land
 *                      next to it: for showing one place alone ("Where and when in India").
 *
 * India, its states and its districts all come from the Survey of India district layer,
 * cleaned and simplified as one coverage (GEOS coverage functions): a shared edge stays one
 * line, and the three levels line up exactly where they meet. States and India are the
 * districts merged by state code, then as a whole.
 *
 * Run: bun pipeline/src/db/export-borders.ts   (about half a minute)
 */
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DuckDBInstance } from "@duckdb/node-api";
import { defaultPaths, sourcesDir } from "./paths.ts";

/** Gaps and overlaps between districts narrower than this are closed (degrees, ~10 m). */
const SNAP = 0.0001;
/** Gaps between districts up to this wide are filled (degrees, ~1 km): some meet the coast,
 *  and would otherwise draw India's boundary as an inlet into the country. */
const GAP = 0.01;
/** Coverage simplification tolerance (degrees, ~300 m): sharp at the maps' zoom 9. */
const TOLERANCE = 0.003;
/** Simplification of other countries' borders (degrees). */
const WORLD_TOLERANCE = 0.01;
/** How far outside India's boundary other countries' borders stop (degrees). */
const WORLD_MARGIN = 0.02;
/** Output coordinates are rounded to this many decimals (0.001° is about 100 m). */
const DECIMALS = 3;

const NE_BORDERS =
  "https://cdn.jsdelivr.net/gh/nvkelso/natural-earth-vector@v5.1.2/geojson/ne_10m_admin_0_boundary_lines_land.geojson";

const outDir = new URL("../../../site/public/borders/", import.meta.url).pathname;

type Pt = [number, number];

function districtsFile(): string {
  const dir = join(sourcesDir(defaultPaths()), "soi-boundaries");
  const latest = existsSync(dir) ? readdirSync(dir).sort().at(-1) : undefined;
  const file = latest && join(dir, latest, "SOI_Districts.parquet");
  if (!file || !existsSync(file)) throw new Error(`No SOI_Districts.parquet under ${dir}`);
  return file;
}

const scale = 10 ** DECIMALS;
const round = (n: number) => Math.round(n * scale) / scale;
const clean = (pts: Pt[]): Pt[] =>
  pts
    .map(([x, y]) => [round(x), round(y)] as Pt)
    .filter((pt, i, a) => i === 0 || pt[0] !== a[i - 1]?.[0] || pt[1] !== a[i - 1]?.[1]);

const file = districtsFile();
const db = await DuckDBInstance.create(":memory:");
const conn = await db.connect();
await conn.run("INSTALL spatial; LOAD spatial;");

console.log("Cleaning and simplifying the districts as one coverage…");
await conn.run(`
  CREATE TABLE src AS
  SELECT row_number() OVER () AS i, STATE_C AS state, District AS name, ST_CollectionExtract(ST_MakeValid(geometry), 3) AS g
  FROM read_parquet('${file}')
`);
// Repairing some districts leaves stray lines beside the polygons (a geometry collection),
// which the coverage functions would drop whole: only the polygons are kept.
// The coverage functions keep the order of their input, so each output part is matched
// back to its district (and so its state) by position. (The DOUBLE casts and the explicit
// third argument work round a DuckDB binder bug.)
await conn.run(`
  CREATE TABLE cleaned AS
  SELECT ST_CoverageClean(list(g ORDER BY i), ${SNAP}::DOUBLE, ${GAP}::DOUBLE) AS c FROM src
`);
// Cleaning only moves slivers between neighbours: if India's area changes more than that,
// districts were lost (as happened before the repair above kept only polygons).
const [{ before, after }] = (
  await conn.runAndReadAll(`
    SELECT (SELECT sum(ST_Area(g)) FROM src) AS before, (SELECT ST_Area(c) FROM cleaned) AS after
  `)
).getRowObjects() as [{ before: number; after: number }];
if (Math.abs(after - before) / before > 0.005) {
  throw new Error(`Cleaning changed India's area from ${before} to ${after} square degrees`);
}
await conn.run(`
  CREATE TABLE parts AS
  SELECT row_number() OVER (ORDER BY x.path) AS k, x.path[1] AS i, x.geom AS g
  FROM (SELECT unnest(ST_Dump(c)) AS x FROM cleaned)
`);
await conn.run(`
  CREATE TABLE simple AS
  WITH s AS (
    SELECT ST_CoverageSimplify(list(g ORDER BY k), ${TOLERANCE}::DOUBLE, true) AS c FROM parts
  )
  SELECT p.i, src.state, x.geom AS g
  FROM (SELECT unnest(ST_Dump(c)) AS x FROM s)
  JOIN parts p ON p.k = x.path[1]
  JOIN src ON src.i = p.i
`);

console.log("Tracing the lines…");
await conn.run(`
  CREATE TABLE states AS
  SELECT state, ST_CoverageUnion_Agg(g) AS g FROM simple GROUP BY state
`);
await conn.run(`CREATE TABLE india AS SELECT ST_CoverageUnion_Agg(g) AS g FROM simple`);
await conn.run(`CREATE TABLE edge AS SELECT ST_Boundary(g) AS l FROM india`);
await conn.run(`CREATE TABLE state_edges AS SELECT ST_Union_Agg(ST_Boundary(g)) AS l FROM states`);
await conn.run(
  `CREATE TABLE district_edges AS SELECT ST_Union_Agg(ST_Boundary(g)) AS l FROM simple`,
);

/** A line geometry (SQL, column l) as rounded GeoJSON LineStrings, merged where they join. */
async function lines(sql: string, tolerance = 0): Promise<Pt[][]> {
  const rows = (
    await conn.runAndReadAll(`
      WITH src AS (${sql}),
      parts AS (SELECT unnest(ST_Dump(ST_LineMerge(l)), recursive := true) FROM src)
      SELECT ST_AsGeoJSON(ST_SimplifyPreserveTopology(geom, ${tolerance}::DOUBLE)) AS j
      FROM parts WHERE ST_GeometryType(geom) = 'LINESTRING'
    `)
  ).getRowObjectsJson() as { j: string }[];
  return rows
    .map((r) => clean((JSON.parse(r.j) as { coordinates: Pt[] }).coordinates))
    .filter((l) => l.length >= 2);
}

// The levels share their vertices exactly, so a hair's-width buffer is enough to remove a
// stronger line from a weaker one without leaving gaps where they meet.
const HAIR = 0.00001;
const india = await lines(`SELECT l FROM edge`);
const states = await lines(
  `SELECT ST_Difference(s.l, ST_Buffer(e.l, ${HAIR})) AS l FROM state_edges s, edge e`,
);
const districts = await lines(
  `SELECT ST_Difference(d.l, ST_Buffer(s.l, ${HAIR})) AS l FROM district_edges d, state_edges s`,
);

console.log("Fetching Natural Earth borders…");
const res = await fetch(NE_BORDERS);
if (!res.ok) throw new Error(`Fetching ${NE_BORDERS}: ${res.status}`);
const neFile = join(tmpdir(), `ne_10m_borders-${process.pid}.geojson`);
writeFileSync(neFile, await res.text());
// Only lines India recognises as international boundaries.
const recognised = `FCLASS_IN = 'International boundary (verify)'
  OR (FCLASS_IN IS NULL AND FEATURECLA = 'International boundary (verify)')`;
const world = await lines(
  `SELECT ST_Difference(n.geom, ST_Buffer(i.g, ${WORLD_MARGIN})) AS l
   FROM ST_Read('${neFile}') n, india i WHERE ${recognised}`,
  WORLD_TOLERANCE,
);
rmSync(neFile, { force: true });

const soi = `Survey of India district boundaries (${file.split("/sources/")[1]})`;
function write(name: string, coords: Pt[][], attribution: string) {
  const fc = {
    type: "FeatureCollection",
    $comment: `${attribution}. Made by pipeline/src/db/export-borders.ts; do not edit by hand.`,
    features: coords.map((c) => ({
      type: "Feature",
      properties: {},
      geometry: { type: "LineString", coordinates: c },
    })),
  };
  const out = join(outDir, `${name}.geojson`);
  writeFileSync(out, `${JSON.stringify(fc)}\n`);
  const pts = coords.reduce((n, l) => n + l.length, 0);
  console.log(`Wrote ${out}: ${coords.length} lines, ${pts} points`);
}

console.log("Matching the districts to eBird's…");
/** How far round a state its neighbours' land is kept (degrees): over one 0.25° grid square. */
const AROUND = 0.4;
const ebirdDir = join(sourcesDir(defaultPaths()), "ebird-api");
const ebird = join(ebirdDir, readdirSync(ebirdDir).sort().at(-1) ?? "");
// eBird's district for each of the Survey's: the one of the same name in the state, else the
// one most of eBird's hotspots there are in (which also puts a district split off since eBird's
// list was made back in its parent), else the closest spelling. Land disputed between states
// has no district, and belongs to neither state.
const plain = (c: string) => `regexp_replace(lower(strip_accents(${c})), '[^a-z]', '', 'g')`;
await conn.run(`
  CREATE TABLE ebird AS SELECT code, regexp_extract(code, '^[A-Z]+-[A-Z]+') AS st, ${plain("name")} AS n
  FROM read_json('${ebird}/districts.json')
`);
await conn.run(`
  CREATE TABLE votes AS
  WITH h AS (
    SELECT subnational1Code AS st, subnational2Code AS code, ST_Point(lng, lat) AS p
    FROM read_json('${ebird}/hotspots/*.json', format = 'array', columns = {
      subnational1Code: 'VARCHAR', subnational2Code: 'VARCHAR', lat: 'DOUBLE', lng: 'DOUBLE'})
  )
  SELECT src.i, src.state, h.st, h.code, count(*) AS n
  FROM src JOIN h ON ST_Contains(src.g, h.p) GROUP BY ALL
`);
await conn.run(`
  CREATE TABLE placed AS
  WITH land AS (
    SELECT i, state, ${plain("name")} AS n FROM src
    WHERE state NOT ILIKE '%disputed%' AND name NOT ILIKE '%disputed%'
  ),
  own AS (SELECT i, arg_max(st, n) AS st, arg_max(code, n) FILTER (code IS NOT NULL) AS code FROM votes GROUP BY i),
  usual AS (SELECT state, arg_max(st, n) AS st FROM (SELECT state, st, sum(n) AS n FROM votes GROUP BY ALL) GROUP BY state),
  l AS (
    SELECT land.i, land.n, coalesce(own.st, usual.st) AS st, own.code AS voted
    FROM land LEFT JOIN own USING (i) LEFT JOIN usual USING (state)
  ),
  -- Those with no exact match, so a close spelling can't take a district that has its own
  free AS (SELECT * FROM ebird e WHERE NOT EXISTS (SELECT 1 FROM l WHERE l.st = e.st AND l.n = e.n))
  SELECT l.i, l.st, coalesce(
    (SELECT min(e.code) FROM ebird e WHERE e.st = l.st AND e.n = l.n),
    (SELECT arg_max(e.code, jaro_winkler_similarity(e.n, l.n)) FROM free e
     WHERE e.st = l.st AND jaro_winkler_similarity(e.n, l.n) > 0.93),
    l.voted,
    (SELECT arg_max(e.code, jaro_winkler_similarity(e.n, l.n)) FROM free e
     WHERE e.st = l.st AND jaro_winkler_similarity(e.n, l.n) > 0.8)
  ) AS code
  FROM l
`);
const unmatched = (
  await conn.runAndReadAll(`
    SELECT 'no eBird district for ' || src.name || ', ' || src.state AS note
    FROM src JOIN placed p USING (i) WHERE p.code IS NULL OR p.st IS NULL
    UNION ALL
    SELECT 'no shape for ' || code || ' ' || n FROM ebird WHERE code NOT IN (SELECT code FROM placed WHERE code IS NOT NULL)
  `)
).getRowObjectsJson() as { note: string }[];
for (const u of unmatched) console.log(`  ${u.note}`);

/** An area geometry as rounded MultiPolygon coordinates. */
function polygons(geojson: string | null): Pt[][][] {
  if (!geojson) return [];
  const g = JSON.parse(geojson) as { type: string; coordinates: Pt[][] | Pt[][][] };
  const polys = (g.type === "Polygon" ? [g.coordinates] : g.coordinates) as Pt[][][];
  return polys.map((p) => p.map(clean).filter((r) => r.length >= 4)).filter((p) => p.length);
}
const areaRows = (
  await conn.runAndReadAll(`
    WITH s AS (SELECT p.st, p.code, g FROM simple JOIN placed p USING (i)),
    st AS (SELECT st, ST_CoverageUnion_Agg(g) AS g FROM s GROUP BY st)
    SELECT st, NULL AS code, ST_AsGeoJSON(g) AS j FROM st
    UNION ALL
    SELECT st, code, ST_AsGeoJSON(ST_CoverageUnion_Agg(g)) FROM s WHERE code IS NOT NULL GROUP BY ALL
    UNION ALL
    SELECT st, 'around', ST_AsGeoJSON(ST_CollectionExtract(
      ST_Intersection(ST_Difference(i.g, st.g), ST_Buffer(ST_Simplify(st.g, 0.02), ${AROUND})), 3))
    FROM st, india i
  `)
).getRowObjectsJson() as { st: string; code: string | null; j: string | null }[];

mkdirSync(join(outDir, "areas"), { recursive: true });
for (const st of new Set(areaRows.map((r) => r.st))) {
  const rows = areaRows.filter((r) => r.st === st);
  const of = (code: string | null) => polygons(rows.find((r) => r.code === code)?.j ?? null);
  const codes = rows.flatMap((r) => (r.code && r.code !== "around" ? [r.code] : [])).sort();
  const area = {
    state: of(null),
    around: of("around"),
    districts: Object.fromEntries(codes.map((c) => [c, of(c)])),
  };
  writeFileSync(join(outDir, "areas", `${st}.json`), `${JSON.stringify(area)}\n`);
}
write("india", india, soi);
write("states", states, soi);
write("districts", districts, soi);
write("world", world, `Natural Earth 1:10m boundary lines (public domain), ${NE_BORDERS}`);
