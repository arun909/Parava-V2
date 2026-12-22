/**
 * Build and publish "Where and when" alone, what wherewhen:build runs:
 *
 *   bun pipeline/src/features/wherewhen/run.ts [release] [--force] [--no-site]
 *
 * Runs the eBird refresh with --only wherewhen (the cube and profile must be built: run
 * ebd:refresh once), prints its checks, then writes pipeline/.data/where-when/ and copies it to
 * site/public/data/where-when/ (unless --no-site, or the site has no public data yet; then
 * db:export-site copies it). Restart a running dev server after the first build.
 * PARAVA_DUCKDB_MEMORY and PARAVA_DUCKDB_THREADS cap DuckDB.
 */
import { join } from "node:path";
import { parseArgs } from "node:util";
import { openDerived, pickRelease } from "../../cube/build.ts";
import { lit } from "../../db/duck.ts";
import { migrateAll } from "../../db/migrate.ts";
import { defaultPaths } from "../../db/paths.ts";
import { releaseName } from "../cli.ts";
import type { Feature, FeatureContext } from "../feature.ts";
import { FEATURES } from "../index.ts";
import { refreshRelease } from "../runner.ts";
import { FEATURE } from "./build.ts";
import { publishWhereWhen, wherewhenFeature } from "./register.ts";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { force: { type: "boolean" }, "no-site": { type: "boolean" } },
});
const repo = new URL("../../../..", import.meta.url).pathname;
const p = defaultPaths();
await migrateAll(p, () => {});
const db = await openDerived(p);
try {
  if (process.env.PARAVA_DUCKDB_THREADS)
    await db.run(`SET threads = ${Number(process.env.PARAVA_DUCKDB_THREADS)}`);
  const releaseId = await pickRelease(db, releaseName(p, positionals[0]));
  const features: Feature[] = FEATURES.some((f) => f.name === FEATURE)
    ? [...FEATURES]
    : [...FEATURES, wherewhenFeature];
  const cache = new Map<string, unknown>();
  const t0 = performance.now();
  console.log(`wherewhen:build ${releaseId}`);
  const r = await refreshRelease(db, p, releaseId, {
    features,
    only: FEATURE,
    force: values.force,
    log: console.log,
    cache,
  });
  for (const c of r.checks)
    console.log(`  ${c.ok ? "ok  " : "FAIL"} ${c.feature}: ${c.id}: ${c.detail}`);
  const ctx: FeatureContext = { db, paths: p, releaseId, log: console.log, cache };
  const status = await db.rows<{ status: string; n: number }>(`
    SELECT status, count(*)::INTEGER AS n FROM feature_status
    WHERE release_id = ${lit(releaseId)} AND feature = ${lit(FEATURE)} GROUP BY 1 ORDER BY 1`);
  console.log(`  statuses: ${status.map((s) => `${s.n} ${s.status}`).join(", ")}`);
  await publishWhereWhen(ctx, values["no-site"] ? null : join(repo, "site", "public", "data"));
  console.log(`done in ${Math.round((performance.now() - t0) / 1000)} s`);
  if (!r.ok) process.exitCode = 1;
} finally {
  db.close();
}
