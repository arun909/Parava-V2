/**
 * Rules for coverage gaps. The thresholds the site explains live in shared/src/coverage.ts;
 * this adds the model version. Bump COVERAGE_VERSION when the output would change.
 */
// Integration: import these from "@parava/shared" once shared/src/index.ts exports coverage.ts
import {
  COVERAGE_SEASONS,
  type CoverageSeason,
  COVERAGE_RULES as SHARED_RULES,
} from "../../../../shared/src/coverage.ts";

export const COVERAGE_VERSION = "1";

/** The settings build and check take; tests pass smaller windows. */
export interface CoverageRules {
  windowYears: number;
  yearMinOutings: number;
  minYears: number;
  bands: { fair: number; good: number };
  rankBy: string;
  seasons: readonly { season: CoverageSeason; months: readonly number[] }[];
  stateRows: string;
}

/** Everything the output depends on besides the cube, hashed into feature_run.rules_hash. */
export const COVERAGE_RULES: CoverageRules = {
  ...SHARED_RULES,
  seasons: COVERAGE_SEASONS.map((s) => ({ season: s.season, months: s.months })),
  /** Outings with only a state (no district) count in the state's rows, not in any district's. */
  stateRows: "all-outings-in-state",
};
