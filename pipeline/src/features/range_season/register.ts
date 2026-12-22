/**
 * Registry entry for "Two homes" (range_season). The integration step appends it to
 * FEATURES in pipeline/src/features/index.ts, after cube and species_profile.
 */
import type { Feature } from "../feature.ts";
import { build, RESULT_TABLES } from "./build.ts";
import { check } from "./check.ts";
import { publish } from "./publish.ts";
import { FEATURE_NAME, RANGE_SEASON_RULES, RANGE_SEASON_VERSION } from "./rules.ts";

export const rangeSeasonFeature: Feature = {
  name: FEATURE_NAME,
  version: RANGE_SEASON_VERSION,
  dependsOn: ["cube", "species_profile"],
  level: "species",
  rules: RANGE_SEASON_RULES,
  tables: RESULT_TABLES,
  // Reads only the cube and the profile, whose fingerprints the runner adds
  fingerprint: async () => "cube+profile",
  build,
  check,
  publish,
};
