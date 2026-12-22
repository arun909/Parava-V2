/**
 * The registry entry for arrival and departure. The integration step appends it to
 * pipeline/src/features/index.ts after cube and species_profile, and turns schema.sql into a
 * numbered migration.
 */
import type { Feature } from "../feature.ts";
import { buildPhenology } from "./build.ts";
import { phenologyChecks } from "./check.ts";
import { publishPhenology } from "./publish.ts";
import { PHENOLOGY_RULES, PHENOLOGY_VERSION } from "./rules.ts";

export const phenologyFeature: Feature = {
  name: "phenology",
  version: PHENOLOGY_VERSION,
  dependsOn: ["cube", "species_profile"],
  level: "species",
  rules: PHENOLOGY_RULES,
  tables: ["phenology", "phenology_flag"],
  // Reads only the cube and the profile, which the dependencies' fingerprints cover
  fingerprint: async () => "cube+profile",
  build: buildPhenology,
  check: (ctx) => phenologyChecks(ctx.db, ctx.releaseId),
  publish: publishPhenology,
};
