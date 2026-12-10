/**
 * Build migration routes for the pilot species in content/flyways/routes.json.
 *
 *   bun run routes:build                     every species in the list
 *   bun run routes:build --only amufal1,bahgoo
 *   bun run routes:build --release gbif-map-2026-11-25   reuse tiles already on disk
 *
 * For each species and month: GBIF records gridded at 1.4° (all years), divided against all
 * bird records in the same squares and month (see centre.ts), averaged into one centre point.
 * Writes route_week in the derived database (week48 = the month's middle week). Tiles are
 * saved to pipeline/.data/raw/gbif-map/<release>/, so re-running the same release is offline.
 *
 * About 50 tile requests per species plus 48 for the shared bird baseline.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import type { BBox } from "@parava/shared";
import { Db, lit } from "../db/duck.ts";
import { migrateAll } from "../db/migrate.ts";
import { dbFile, defaultPaths, rawDir } from "../db/paths.ts";
import { type Bins, centre } from "./centre.ts";
import { AVES_KEY, gbifSpeciesKey, monthBins } from "./gbif-map.ts";

interface RouteSpec {
  code: string;
  population: string;
  window: BBox;
  gbifName?: string;
}

const { values } = parseArgs({
  options: { only: { type: "string" }, release: { type: "string" } },
});

const paths = defaultPaths();
const repo = new URL("../../..", import.meta.url).pathname;
const specs = (
  JSON.parse(readFileSync(join(repo, "content", "flyways", "routes.json"), "utf8")) as {
    species: RouteSpec[];
  }
).species.filter((s) => !values.only || values.only.split(",").includes(s.code));
if (specs.length === 0) throw new Error("no species to build");

const release = values.release ?? `gbif-map-${new Date().toISOString().slice(0, 10)}`;
const raw = rawDir(paths, "gbif-map", release);
const midWeek = (month: number) => (month - 1) * 4 + 3; // days 15-21

await migrateAll(paths, () => {});
const base = await Db.open(dbFile(paths, "base"), { readOnly: true });
const taxa = new Map(
  (
    await base.rows<{ code: string; taxon_id: string; sci_name: string }>(`
      SELECT x.external_id AS code, s.taxon_id, s.sci_name
      FROM current_species s JOIN taxon_xref x ON x.taxon_id = s.taxon_id AND x.system = 'ebird'`)
  ).map((r) => [r.code, r]),
);
base.close();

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

for (const s of specs) {
  const t = taxa.get(s.code);
  if (!t) throw new Error(`${s.code} is not on the checklist`);
  const { key, matched } = await gbifSpeciesKey(s.gbifName ?? t.sci_name);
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
  console.log(`  ${s.code} (${matched}, GBIF ${key}) ${line.join(" ")}`);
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
            ${lit(`Monthly range centres for ${specs.length} pilot species from GBIF map tiles`)})`);
  await db.run("COMMIT");
} catch (e) {
  await db.run("ROLLBACK");
  throw e;
} finally {
  db.close();
}
console.log(`wrote ${rows.length} route points`);
