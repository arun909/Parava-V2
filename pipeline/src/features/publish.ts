/**
 * L4 of the eBird data plan (docs/Parava — eBird data plan.md, "Published files"): one bundle
 * per species with its profile and every species-level feature's status and result.
 *
 *   pipeline/.data/ebd-publish/<release>/index.json            stamp, features, species list
 *   pipeline/.data/ebd-publish/<release>/species/<slug>.json   EbdSpeciesBundle (shared/)
 *   pipeline/.data/ebd-publish/live.json                       which release the site has
 *
 * The live release's folder is copied to site/public/data/ebd/. Each release keeps its own
 * folder, so ebd:rollback only copies the older one back. db:export-site clears
 * site/public/data and copies the live folder again (copyEbd); restart a running dev server
 * after the first publish.
 *
 * Only derived results are written, never raw eBird records (eBird terms; Parava is
 * non-commercial).
 */
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type {
  EbdFeatureResult,
  EbdProfile,
  EbdPublishIndex,
  EbdSpeciesBundle,
  EbdStamp,
  FeatureStatus,
} from "@parava/shared";
import { type Db, lit } from "../db/duck.ts";
import type { Paths } from "../db/paths.ts";
import { sensitiveOf } from "./cube.ts";
import { districtFiles, writeDistrictFiles } from "./district_month/publish.ts";
import type { Feature, FeatureContext } from "./feature.ts";
import { pendingBuilds } from "./runner.ts";

export const publishRoot = (p: Paths): string => join(p.dataDir, "ebd-publish");
export const releaseDir = (p: Paths, releaseId: string): string => join(publishRoot(p), releaseId);
const liveFile = (p: Paths): string => join(publishRoot(p), "live.json");
/** The folder name under the site's public data. */
export const PUBLIC_NAME = "ebd";

export function readLive(p: Paths): string | null {
  try {
    return (JSON.parse(readFileSync(liveFile(p), "utf8")) as { release: string }).release;
  } catch {
    return null;
  }
}

const speciesFiles = (dir: string): number => {
  try {
    return readdirSync(join(dir, "species")).filter((f) => f.endsWith(".json")).length;
  } catch {
    return 0;
  }
};

/**
 * Copy the live release's bundles to publicDir/ebd, replacing what was there. Returns the
 * species files copied, 0 when nothing is published yet.
 */
export function copyEbd(p: Paths, publicDir: string): number {
  const live = readLive(p);
  if (!live || !existsSync(releaseDir(p, live))) {
    rmSync(join(publicDir, PUBLIC_NAME), { recursive: true, force: true });
    return 0;
  }
  return copyRelease(p, live, publicDir);
}

/**
 * Copy a release's bundles to publicDir/ebd without ever leaving it half-written: copy into
 * ebd.tmp beside it, then swap folders with renames. If the copy fails, the old folder stays.
 */
export function copyRelease(p: Paths, releaseId: string, publicDir: string): number {
  const to = join(publicDir, PUBLIC_NAME);
  const tmp = `${to}.tmp`;
  const old = `${to}.old`;
  rmSync(tmp, { recursive: true, force: true });
  rmSync(old, { recursive: true, force: true });
  mkdirSync(publicDir, { recursive: true });
  try {
    cpSync(releaseDir(p, releaseId), tmp, { recursive: true });
  } catch (e) {
    rmSync(tmp, { recursive: true, force: true });
    throw e;
  }
  const n = speciesFiles(tmp);
  if (existsSync(to)) renameSync(to, old);
  renameSync(tmp, to);
  rmSync(old, { recursive: true, force: true });
  return n;
}

/** Model versions from the release's last good builds. */
async function models(
  db: Db,
  releaseId: string,
  features: readonly Feature[],
): Promise<Record<string, string>> {
  const rows = await db.rows<{ feature: string; version: string }>(`
    SELECT feature, arg_max(version, started_at) AS version FROM feature_run
    WHERE release_id = ${lit(releaseId)} AND status = 'ok' GROUP BY feature`);
  const got = new Map(rows.map((r) => [r.feature, r.version]));
  return Object.fromEntries(
    features.filter((f) => got.has(f.name)).map((f) => [f.name, got.get(f.name) as string]),
  );
}

/**
 * Write the release's bundles to pipeline/.data/ebd-publish/<release>/, replacing the folder
 * whole (written aside, then swapped in). `slugs` maps taxon id to the site's slug (the eBird
 * code); a species without one uses its taxon id. Returns the species files written.
 */
export async function writeBundles(
  ctx: FeatureContext,
  features: readonly Feature[],
  slugs: Map<string, string>,
): Promise<number> {
  const { db, paths, releaseId } = ctx;
  const rel = lit(releaseId);
  const stamp: EbdStamp = {
    release: releaseId,
    builtAt: new Date().toISOString(),
    models: await models(db, releaseId, features),
  };
  const speciesFeatures = features.filter((f) => f.level === "species");
  const profile = await db.rows<{
    taxon_id: string;
    data_tier: EbdProfile["dataTier"];
    movement: string | null;
    n_records: number;
    first_year: number | null;
    last_year: number | null;
    n_states: number;
  }>(`
    SELECT taxon_id, data_tier, movement, n_records, first_year, last_year, n_states
    FROM species_profile WHERE release_id = ${rel} ORDER BY taxon_id`);
  if (!profile.length) throw new Error(`${releaseId} has no species_profile rows to publish`);

  const status = new Map<string, Map<string, EbdFeatureResult>>();
  for (const r of await db.rows<{
    feature: string;
    taxon_id: string;
    status: FeatureStatus;
    reason: string | null;
    model_version: string;
  }>(
    `SELECT feature, taxon_id, status, reason, model_version FROM feature_status WHERE release_id = ${rel}`,
  )) {
    if (!status.has(r.taxon_id)) status.set(r.taxon_id, new Map());
    status.get(r.taxon_id)?.set(r.feature, {
      status: r.status,
      reason: r.reason,
      modelVersion: r.model_version,
    });
  }
  const results = new Map<string, Map<string, unknown>>();
  for (const f of speciesFeatures) if (f.publish) results.set(f.name, await f.publish(ctx));

  const final = releaseDir(paths, releaseId);
  const tmp = `${final}.tmp`;
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(join(tmp, "species"), { recursive: true });
  const index: EbdPublishIndex = {
    stamp,
    features: speciesFeatures.map((f) => f.name),
    species: [],
  };
  for (const r of profile) {
    const slug = slugs.get(r.taxon_id) ?? r.taxon_id;
    const feats: Record<string, EbdFeatureResult> = {};
    for (const f of speciesFeatures) {
      const s = status.get(r.taxon_id)?.get(f.name);
      if (!s) throw new Error(`${f.name} has no status for ${r.taxon_id}: run ebd:refresh`);
      const result = results.get(f.name)?.get(r.taxon_id);
      feats[f.name] = result === undefined ? s : { ...s, result };
    }
    const bundle: EbdSpeciesBundle = {
      stamp,
      taxonId: r.taxon_id,
      slug,
      profile: {
        dataTier: r.data_tier,
        movement: r.movement,
        nRecords: Number(r.n_records),
        firstYear: r.first_year === null ? null : Number(r.first_year),
        lastYear: r.last_year === null ? null : Number(r.last_year),
        nStates: Number(r.n_states),
      },
      features: feats,
    };
    writeFileSync(join(tmp, "species", `${slug}.json`), JSON.stringify(bundle));
    index.species.push({ slug, taxonId: r.taxon_id, dataTier: r.data_tier });
  }
  // District calendars: districts/<code>.json and districts/index.json
  if (speciesFeatures.some((f) => f.name === "district_month"))
    writeDistrictFiles(tmp, await districtFiles(db, releaseId, stamp, await sensitiveOf(ctx)));
  writeFileSync(join(tmp, "index.json"), JSON.stringify(index));
  rmSync(final, { recursive: true, force: true });
  renameSync(tmp, final);
  return profile.length;
}

/** Make a release live: live.json, the copy in the site, and an ebd_publish row. */
export async function setLive(
  db: Db,
  p: Paths,
  releaseId: string,
  publicDir: string,
  action: "publish" | "rollback",
): Promise<number> {
  if (!existsSync(join(releaseDir(p, releaseId), "index.json")))
    throw new Error(`${releaseId} has no saved bundles in ${releaseDir(p, releaseId)}`);
  // Site copy first (swapped in whole); live.json and ebd_publish change only once it's in
  const n = copyRelease(p, releaseId, publicDir);
  mkdirSync(publishRoot(p), { recursive: true });
  const live = liveFile(p);
  writeFileSync(
    `${live}.tmp`,
    `${JSON.stringify({ release: releaseId, at: new Date().toISOString(), action })}\n`,
  );
  renameSync(`${live}.tmp`, live);
  await db.run(`
    INSERT INTO ebd_publish (release_id, published_at, action, n_files)
    VALUES (${lit(releaseId)}, current_timestamp::TIMESTAMP, ${lit(action)}, ${n})`);
  return n;
}

/**
 * ebd:publish: refuses a release whose last full refresh didn't pass its checks or has no
 * report. Writes the bundles and makes the release live.
 */
export async function publishRelease(
  ctx: FeatureContext,
  o: {
    features: readonly Feature[];
    slugs: Map<string, string>;
    publicDir: string;
    reportExists: boolean;
  },
): Promise<number> {
  const [run] = await ctx.db.rows<{ status: string }>(`
    SELECT status FROM pipeline_run
    WHERE kind = 'ebd-refresh' AND release_id = ${lit(ctx.releaseId)} AND only_feature IS NULL
    ORDER BY started_at DESC LIMIT 1`);
  if (!run) throw new Error(`${ctx.releaseId} has no full ebd:refresh yet; run one first`);
  if (run.status !== "ok")
    throw new Error(
      `${ctx.releaseId}'s last ebd:refresh is '${run.status}'; fix it before publishing`,
    );
  if (!o.reportExists) throw new Error(`no report for ${ctx.releaseId}; run ebd:refresh again`);
  // A later --only run must have passed too, and every step must be built and current
  const [latest] = await ctx.db.rows<{ status: string; only_feature: string | null }>(`
    SELECT status, only_feature FROM pipeline_run
    WHERE kind = 'ebd-refresh' AND release_id = ${lit(ctx.releaseId)}
    ORDER BY started_at DESC LIMIT 1`);
  if (latest && latest.status !== "ok")
    throw new Error(
      `${ctx.releaseId}'s last ebd:refresh${latest.only_feature ? ` --only ${latest.only_feature}` : ""} is '${latest.status}'; fix it before publishing`,
    );
  const pending = await pendingBuilds(ctx, o.features);
  if (pending.length)
    throw new Error(
      `${ctx.releaseId} isn't current: ${pending.map((x) => `${x.feature} (${x.why})`).join(", ")}; run ebd:refresh first`,
    );
  const n = await writeBundles(ctx, o.features, o.slugs);
  ctx.log(`  wrote ${n} species bundles to ${releaseDir(ctx.paths, ctx.releaseId)}`);
  return setLive(ctx.db, ctx.paths, ctx.releaseId, o.publicDir, "publish");
}

/**
 * ebd:rollback: put a release's bundles back. Uses its saved folder; rewrites it from L2 and L3
 * when the folder is gone but the rows are still there.
 */
export async function rollbackRelease(
  ctx: FeatureContext,
  o: { features: readonly Feature[]; slugs: Map<string, string>; publicDir: string },
): Promise<number> {
  if (!existsSync(join(releaseDir(ctx.paths, ctx.releaseId), "index.json"))) {
    const rows = await ctx.db.count(
      `SELECT count(*) FROM species_profile WHERE release_id = ${lit(ctx.releaseId)}`,
    );
    if (!rows)
      throw new Error(
        `${ctx.releaseId} has neither published files nor rows in the database; it can't be rolled back to`,
      );
    ctx.log(`  no saved files for ${ctx.releaseId}; writing them from the database`);
    await writeBundles(ctx, o.features, o.slugs);
  }
  return setLive(ctx.db, ctx.paths, ctx.releaseId, o.publicDir, "rollback");
}
