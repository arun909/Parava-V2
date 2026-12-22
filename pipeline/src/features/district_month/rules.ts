/**
 * Rules for the district calendar. The thresholds live in shared/src/district_month.ts
 * (DM_RULES), since the site explains them; this adds what only the build needs. Bump the
 * version when the output would change: feature_run carries it.
 */
import { DM_RULES } from "../../../../shared/src/district_month.ts";

export const DM_VERSION = "1";

/** Everything the output depends on besides the cube, for feature_run.rules_hash. */
export const DISTRICT_MONTH_RULES = {
  ...DM_RULES,
  /** Shares are of rate-usable outings (effort_cube.n_rate, detect_cube.hits_rate). */
  rate: "n_rate",
  /**
   * Sensitive species (build.ts): hidden in all of India all year → not_applicable; in all of
   * India for part of the year → those months left out; in some states → those states left out.
   */
  sensitive: "india-all-year:not-applicable; india-dates:drop-months; states:drop-states",
} as const;

/** SQL: a scope code that is a district ('IN-KL-TV'), not a state ('IN-KL'). */
export const isDistrictSql = (scope: string): string => `(${scope} LIKE '%-%-%')`;

/** SQL: the month 1-12 of a week48 (four weeks a month, shared/src/week.ts). */
export const monthOfWeekSql = (week48: string): string => `((${week48} - 1) // 4 + 1)`;

/** The normal window ending with the last full year. */
export const windowOf = (lastFull: number): [number, number] => [
  lastFull - DM_RULES.years + 1,
  lastFull,
];
