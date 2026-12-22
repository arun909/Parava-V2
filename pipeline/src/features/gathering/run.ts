/**
 * Build and check only the 'gathering' feature, until the integration step registers it in
 * features/index.ts (then `bun run ebd:refresh --only gathering` does this):
 *
 *   PARAVA_DATA_DIR=<data dir> bun pipeline/src/features/gathering/run.ts [release] [--force]
 *
 * Applies schema.sql first when the database still has 004's gathering table. cube and
 * species_profile must already be built for the release (they are reused, not rebuilt).
 */
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { openDerived, pickRelease } from "../../cube/build.ts";
import { defaultPaths } from "../../db/paths.ts";
import { cubeFeature, profileFeature } from "../cube.ts";
import { refreshRelease } from "../runner.ts";
import { publishGathering } from "./publish.ts";
import { gatheringFeature } from "./register.ts";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { force: { type: "boolean" }, threads: { type: "string" } },
});

const paths = defaultPaths();
const db = await openDerived(paths);
try {
  await db.run(`SET threads = ${Number(values.threads ?? process.env.PARAVA_DUCKDB_THREADS ?? 2)}`);
  const hasNew = await db.count(
    "SELECT count(*) FROM information_schema.columns WHERE table_name = 'gathering' AND column_name = 'big_flock'",
  );
  if (!hasNew) {
    console.log("applying gathering/schema.sql");
    await db.run(readFileSync(new URL("./schema.sql", import.meta.url), "utf8"));
  }
  const releaseId = await pickRelease(db, positionals[0]);
  const t0 = performance.now();
  const r = await refreshRelease(db, paths, releaseId, {
    features: [cubeFeature, profileFeature, gatheringFeature],
    only: gatheringFeature.name,
    force: values.force,
    log: console.log,
  });
  console.log(`done in ${Math.round((performance.now() - t0) / 100) / 10} s`);
  for (const c of r.checks)
    console.log(`  ${c.ok ? "ok  " : "FAIL"} ${c.feature} ${c.id}: ${c.detail}`);
  const published = await publishGathering(db, releaseId);
  console.log(`publish: ${published.size} species with a result`);
  if (!r.ok) process.exitCode = 1;
} finally {
  db.close();
}
