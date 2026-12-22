/**
 * "This year vs normal" as a registry entry. Integration: add yearVsNormalFeature to FEATURES
 * in pipeline/src/features/index.ts and turn schema.sql into a numbered migration.
 */
import type { Feature } from "../feature.ts";
import { buildYearVsNormal } from "./build.ts";
import { checkYearVsNormal } from "./check.ts";
import { publishYearVsNormal } from "./publish.ts";
import { RULES, YVN_FEATURE, YVN_VERSION } from "./rules.ts";

export const yearVsNormalFeature: Feature = {
  name: YVN_FEATURE,
  version: YVN_VERSION,
  dependsOn: ["cube", "species_profile"],
  level: "species",
  rules: RULES,
  tables: ["year_vs_normal"],
  // Reads only the cube and the profile, which the dependencies' fingerprints cover
  fingerprint: async () => "cube+profile",
  build: buildYearVsNormal,
  check: checkYearVsNormal,
  publish: publishYearVsNormal,
};
