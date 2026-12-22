/**
 * The registry entry for arrival shift. The integration step appends it to
 * pipeline/src/features/index.ts after phenology (it reads phenology's seasons and statuses),
 * and turns schema.sql into a numbered migration.
 */
import type { Feature } from "../feature.ts";
import { buildArrivalShift } from "./build.ts";
import { arrivalShiftChecks } from "./check.ts";
import { publishArrivalShift } from "./publish.ts";
import { ARRIVAL_SHIFT_FEATURE, ARRIVAL_SHIFT_RULES, ARRIVAL_SHIFT_VERSION } from "./rules.ts";

export const arrivalShiftFeature: Feature = {
  name: ARRIVAL_SHIFT_FEATURE,
  version: ARRIVAL_SHIFT_VERSION,
  dependsOn: ["cube", "species_profile", "phenology"],
  level: "species",
  rules: ARRIVAL_SHIFT_RULES,
  tables: ["arrival_shift", "arrival_shift_year", "region_year_week"],
  // Reads only the cube, the profile and phenology, which the dependencies' fingerprints cover
  fingerprint: async () => "cube+profile+phenology",
  build: buildArrivalShift,
  check: (ctx) => arrivalShiftChecks(ctx.db, ctx.releaseId),
  publish: publishArrivalShift,
};
