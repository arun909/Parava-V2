/**
 * The coverage feature's registry entry; the integration step appends it to
 * pipeline/src/features/index.ts after 'cube'.
 *
 * Decision (2026-12-16): coverage describes districts and states, not species, so it is
 * registered as non-species (level 'base') and writes no feature_status rows. The completeness
 * check holds only species-level features, so it is left out of it, and the species bundles
 * don't carry 1,382 identical "district-level feature" entries. Its own checks (check.ts) do
 * what the runner's resultRows does for species features: only 'ok' and 'limited' rows.
 * If the registry gains a 'district' level, this is the first feature to move to it.
 *
 * Its L4 part is per district, not per species, so it has no `publish` (writeBundles calls that
 * for species-level features only): publishDistricts gives scope code → CoverageScopeResult for
 * the district bundles (districts/<code>.json), and the state rows for context.
 */
import type { Feature, FeatureContext } from "../feature.ts";
import { buildCoverage } from "./build.ts";
import { coverageChecks } from "./check.ts";
import { publishCoverage } from "./publish.ts";
import { COVERAGE_RULES, COVERAGE_VERSION } from "./rules.ts";

export const coverageFeature: Feature = {
  name: "coverage",
  version: COVERAGE_VERSION,
  dependsOn: ["cube"],
  level: "base",
  rules: COVERAGE_RULES,
  tables: ["coverage"],
  // Reads only effort_cube, which the 'cube' dependency's fingerprint covers
  fingerprint: async () => "effort_cube",
  build: async (ctx) => {
    await ctx.db.run("BEGIN TRANSACTION");
    try {
      const n = await buildCoverage(ctx.db, ctx.releaseId);
      await ctx.db.run("COMMIT");
      return n;
    } catch (e) {
      await ctx.db.run("ROLLBACK");
      throw e;
    }
  },
  check: (ctx) => coverageChecks(ctx.db, ctx.releaseId),
};

/** The district bundles' coverage part: scope code → result, districts and states. */
export const publishDistricts = (ctx: FeatureContext) => publishCoverage(ctx.db, ctx.releaseId);
