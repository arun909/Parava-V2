/**
 * Build and check coverage for one release on its own, before it is in the registry:
 *
 *   PARAVA_DATA_DIR=<dir> bun pipeline/src/features/coverage/run.ts [release_id]
 *
 * Applies schema.sql when the coverage table lacks its columns, then runs the feature through
 * the runner with --only coverage (so a feature_run row is written and the cube is reused
 * without rerunning its checks), prints the checks and a summary. Writes only the coverage
 * table and feature_run in PARAVA_DATA_DIR's derived database. Once the integration step has
 * registered it, `bun run ebd:refresh --only coverage` does the same.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Db, lit } from "../../db/duck.ts";
import { dbFile, defaultPaths } from "../../db/paths.ts";
import { cubeFeature } from "../cube.ts";
import { refreshRelease } from "../runner.ts";
import { coverageFeature } from "./register.ts";

const paths = defaultPaths();
const db = await Db.open(dbFile(paths, "derived"));
try {
  await db.run(`SET memory_limit = '${process.env.PARAVA_DUCKDB_MEMORY ?? "2500MB"}'`);
  await db.run(`SET threads = ${Number(process.env.PARAVA_DUCKDB_THREADS ?? 2)}`);
  await db.run(`SET temp_directory = ${lit(join(paths.dataDir, "duckdb-tmp"))}`);
  const has = await db.count(
    "SELECT count(*) FROM information_schema.columns WHERE table_name = 'coverage' AND column_name = 'gap_rank'",
  );
  if (!has) {
    console.log("applying coverage/schema.sql");
    await db.run(readFileSync(new URL("./schema.sql", import.meta.url), "utf8"));
  }
  const releaseId =
    process.argv[2] ??
    ((await db.value(
      "SELECT release_id FROM source_load WHERE source_id = 'ebird-ebd' ORDER BY loaded_at DESC LIMIT 1",
    )) as string | undefined);
  if (!releaseId) throw new Error("no eBird release loaded");
  console.log(`coverage for ${releaseId} in ${paths.dataDir}`);
  const t0 = performance.now();
  // The cube is reused as built; its own checks belong to a full refresh
  const cube = { ...cubeFeature, check: async () => [] };
  const r = await refreshRelease(db, paths, releaseId, {
    features: [cube, coverageFeature],
    only: "coverage",
    force: true,
    log: console.log,
  });
  for (const c of r.checks) console.log(`  ${c.ok ? "ok  " : "FAIL"} ${c.id}: ${c.detail}`);
  console.log(
    `${r.ok ? "all checks pass" : "CHECKS FAILED"} [${Math.round(performance.now() - t0)} ms]`,
  );
  if (!r.ok) process.exitCode = 1;
} finally {
  db.close();
}
