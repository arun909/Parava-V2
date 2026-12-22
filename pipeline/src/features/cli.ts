/**
 * eBird refresh commands (docs/Parava — eBird data plan.md, "Commands" and "Refresh routine"):
 *
 *   bun run ebd:refresh [release] [--only <feature>] [--force]
 *       load the release if it isn't loaded, then build the registered steps in order (cube,
 *       species_profile, features), skipping those unchanged since their last build; run every
 *       check; keep L2 and L3 for this release and one other; write the "what changed" report
 *       to pipeline/.data/ebd-reports/<release>.md and print it. Exits 1 if a check fails.
 *   bun run ebd:report [release]      print the newest report (or the release's)
 *   bun run ebd:publish [release]     write the species bundles and copy them into the site
 *   bun run ebd:rollback <release>    put an earlier release's bundles back on the site
 *
 * A release is named as in pipeline/sources.json ('ebird-ebd-relOct-2026'; 'relOct-2026' works
 * too). Without one, the latest loaded release (refresh) or the latest refreshed (publish).
 * Only one process can write the derived database at a time; DuckDB's lock enforces it.
 */
import { execSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { openDerived, pickRelease } from "../cube/build.ts";
import { load } from "../db/cli.ts";
import { Db, lit } from "../db/duck.ts";
import { findRelease, readManifest } from "../db/manifest.ts";
import { migrateAll } from "../db/migrate.ts";
import { dbFile, defaultPaths, type Paths } from "../db/paths.ts";
import { sensitiveOf } from "./cube.ts";
import type { FeatureContext } from "./feature.ts";
import { FEATURES } from "./index.ts";
import { publishRelease, readLive, releaseDir, rollbackRelease } from "./publish.ts";
import { gatherReport, readReport, renderReport, reportFile, writeReport } from "./report.ts";
import { previousRelease, pruneReleases, refreshRelease } from "./runner.ts";

const repo = new URL("../../..", import.meta.url).pathname;
const secs = (t0: number) => Math.round((performance.now() - t0) / 1000);

/** 'relOct-2026' → 'ebird-ebd-relOct-2026' when the manifest has that. */
export function releaseName(p: Paths, asked: string | undefined): string | undefined {
  if (!asked || asked.startsWith("ebird-ebd-")) return asked;
  try {
    return findRelease(readManifest(p), "ebird-ebd", `ebird-ebd-${asked}`).release_id;
  } catch {
    return asked;
  }
}

async function loaded(p: Paths, releaseId: string): Promise<boolean> {
  const db = await Db.open(dbFile(p, "derived"), { readOnly: true });
  try {
    return (
      (await db.count(
        `SELECT count(*) FROM source_load WHERE source_id = 'ebird-ebd' AND release_id = ${lit(releaseId)}`,
      )) > 0
    );
  } finally {
    db.close();
  }
}

const gitSha = (): string | null => {
  try {
    return execSync("git rev-parse --short HEAD", { cwd: repo }).toString().trim();
  } catch {
    return null;
  }
};

async function slugs(ctx: FeatureContext): Promise<Map<string, string>> {
  await sensitiveOf(ctx); // stages cube_taxa
  const rows = await ctx.db.rows<{ taxon_id: string; ebird_code: string }>(
    "SELECT taxon_id, ebird_code FROM cube_taxa WHERE ebird_code IS NOT NULL",
  );
  return new Map(rows.map((r) => [r.taxon_id, r.ebird_code]));
}

async function refresh(p: Paths, asked: string | undefined, only?: string, force?: boolean) {
  await migrateAll(p, console.log);
  const named = releaseName(p, asked);
  if (named && !(await loaded(p, named))) {
    console.log(`ebd:refresh: ${named} is not loaded; loading it (about 15 minutes)`);
    await load(p, "ebird-ebd", named);
  }
  const db = await openDerived(p);
  const t0 = performance.now();
  let runId = "";
  try {
    const releaseId = await pickRelease(db, named);
    runId = `ebd-refresh:${releaseId}:${new Date().toISOString()}`;
    await db.run(`
      INSERT INTO pipeline_run (run_id, started_at, git_sha, kind, release_id, only_feature, status)
      VALUES (${lit(runId)}, current_timestamp::TIMESTAMP, ${gitSha() ? lit(gitSha() as string) : "NULL"},
        'ebd-refresh', ${lit(releaseId)}, ${only ? lit(only) : "NULL"}, 'running')`);
    console.log(
      `ebd:refresh ${releaseId}${only ? ` --only ${only}` : ""}${force ? " --force" : ""}: ${FEATURES.length} registered steps`,
    );
    const cache = new Map<string, unknown>();
    const r = await refreshRelease(db, p, releaseId, { only, force, log: console.log, cache });
    const pruned = r.ok && !only ? await pruneReleases(db, releaseId, FEATURES, console.log) : [];
    const data = await gatherReport(db, {
      releaseId,
      previous: await previousRelease(db, releaseId),
      features: FEATURES,
      steps: r.steps,
      checks: r.checks,
      only: only ?? null,
      pruned,
    });
    const text = renderReport(data);
    const file = writeReport(p, releaseId, text);
    await db.run(`
      UPDATE pipeline_run SET status = ${lit(r.ok ? "ok" : "failed")}, report_file = ${lit(file)},
        finished_at = current_timestamp::TIMESTAMP
      WHERE run_id = ${lit(runId)}`);
    console.log(`\n${text}`);
    console.log(`report: ${file}`);
    console.log(
      r.ok
        ? `ebd:refresh done in ${secs(t0)} s. Read the report, then bun run ebd:publish ${releaseId}`
        : `ebd:refresh FAILED its checks after ${secs(t0)} s; see the report`,
    );
    if (!r.ok) process.exitCode = 1;
  } catch (e) {
    if (runId)
      await db.run(`
        UPDATE pipeline_run SET status = 'failed', finished_at = current_timestamp::TIMESTAMP
        WHERE run_id = ${lit(runId)}`);
    throw e;
  } finally {
    db.close();
  }
}

async function lastRefreshed(db: Db): Promise<string> {
  const [r] = await db.rows<{ release_id: string }>(`
    SELECT release_id FROM pipeline_run WHERE kind = 'ebd-refresh' AND status = 'ok'
    ORDER BY started_at DESC LIMIT 1`);
  if (!r) throw new Error("no ebd:refresh has passed yet; run bun run ebd:refresh first");
  return r.release_id;
}

async function publishOrRollback(
  p: Paths,
  what: "publish" | "rollback",
  asked: string | undefined,
  publicDir: string,
) {
  await migrateAll(p, () => {});
  const db = await openDerived(p);
  try {
    const releaseId = releaseName(p, asked) ?? (await lastRefreshed(db));
    const ctx: FeatureContext = { db, paths: p, releaseId, log: console.log, cache: new Map() };
    const s = await slugs(ctx);
    const before = readLive(p);
    const n =
      what === "publish"
        ? await publishRelease(ctx, {
            features: FEATURES,
            slugs: s,
            publicDir,
            reportExists: existsSync(reportFile(p, releaseId)),
          })
        : await rollbackRelease(ctx, { features: FEATURES, slugs: s, publicDir });
    console.log(
      `ebd:${what} ${releaseId}: ${n} species bundles in ${join(publicDir, "ebd")} (from ${releaseDir(p, releaseId)}; live before: ${before ?? "none"})`,
    );
    console.log(
      "Restart a running dev server if site/public/data/ebd is new; db:export-site keeps it.",
    );
  } finally {
    db.close();
  }
}

if (import.meta.main) {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      only: { type: "string" },
      force: { type: "boolean" },
      "public-dir": { type: "string" },
    },
  });
  const [cmd, release] = positionals;
  const p = defaultPaths();
  const publicDir = values["public-dir"] ?? join(repo, "site", "public", "data");
  switch (cmd) {
    case "refresh":
      await refresh(p, release, values.only, values.force);
      break;
    case "report": {
      const r = readReport(p, releaseName(p, release));
      if (!r) {
        console.error("No ebd:refresh report yet: run bun run ebd:refresh");
        process.exitCode = 1;
      } else console.log(`${r.text}\n(${r.file})`);
      break;
    }
    case "publish":
      await publishOrRollback(p, "publish", release, publicDir);
      break;
    case "rollback":
      if (!release) {
        console.error("usage: ebd:rollback <release>");
        process.exitCode = 1;
      } else await publishOrRollback(p, "rollback", release, publicDir);
      break;
    default:
      console.error(
        "usage: ebd:refresh [release] [--only <feature>] [--force] | ebd:report [release] | ebd:publish [release] | ebd:rollback <release>",
      );
      process.exitCode = 1;
  }
}
