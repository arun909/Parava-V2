/**
 * The district calendar's registry entry. The integration step appends it to
 * pipeline/src/features/index.ts, after cube and species_profile.
 */
import { createHash } from "node:crypto";
import { sensitiveOf } from "../cube.ts";
import type { Feature } from "../feature.ts";
import { applySchema, buildDistrictMonth, FEATURE, TABLES } from "./build.ts";
import { districtMonthChecks } from "./check.ts";
import { speciesResults } from "./publish.ts";
import { DISTRICT_MONTH_RULES, DM_VERSION } from "./rules.ts";

/** The registry's model_version for district_month. */
export const VERSION = DM_VERSION;

export const districtMonthFeature: Feature = {
  name: FEATURE,
  version: VERSION,
  dependsOn: ["cube", "species_profile"],
  level: "species",
  rules: DISTRICT_MONTH_RULES,
  tables: TABLES,
  // Besides the cube and profile it reads only eBird's sensitive species rules
  fingerprint: async (ctx) =>
    createHash("sha256")
      .update(JSON.stringify([...(await sensitiveOf(ctx))].sort(([a], [b]) => a.localeCompare(b))))
      .digest("hex")
      .slice(0, 16),
  build: async (ctx) => {
    if (await applySchema(ctx.db)) ctx.log("    applied district_month/schema.sql");
    const r = await buildDistrictMonth(
      ctx.db,
      ctx.releaseId,
      await sensitiveOf(ctx),
      VERSION,
      ctx.log,
    );
    ctx.log(
      `    ${r.rows} species rows, ${r.summaryRows} summary rows, ${r.districts} districts, ${r.years.join("–")}; status ${JSON.stringify(r.status)}`,
    );
    return r.rows + r.summaryRows;
  },
  check: async (ctx) => districtMonthChecks(ctx.db, ctx.releaseId, await sensitiveOf(ctx)),
  publish: async (ctx) => speciesResults(ctx.db, ctx.releaseId, await sensitiveOf(ctx)),
};
