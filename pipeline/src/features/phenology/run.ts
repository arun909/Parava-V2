/**
 * Run arrival and departure alone, before it is in the registry:
 *
 *   PARAVA_DATA_DIR=<copy> bun pipeline/src/features/phenology/run.ts [release]
 *
 * Applies schema.sql, then builds phenology for the release through the runner (--only, so the
 * cube and profile builds are reused), runs its checks and prints status counts. DuckDB is held
 * to PARAVA_PHENOLOGY_MEMORY (2500MB) and PARAVA_PHENOLOGY_THREADS (2).
 */
import { readFileSync } from "node:fs";
import { openDerived, pickRelease } from "../../cube/build.ts";
import { lit } from "../../db/duck.ts";
import { defaultPaths } from "../../db/paths.ts";
import { cubeFeature, profileFeature } from "../cube.ts";
import { refreshRelease } from "../runner.ts";
import { phenologyFeature } from "./register.ts";

const p = defaultPaths();
const db = await openDerived(p);
try {
  await db.run(`SET memory_limit = ${lit(process.env.PARAVA_PHENOLOGY_MEMORY ?? "2500MB")}`);
  await db.run(`SET threads = ${Number(process.env.PARAVA_PHENOLOGY_THREADS ?? 2)}`);
  await db.run(readFileSync(new URL("./schema.sql", import.meta.url), "utf8"));
  const releaseId = await pickRelease(db, process.argv[2]);
  console.log(`phenology ${releaseId} (data: ${p.dataDir})`);
  const t0 = performance.now();
  const r = await refreshRelease(db, p, releaseId, {
    features: [cubeFeature, profileFeature, phenologyFeature],
    only: "phenology",
    force: true,
    log: console.log,
  });
  console.log(`done in ${Math.round((performance.now() - t0) / 1000)} s`);
  for (const c of r.checks) console.log(`  ${c.ok ? "ok  " : "FAIL"} ${c.id}: ${c.detail}`);
  console.table(
    await db.rows(`SELECT status, count(*)::INTEGER AS species FROM feature_status
      WHERE release_id = ${lit(releaseId)} AND feature = 'phenology' GROUP BY 1 ORDER BY 1`),
  );
  console.table(
    await db.rows(`SELECT CASE WHEN scope_code = 'IN' THEN 'national' WHEN scope_code LIKE 'lat-%' THEN 'band'
        WHEN length(scope_code) > 5 THEN 'district' ELSE 'state' END AS kind, status,
        count(*)::INTEGER AS rows FROM phenology WHERE release_id = ${lit(releaseId)} GROUP BY ALL ORDER BY ALL`),
  );
  if (!r.ok) process.exitCode = 1;
} finally {
  db.close();
}
