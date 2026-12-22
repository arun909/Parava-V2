/**
 * Build and check range_season alone, until the integration step adds it to the registry:
 *
 *   PARAVA_DATA_DIR=<data dir> bun pipeline/src/features/range_season/run.ts [release]
 *
 * Applies schema.sql (CREATE TABLE IF NOT EXISTS) to the derived database, then runs the
 * runner with --only range_season, reusing the last cube and species_profile builds, and
 * prints the checks and a few example results. PARAVA_DUCKDB_MEMORY and PARAVA_DUCKDB_THREADS
 * limit DuckDB.
 */
import { readFileSync } from "node:fs";
import { openDerived, pickRelease } from "../../cube/build.ts";
import { lit } from "../../db/duck.ts";
import { defaultPaths } from "../../db/paths.ts";
import { cubeFeature, profileFeature } from "../cube.ts";
import { refreshRelease } from "../runner.ts";
import { rangeSeasonFeature } from "./register.ts";

const paths = defaultPaths();
const db = await openDerived(paths);
try {
  if (process.env.PARAVA_DUCKDB_THREADS)
    await db.run(`SET threads = ${Number(process.env.PARAVA_DUCKDB_THREADS)}`);
  await db.run(readFileSync(new URL("./schema.sql", import.meta.url), "utf8"));
  const releaseId = await pickRelease(db, process.argv[2]);
  const t0 = performance.now();
  const r = await refreshRelease(db, paths, releaseId, {
    features: [cubeFeature, profileFeature, rangeSeasonFeature],
    only: rangeSeasonFeature.name,
    force: true,
    log: console.log,
  });
  console.log(`done in ${Math.round((performance.now() - t0) / 1000)} s`);
  for (const c of r.checks)
    console.log(`  ${c.ok ? "ok  " : "FAIL"} ${c.feature} ${c.id}: ${c.detail}`);
  const counts = await db.rows(`
    SELECT status, count(*)::INTEGER AS n FROM feature_status
    WHERE release_id = ${lit(releaseId)} AND feature = 'range_season' GROUP BY 1 ORDER BY 1`);
  console.log(JSON.stringify(counts));
  if (!r.ok) process.exitCode = 1;
} finally {
  db.close();
}
