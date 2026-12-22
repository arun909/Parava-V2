/**
 * Build, check and sample "this year vs normal" on its own, before it joins the registry:
 *
 *   PARAVA_DATA_DIR=<copy> bun pipeline/src/features/year_vs_normal/run.ts [release]
 *
 * Applies schema.sql if needed, then builds for the release (default: the one in effort_cube),
 * runs the feature's checks and the runner's completeness and result-row checks, and prints
 * status counts and a few examples. Writes nothing outside the database.
 */
import { Db, lit } from "../../db/duck.ts";
import { dbFile, defaultPaths } from "../../db/paths.ts";
import type { FeatureContext } from "../feature.ts";
import { completeness, resultRows } from "../runner.ts";
import { yearVsNormalFeature as f } from "./register.ts";
import { applyYvnSchema } from "./schema.ts";

const paths = defaultPaths();
const db = await Db.open(dbFile(paths, "derived"));
try {
  await db.run(`SET memory_limit = '${process.env.PARAVA_DUCKDB_MEMORY ?? "2500MB"}'`);
  await db.run(`SET threads = ${process.env.PARAVA_DUCKDB_THREADS ?? 2}`);
  await db.run(`SET temp_directory = ${lit(`${paths.dataDir}/tmp`)}`);
  if (await applyYvnSchema(db)) console.log("applied schema.sql");
  const releaseId =
    process.argv[2] ?? String(await db.value("SELECT max(release_id) FROM effort_cube"));
  const ctx: FeatureContext = { db, paths, releaseId, log: console.log, cache: new Map() };
  const t0 = performance.now();
  const rows = await f.build(ctx);
  console.log(
    `${f.name} ${f.version}: ${rows} rows [${Math.round((performance.now() - t0) / 1000)} s]`,
  );
  const checks = [
    ...(await f.check(ctx)),
    ...(await completeness(db, releaseId, [f])),
    ...(await resultRows(db, releaseId, [f])),
  ];
  for (const c of checks) console.log(`  ${c.ok ? "ok  " : "FAIL"} ${c.id}: ${c.detail}`);
  console.log(
    await db.rows(`SELECT status, count(*)::INTEGER AS n FROM feature_status
      WHERE release_id = ${lit(releaseId)} AND feature = ${lit(f.name)} GROUP BY 1 ORDER BY 1`),
  );
  const pub = (await f.publish?.(ctx)) ?? new Map();
  const sizes = [...pub.values()].map((v) => JSON.stringify(v).length).sort((a, b) => a - b);
  console.log(
    `published ${pub.size} results; JSON median ${sizes[sizes.length >> 1] ?? 0} B, max ${sizes.at(-1) ?? 0} B`,
  );
  if (!checks.every((c) => c.ok)) process.exitCode = 1;
} finally {
  db.close();
}
