/**
 * The L2 steps as registry entries: 'cube' (effort_cube, detect_cube) and 'species_profile'.
 * They wrap Phase 3's build (pipeline/src/cube/), split so each has its own feature_run row and
 * skip decision. cube:build still builds both in one go.
 */

import {
  buildDetect,
  buildEffort,
  buildProfile,
  fingerprints,
  readSensitive,
  type SensitiveByTaxon,
  sensitiveByTaxon,
  stageOutings,
  stageTaxa,
} from "../cube/build.ts";
import { type CubeReport, cubeChecks } from "../cube/check.ts";
import { CUBE_RULES, CUBE_VERSION, PROFILE_RULES, PROFILE_VERSION } from "../cube/rules.ts";
import { lit } from "../db/duck.ts";
import type { Feature, FeatureContext } from "./feature.ts";

async function memo<T>(ctx: FeatureContext, key: string, make: () => Promise<T>): Promise<T> {
  if (!ctx.cache.has(key)) ctx.cache.set(key, await make());
  return ctx.cache.get(key) as T;
}

/**
 * The active species (temp table cube_taxa) and the sensitive species by taxon, once per
 * refresh. A test that stages its own cube_taxa can put 'sensitive' in the cache first.
 */
export const sensitiveOf = (ctx: FeatureContext): Promise<SensitiveByTaxon> =>
  memo(ctx, "sensitive", async () => {
    await stageTaxa(ctx.db);
    return sensitiveByTaxon(ctx.db, readSensitive());
  });

const fps = async (ctx: FeatureContext) => {
  const s = await sensitiveOf(ctx);
  return memo(ctx, "cubeFingerprints", () => fingerprints(ctx.db, ctx.releaseId, s));
};

const checks = async (ctx: FeatureContext): Promise<CubeReport> => {
  const s = await sensitiveOf(ctx);
  return memo(ctx, "cubeChecks", () => cubeChecks(ctx.db, ctx.releaseId, s));
};

/** Delete the release's rows from the tables and commit (see buildCube on why it's separate). */
async function clear(ctx: FeatureContext, tables: string[]): Promise<void> {
  await ctx.db.run("BEGIN TRANSACTION");
  try {
    for (const t of tables)
      await ctx.db.run(`DELETE FROM ${t} WHERE release_id = ${lit(ctx.releaseId)}`);
    await ctx.db.run("COMMIT");
  } catch (e) {
    await ctx.db.run("ROLLBACK");
    throw e;
  }
}

async function inTransaction<T>(ctx: FeatureContext, fn: () => Promise<T>): Promise<T> {
  await ctx.db.run("BEGIN TRANSACTION");
  try {
    const r = await fn();
    await ctx.db.run("COMMIT");
    return r;
  } catch (e) {
    await ctx.db.run("ROLLBACK");
    throw e;
  }
}

const secs = (t0: number) => `${Math.round((performance.now() - t0) / 1000)} s`;

export const cubeFeature: Feature = {
  name: "cube",
  version: CUBE_VERSION,
  dependsOn: [],
  level: "base",
  rules: CUBE_RULES,
  tables: ["effort_cube", "detect_cube"],
  fingerprint: async (ctx) => (await fps(ctx)).cube,
  build: async (ctx) => {
    const sensitive = await sensitiveOf(ctx);
    ctx.cache.delete("cubeChecks");
    await clear(ctx, ["detect_cube", "effort_cube"]);
    return inTransaction(ctx, async () => {
      let t0 = performance.now();
      const { outings, leftOut } = await stageOutings(ctx.db, ctx.releaseId);
      ctx.log(`    outings: ${outings}; ${leftOut} left out for lacking a cell [${secs(t0)}]`);
      t0 = performance.now();
      const effort = await buildEffort(ctx.db, ctx.releaseId);
      ctx.log(`    effort_cube: ${effort} rows [${secs(t0)}]`);
      t0 = performance.now();
      const detect = await buildDetect(ctx.db, ctx.releaseId, sensitive);
      ctx.log(`    detect_cube: ${detect} rows [${secs(t0)}]`);
      await ctx.db.run("DROP TABLE cube_outing");
      return effort + detect;
    });
  },
  check: async (ctx) => (await checks(ctx)).checks.filter((c) => !c.id.startsWith("profile.")),
};

export const profileFeature: Feature = {
  name: "species_profile",
  version: PROFILE_VERSION,
  dependsOn: [],
  level: "base",
  rules: PROFILE_RULES,
  tables: ["species_profile"],
  fingerprint: async (ctx) => (await fps(ctx)).profile,
  build: async (ctx) => {
    const sensitive = await sensitiveOf(ctx);
    ctx.cache.delete("cubeChecks");
    return inTransaction(ctx, async () => {
      await ctx.db.run(`DELETE FROM species_profile WHERE release_id = ${lit(ctx.releaseId)}`);
      return buildProfile(ctx.db, ctx.releaseId, sensitive);
    });
  },
  check: async (ctx) => (await checks(ctx)).checks.filter((c) => c.id.startsWith("profile.")),
};
