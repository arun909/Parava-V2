/**
 * The state_species registry entry (version '1'). The integration step appends it to
 * pipeline/src/features/index.ts after cube and species_profile; until then run.ts uses it.
 */
import type { Feature } from "../feature.ts";
import { build } from "./build.ts";
import { checkStateSpecies } from "./check.ts";
import { publishStateSpecies } from "./publish.ts";
import { RULES, STATE_SPECIES_FEATURE, STATE_SPECIES_VERSION } from "./rules.ts";

export const stateSpeciesFeature: Feature = {
  name: STATE_SPECIES_FEATURE,
  version: STATE_SPECIES_VERSION,
  dependsOn: ["cube", "species_profile"],
  level: "species",
  rules: RULES,
  tables: ["state_species"],
  // It reads only the cube and the profile, whose fingerprints the runner folds in
  fingerprint: async () => STATE_SPECIES_FEATURE,
  build: (ctx) => build(ctx, STATE_SPECIES_VERSION),
  check: (ctx) => checkStateSpecies(ctx.db, ctx.releaseId, STATE_SPECIES_VERSION),
  publish: (ctx) => publishStateSpecies(ctx.db, ctx.releaseId),
};
