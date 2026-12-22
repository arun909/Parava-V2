/**
 * Build migration paths from eBird Status & Trends, only for the species asked for:
 *
 *   bun run paths:build --only bahgoo,amufal1    these species
 *   bun run paths:build --all                    every migrant on the checklist
 *   bun run paths:build --only bahgoo --refresh  ask S&T again instead of using saved files
 *
 * Needs EBIRDST_KEY in pipeline/.env (request at https://ebird.org/st/request; free for
 * non-commercial use, renewed every 6 months). Per species it downloads config.json, the
 * regional statistics, the smoothed 27 km range outlines, and the weekly share of the
 * population on a 27 km grid (about 1 MB), from which the path of the population that reaches
 * India is worked out (raster.ts, in the species' window from routes/windows.ts). S&T's own
 * world centroids are the fallback when that grid is missing. Everything is saved under
 * pipeline/.data/raw/ebirdst/ so a re-run is offline. The result goes to
 * pipeline/.data/paths/{code}.json and is copied to site/public/data/paths/ (db:export-site
 * copies it again after it clears that folder). A species S&T has no model for is listed at
 * the end and skipped.
 *
 * See shared/src/path.ts for what the path is, and when it is not drawn.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { migrantKind, type PathRange } from "@parava/shared";
import { Db } from "../db/duck.ts";
import { dbFile, defaultPaths, rawDir } from "../db/paths.ts";
import { DEFAULT_WINDOW, readRoutesFile } from "../routes/windows.ts";
import { assemblePath, bandDates, type Windowed } from "./assemble.ts";
import { nearWindow, readRanges, simplifyRange } from "./gpkg.ts";
import { copyPaths, pathsDir, writeUnmodelled } from "./publish.ts";
import { weeklyCentres } from "./raster.ts";
import { ST_VERSION, StClient } from "./st-api.ts";

/** The seasons whose ranges the map shades. */
const SHOWN_SEASONS: PathRange["season"][] = ["breeding", "nonbreeding", "resident"];

const { values } = parseArgs({
  options: {
    only: { type: "string" },
    all: { type: "boolean", default: false },
    refresh: { type: "boolean", default: false },
  },
});

if (!values.only && !values.all) {
  console.error("Say which species: --only code1,code2 or --all (every migrant)");
  process.exit(1);
}
const key = process.env.EBIRDST_KEY;
if (!key) {
  console.error(
    "EBIRDST_KEY is not set: add it to pipeline/.env (request one at https://ebird.org/st/request)",
  );
  process.exit(1);
}

const paths = defaultPaths();
const raw = rawDir(paths, "ebirdst", "files");
const out = pathsDir(paths);
mkdirSync(out, { recursive: true });
const st = new StClient(key, raw);

const base = await Db.open(dbFile(paths, "base"), { readOnly: true });
const checklist = await base.rows<{ code: string; status: string | null }>(`
  SELECT x.external_id AS code, i.migratory_status AS status
  FROM current_species s
  JOIN taxon_xref x ON x.taxon_id = s.taxon_id AND x.system = 'ebird'
  LEFT JOIN current_india_status i ON i.taxon_id = s.taxon_id
  ORDER BY s.sort_order`);
base.close();
const known = new Set(checklist.map((r) => r.code));
const statusOf = new Map(checklist.map((r) => [r.code, r.status]));
const handDrawn = new Map(readRoutesFile().species.map((s) => [s.code, s]));

/** The population a species' path follows: its own window, or its kind's default. */
function windowFor(code: string): { population: string; window: Windowed["window"] } | null {
  const own = handDrawn.get(code);
  if (own) return { population: own.population, window: own.window };
  const k = migrantKind(statusOf.get(code));
  return k ? DEFAULT_WINDOW[k.kind] : null;
}

let codes: string[];
if (values.only) {
  codes = values.only
    .split(",")
    .map((c) => c.trim())
    .filter(Boolean);
  const unknown = codes.filter((c) => !known.has(c));
  if (unknown.length) throw new Error(`not on the checklist: ${unknown.join(", ")}`);
} else {
  codes = checklist.filter((r) => migrantKind(r.status)).map((r) => r.code);
}

console.log(`eBird Status & Trends ${ST_VERSION}: ${codes.length} species`);
const missing: string[] = [];
const built = new Date().toISOString().slice(0, 10);
const text = (file: string | null) => (file ? readFileSync(file, "utf8") : null);

for (const [n, code] of codes.entries()) {
  if (values.refresh) rmSync(join(raw, String(ST_VERSION), code), { recursive: true, force: true });
  const keys = await st.list(code);
  if (keys.length === 0) {
    missing.push(code);
    console.log(`  [${n + 1}/${codes.length}] ${code}: no Status & Trends model`);
    continue;
  }
  const find = (test: (k: string) => boolean) => keys.find(test) ?? null;
  const get = async (k: string | null) => (k ? st.fetch(k) : null);
  const config = await get(find((k) => k.endsWith(`/${code}/config.json`)));
  const centroids = await get(find((k) => k.endsWith(`_centroids.csv`)));
  const stats = await get(find((k) => k.endsWith("/regional_stats.csv")));
  const gpkg = await get(
    find((k) => /_range_smooth_27km_\d{4}\.gpkg$/.test(k)) ??
      find((k) => /_range_smooth_\w+\.gpkg$/.test(k)) ??
      find((k) => /_range_raw_27km_\d{4}\.gpkg$/.test(k)),
  );
  // The weekly share of the population on the grid, for the window's centres
  const win = windowFor(code);
  let windowed: Windowed | null = null;
  const grid = win
    ? await get(find((k) => /weekly\/.+_proportion-population_median_27km_\d{4}\.tif$/.test(k)))
    : null;
  if (win && grid) {
    const buf = readFileSync(grid);
    windowed = {
      ...win,
      dates: bandDates(text(await get(find((k) => k.endsWith("/weekly/band-dates.csv"))))),
      centres: await weeklyCentres(
        buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
        win.window,
      ),
    };
  }
  // The areas the map draws (not the migration seasons'), simplified. The trust check sees
  // them whole; the file keeps only the polygons near the population's window.
  const ranges: PathRange[] = gpkg
    ? readRanges(gpkg)
        .filter((r) => SHOWN_SEASONS.includes(r.season))
        .map((r) => ({ season: r.season, coords: simplifyRange(r.coords) }))
    : [];

  const file = assemblePath({
    code,
    version: ST_VERSION,
    config: text(config),
    centroids: text(centroids),
    regionalStats: text(stats),
    ranges,
    windowed,
    built,
  });
  file.ranges = file.ranges
    .map((r) => ({ ...r, coords: nearWindow(r.coords, file.window) }))
    .filter((r) => r.coords.length > 0);
  writeFileSync(join(out, `${code}.json`), JSON.stringify(file));
  const kb = Math.round(JSON.stringify(file).length / 1024);
  const what = file.trust.ok ? "path" : `ranges only (${file.trust.reason})`;
  const who = file.population ? ` [${file.population}]` : " [world]";
  console.log(
    `  [${n + 1}/${codes.length}] ${code}: ${file.weeks.length} weeks, ${file.ranges.length} ranges, ${kb} KB${who}, ${what}`,
  );
}

writeUnmodelled(out, codes, missing);
// A species with no model any more has no file either
for (const code of missing) rmSync(join(out, `${code}.json`), { force: true });

const siteData = new URL("../../../site/public/data", import.meta.url).pathname;
if (existsSync(siteData)) {
  const copied = copyPaths(paths, siteData);
  console.log(`${copied} path files in ${join(siteData, "paths")}`);
} else {
  console.log("site/public/data doesn't exist yet: db:export-site will copy the paths");
}
if (missing.length)
  console.log(`no Status & Trends model for ${missing.length}: ${missing.join(", ")}`);
