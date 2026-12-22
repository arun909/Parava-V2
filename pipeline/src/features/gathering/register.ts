/**
 * The 'gathering' feature's registry entry. The integration step appends it to
 * pipeline/src/features/index.ts (after cube and species_profile) and turns schema.sql into a
 * numbered migration.
 */
import type { SensitiveRule } from "@parava/shared";
import { sensitiveOf } from "../cube.ts";
import type { Feature } from "../feature.ts";
import { buildGathering, FEATURE_NAME } from "./build.ts";
import { gatheringChecks } from "./check.ts";
import { publishGathering } from "./publish.ts";
import { GATHERING_RULES, GATHERING_VERSION } from "./rules.ts";

/** Hidden everywhere, all year: no record of the species can reach the cube. */
export const hiddenEverywhere = (rules: SensitiveRule[]): boolean =>
  rules.some((r) => r.states === "all" && !r.from && !r.to);

export const gatheringFeature: Feature = {
  name: FEATURE_NAME,
  version: GATHERING_VERSION,
  dependsOn: ["cube", "species_profile"],
  level: "species",
  rules: GATHERING_RULES,
  tables: ["gathering"],
  // Reads only the cube and the profile, which the dependencies' fingerprints cover
  fingerprint: async () => "cube-only",
  build: async (ctx) => {
    const sensitive = await sensitiveOf(ctx);
    const hidden = new Set([...sensitive].filter(([, r]) => hiddenEverywhere(r)).map(([t]) => t));
    const r = await buildGathering(ctx.db, ctx.releaseId, {
      version: gatheringFeature.version,
      hidden,
      log: ctx.log,
    });
    ctx.log(
      `    statuses: ${Object.entries(r.status)
        .map(([s, n]) => `${s} ${n}`)
        .join(", ")}`,
    );
    return r.rows;
  },
  check: (ctx) => gatheringChecks(ctx.db, ctx.releaseId),
  publish: (ctx) => publishGathering(ctx.db, ctx.releaseId),
};
