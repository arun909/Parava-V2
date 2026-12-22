/**
 * "Where and when" as a registry entry (pipeline/src/features/index.ts lists `wherewhenFeature`).
 *
 * build    region_week, cell_week and a feature_status row per active species, from the cube
 * check    check.ts
 * publish  writes the where-when folder (pipeline/.data/where-when/, copied to
 *          site/public/data/where-when/ when that folder exists) and gives each species bundle a
 *          short summary: outings reporting it, the years, whether it moves within India
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { lit } from "../../db/duck.ts";
import { copyBuilt, wherewhenDir } from "../../wherewhen/publish.ts";
import { sensitiveOf } from "../cube.ts";
import type { Feature, FeatureContext } from "../feature.ts";
import { buildWherewhen, FEATURE, sensitiveFingerprint } from "./build.ts";
import { wherewhenChecks } from "./check.ts";
import { type WriteResult, type WwSpeciesRow, writeWhereWhen } from "./publish.ts";
import { WHEREWHEN_RULES, WHEREWHEN_VERSION } from "./rules.ts";

const repo = new URL("../../../..", import.meta.url).pathname;
const secs = (t0: number) => `${Math.round((performance.now() - t0) / 1000)} s`;

/** Every active species with an eBird code and its status (cube_taxa staged by sensitiveOf). */
async function speciesRows(ctx: FeatureContext): Promise<WwSpeciesRow[]> {
  await sensitiveOf(ctx);
  const rel = lit(ctx.releaseId);
  return ctx.db.rows<WwSpeciesRow & Record<string, unknown>>(`
    SELECT p.taxon_id AS "taxonId", t.ebird_code AS code, p.movement, s.status
    FROM species_profile p
    JOIN cube_taxa t ON t.taxon_id = p.taxon_id AND t.ebird_code IS NOT NULL
    JOIN feature_status s ON s.release_id = p.release_id AND s.taxon_id = p.taxon_id
      AND s.feature = ${lit(FEATURE)}
    WHERE p.release_id = ${rel}
    ORDER BY p.taxon_id`);
}

/** State names from the attached base database, if it is attached. */
async function stateNames(ctx: FeatureContext): Promise<((c: string) => string) | undefined> {
  try {
    const rows = await ctx.db.rows<{ code: string; name: string }>(
      "SELECT scope_code AS code, name_en AS name FROM base.scope WHERE kind = 'state'",
    );
    const m = new Map(rows.map((r) => [r.code, r.name]));
    return (c) => m.get(c) ?? c;
  } catch {
    return undefined;
  }
}

/** Write the where-when folder and copy it into `publicDir` (null: don't copy). */
export async function publishWhereWhen(
  ctx: FeatureContext,
  publicDir: string | null,
): Promise<WriteResult> {
  const t0 = performance.now();
  const sensitive = await sensitiveOf(ctx);
  const species = await speciesRows(ctx);
  const names = await stateNames(ctx);
  const out = wherewhenDir(ctx.paths);
  const r = await writeWhereWhen(ctx.db, ctx.releaseId, out, {
    species,
    sensitive,
    ...(names ? { stateName: names } : {}),
  });
  ctx.log(
    `    where-when ${r.years[0]}–${r.years[1]}: ${r.files} of ${species.length} birds with a file, ${r.moving} moving within India, in ${out} [${secs(t0)}]`,
  );
  if (publicDir && existsSync(publicDir))
    ctx.log(
      `    ${copyBuilt(out, publicDir, "where-when")} files copied to ${publicDir}/where-when`,
    );
  return r;
}

export function makeWherewhenFeature(o: { publicDir: string | null }): Feature {
  return {
    name: FEATURE,
    version: WHEREWHEN_VERSION,
    dependsOn: ["cube", "species_profile"],
    level: "species",
    rules: WHEREWHEN_RULES,
    tables: ["region_week", "cell_week"],
    fingerprint: async (ctx) => sensitiveFingerprint(await sensitiveOf(ctx)),
    build: async (ctx) => {
      const t0 = performance.now();
      const r = await buildWherewhen(ctx.db, ctx.releaseId, await sensitiveOf(ctx));
      ctx.log(
        `    wherewhen ${r.years[0]}–${r.years[1]}: ${Object.entries(r.statuses)
          .map(([s, n]) => `${n} ${s}`)
          .join(", ")} [${secs(t0)}]`,
      );
      return r.rows;
    },
    check: async (ctx) => wherewhenChecks(ctx.db, ctx.releaseId, await sensitiveOf(ctx)),
    publish: async (ctx) => {
      const r = await publishWhereWhen(ctx, o.publicDir);
      return new Map([...r.summary].map(([t, s]) => [t, s as unknown]));
    },
  };
}

/** The registered entry: publishes into the site's public data. */
export const wherewhenFeature: Feature = makeWherewhenFeature({
  publicDir: join(repo, "site", "public", "data"),
});
