/**
 * Run the district calendar alone on a database, until the integration step adds it to the
 * registry: PARAVA_DATA_DIR=<data folder> bun pipeline/src/features/district_month/run.ts [release] [--force]
 * Builds district_month through the runner (reusing the cube and profile's last builds) and
 * prints its checks. PARAVA_DUCKDB_MEMORY and PARAVA_DUCKDB_THREADS cap DuckDB.
 */
import { openDerived, pickRelease } from "../../cube/build.ts";
import { defaultPaths } from "../../db/paths.ts";
import { cubeFeature, profileFeature } from "../cube.ts";
import { refreshRelease } from "../runner.ts";
import { districtMonthFeature } from "./register.ts";

const p = defaultPaths();
const db = await openDerived(p);
try {
  if (process.env.PARAVA_DUCKDB_THREADS)
    await db.run(`SET threads = ${Number(process.env.PARAVA_DUCKDB_THREADS)}`);
  const releaseId = await pickRelease(
    db,
    process.argv.slice(2).find((a) => !a.startsWith("--")),
  );
  console.log(`district_month on ${releaseId} (${p.dataDir})`);
  const t0 = performance.now();
  const r = await refreshRelease(db, p, releaseId, {
    features: [cubeFeature, profileFeature, districtMonthFeature],
    only: districtMonthFeature.name,
    force: process.argv.includes("--force"),
    log: console.log,
  });
  for (const s of r.steps)
    console.log(`  ${s.feature}: ${s.action} (${s.why}), ${s.rows} rows, ${s.seconds} s`);
  for (const c of r.checks.filter((c) => c.feature !== "cube" && c.feature !== "species_profile"))
    console.log(`  ${c.ok ? "ok  " : "FAIL"} ${c.id}: ${c.detail}`);
  console.log(
    `done in ${Math.round((performance.now() - t0) / 1000)} s; ${r.ok ? "all checks pass" : "CHECKS FAILED"}`,
  );
  if (!r.ok) process.exitCode = 1;
} finally {
  db.close();
}
