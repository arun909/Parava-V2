/**
 * Build migration routes for the species in content/flyways/routes.json, or for every
 * migrant on the checklist.
 *
 *   bun run routes:build                     every species in the list
 *   bun run routes:build --only amufal1,bahgoo
 *   bun run routes:build --all               every species whose national status is migratory
 *   bun run routes:build --release gbif-map-2026-11-25   reuse tiles already on disk
 *
 * For each species and month: GBIF records gridded at 1.4° (all years), divided against all
 * bird records in the same squares and month (see centre.ts), averaged into one centre point.
 * Writes route_week in the derived database (week48 = the month's middle week). Tiles are
 * saved to pipeline/.data/raw/gbif-map/<release>/, so re-running the same release is offline.
 *
 * About 50 tile requests per species plus 48 for the shared bird baseline.
 *
 * With --all, a species in routes.json keeps its hand-drawn window; any other gets a default
 * window for its kind (DEFAULT_WINDOW below). The defaults are broad and unreviewed: a species
 * whose Indian birds come from (or go to) Africa or East Asia needs its own entry. A species
 * GBIF can't match is skipped and listed at the end instead of stopping the run. A full run
 * is about 450 species × 48 tiles, a couple of hours at GBIF's pace; pass the same --release
 * to resume from the tiles already on disk.
 */
import { parseArgs } from "node:util";
import { type BBox, migrantKind } from "@parava/shared";
import { Db, lit } from "../db/duck.ts";
import { migrateAll } from "../db/migrate.ts";
import { dbFile, defaultPaths, rawDir } from "../db/paths.ts";
import { type Bins, centre } from "./centre.ts";
import { AVES_KEY, gbifSpeciesKey, monthBins } from "./gbif-map.ts";
import { DEFAULT_WINDOW, type RouteSpec, readRoutesFile } from "./windows.ts";

const { values } = parseArgs({
  options: {
    only: { type: "string" },
    release: { type: "string" },
    all: { type: "boolean", default: false },
  },
});

const paths = defaultPaths();
const routesFile = readRoutesFile();
const listed = routesFile.species;
/** GBIF names for species on the default window (their eBird name is newer than GBIF's). */
const gbifNames = routesFile.gbifNames ?? {};

const release = values.release ?? `gbif-map-${new Date().toISOString().slice(0, 10)}`;
const raw = rawDir(paths, "gbif-map", release);
const midWeek = (month: number) => (month - 1) * 4 + 3; // days 15-21

await migrateAll(paths, () => {});
const base = await Db.open(dbFile(paths, "base"), { readOnly: true });
type Taxon = { code: string; taxon_id: string; sci_name: string; status: string | null };
const checklist = await base.rows<Taxon>(`
  SELECT x.external_id AS code, s.taxon_id, s.sci_name, i.migratory_status AS status
  FROM current_species s
  JOIN taxon_xref x ON x.taxon_id = s.taxon_id AND x.system = 'ebird'
  LEFT JOIN current_india_status i ON i.taxon_id = s.taxon_id
  ORDER BY s.sort_order`);
const taxa = new Map(checklist.map((r) => [r.code, r]));
base.close();

let specs: RouteSpec[] = listed;
if (values.all) {
  const byCode = new Map(listed.map((s) => [s.code, s]));
  specs = checklist.flatMap((t): RouteSpec[] => {
    const own = byCode.get(t.code);
    if (own) return [own];
    const k = migrantKind(t.status);
    if (!k) return [];
    const gbifName = gbifNames[t.code];
    return [{ code: t.code, ...DEFAULT_WINDOW[k.kind], ...(gbifName ? { gbifName } : {}) }];
  });
}
if (values.only) {
  const only = values.only.split(",");
  specs = specs.filter((s) => only.includes(s.code));
}
if (specs.length === 0) throw new Error("no species to build");

console.log(`release ${release}, ${specs.length} species, tiles in ${raw}`);

// The baseline is shared, so cache it per month across species (same tiles for every window
// in the pilot: everything sits in the eastern hemisphere)
const effortCache = new Map<string, Bins>();
async function effort(month: number, window: BBox): Promise<Bins> {
  const k = `${month}:${window.join(",")}`;
  let b = effortCache.get(k);
  if (!b) {
    b = await monthBins(raw, AVES_KEY, month, window);
    effortCache.set(k, b);
  }
  return b;
}

interface Row {
  taxonId: string;
  population: string;
  month: number;
  lon: number;
  lat: number;
  nRecords: number;
  nBins: number;
}
const rows: Row[] = [];

const skipped: string[] = [];
for (const [n, s] of specs.entries()) {
  const t = taxa.get(s.code);
  if (!t) throw new Error(`${s.code} is not on the checklist`);
  let key: number;
  let matched: string;
  try {
    ({ key, matched } = await gbifSpeciesKey(s.gbifName ?? t.sci_name));
  } catch (e) {
    if (!values.all) throw e;
    skipped.push(`${s.code}: ${(e as Error).message}`);
    continue;
  }
  const line: string[] = [];
  for (let m = 1; m <= 12; m++) {
    const c = centre(await monthBins(raw, key, m, s.window), await effort(m, s.window), s.window);
    if (!c) {
      line.push(`${m}:-`);
      continue;
    }
    rows.push({ taxonId: t.taxon_id, population: s.population, month: m, ...c });
    line.push(`${m}:${c.lat.toFixed(0)}N${c.lon.toFixed(0)}E/${c.nRecords}`);
  }
  console.log(`  [${n + 1}/${specs.length}] ${s.code} (${matched}, GBIF ${key}) ${line.join(" ")}`);
}

const db = await Db.open(dbFile(paths, "derived"));
try {
  await db.run("BEGIN");
  const ids = [...new Set(rows.map((r) => lit(r.taxonId)))];
  if (ids.length) {
    await db.run(`DELETE FROM route_week WHERE taxon_id IN (${ids.join(", ")})
                  AND source = 'gbif-map'`);
  }
  for (const r of rows) {
    await db.run(`INSERT INTO route_week
      (taxon_id, population, week48, lon, lat, source, n_records, n_bins, release_id)
      VALUES (${lit(r.taxonId)}, ${lit(r.population)}, ${midWeek(r.month)},
              ${r.lon.toFixed(3)}, ${r.lat.toFixed(3)}, 'gbif-map', ${r.nRecords}, ${r.nBins},
              ${lit(release)})`);
  }
  await db.run(`INSERT OR REPLACE INTO source_load (release_id, source_id, file_name, loaded_at, notes)
    VALUES (${lit(release)}, 'gbif-map', NULL, current_timestamp::TIMESTAMP,
            ${lit(`Monthly range centres for ${specs.length - skipped.length} species from GBIF map tiles`)})`);
  await db.run("COMMIT");
} catch (e) {
  await db.run("ROLLBACK");
  throw e;
} finally {
  db.close();
}
console.log(`wrote ${rows.length} route points`);
if (skipped.length) {
  console.log(`skipped ${skipped.length} (add gbifName in routes.json to fix):`);
  for (const line of skipped) console.log(`  ${line}`);
}
