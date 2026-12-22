/**
 * Run arrival shift alone, before it is in the registry:
 *
 *   PARAVA_DATA_DIR=<copy> bun pipeline/src/features/arrival_shift/run.ts [release]
 *
 * Applies phenology's and this feature's schema.sql, then builds arrival_shift for the release
 * through the runner (--only, so the cube, profile and phenology builds are reused; phenology
 * must have been built first, e.g. with phenology/run.ts), runs its checks and prints status
 * counts. DuckDB is held to PARAVA_ARRIVAL_SHIFT_MEMORY (2500MB) and
 * PARAVA_ARRIVAL_SHIFT_THREADS (2).
 */
import { readFileSync } from "node:fs";
import { openDerived, pickRelease } from "../../cube/build.ts";
import { lit } from "../../db/duck.ts";
import { defaultPaths } from "../../db/paths.ts";
import { cubeFeature, profileFeature } from "../cube.ts";
import { phenologyFeature } from "../phenology/register.ts";
import { refreshRelease } from "../runner.ts";
import { arrivalShiftFeature } from "./register.ts";
import { applyArrivalShiftSchema } from "./schema.ts";

const p = defaultPaths();
const db = await openDerived(p);
try {
  await db.run(`SET memory_limit = ${lit(process.env.PARAVA_ARRIVAL_SHIFT_MEMORY ?? "2500MB")}`);
  await db.run(`SET threads = ${Number(process.env.PARAVA_ARRIVAL_SHIFT_THREADS ?? 2)}`);
  await db.run(readFileSync(new URL("../phenology/schema.sql", import.meta.url), "utf8"));
  if (await applyArrivalShiftSchema(db)) console.log("applied arrival_shift schema.sql");
  const releaseId = await pickRelease(db, process.argv[2]);
  console.log(`arrival_shift ${releaseId} (data: ${p.dataDir})`);
  const t0 = performance.now();
  const r = await refreshRelease(db, p, releaseId, {
    features: [cubeFeature, profileFeature, phenologyFeature, arrivalShiftFeature],
    only: "arrival_shift",
    force: true,
    log: console.log,
  });
  console.log(`done in ${Math.round((performance.now() - t0) / 1000)} s`);
  for (const c of r.checks) console.log(`  ${c.ok ? "ok  " : "FAIL"} ${c.id}: ${c.detail}`);
  const rel = lit(releaseId);
  console.table(
    await db.rows(`SELECT status, count(*)::INTEGER AS species FROM feature_status
      WHERE release_id = ${rel} AND feature = 'arrival_shift' GROUP BY 1 ORDER BY 1`),
  );
  console.table(
    await db.rows(`SELECT CASE WHEN scope_code = 'IN' THEN 'national' WHEN scope_code LIKE 'lat-%'
        THEN 'band' ELSE 'state' END AS kind, season, status, count(*)::INTEGER AS rows,
        round(avg(n_years), 1) AS avg_years FROM arrival_shift WHERE release_id = ${rel}
      GROUP BY ALL ORDER BY ALL`),
  );
  for (const t of ["arrival_shift", "arrival_shift_year", "region_year_week"])
    console.log(
      `  ${t}: ${await db.count(`SELECT count(*) FROM ${t} WHERE release_id = ${rel}`)} rows`,
    );
  if (!r.ok) process.exitCode = 1;
} finally {
  db.close();
}
