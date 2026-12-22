/**
 * Rules for state status (state_species). The thresholds live in shared/src/state_species.ts
 * because the site explains the words with them; this adds what only the pipeline needs.
 * Bump STATE_SPECIES_VERSION when the output would change for the same rules.
 */
import { EBD_ERAS } from "@parava/shared";
// Not in @parava/shared's index yet: the integration step adds it there.
import { STATE_SPECIES_RULES } from "../../../../shared/src/state_species.ts";

export const STATE_SPECIES_FEATURE = "state_species";
export const STATE_SPECIES_VERSION = "1";

export const RULES = {
  ...STATE_SPECIES_RULES,
  /** Records from this year on count (all years; thin years drop out by minYearOutings). */
  fromYear: EBD_ERAS[0]?.from ?? 2000,
} as const;

export type Rules = typeof RULES;

/**
 * The last full year of a release: its newest year if that year reaches week48 48 (the last
 * week of December), else the year before. relOct-2026 ends in October, so 2025.
 */
export function lastFullYear(maxYear: number, maxWeekOfMaxYear: number): number {
  return maxWeekOfMaxYear >= 48 ? maxYear : maxYear - 1;
}

/** The recent window [from, to] for a release ending in maxYear. */
export function recentWindow(
  maxYear: number,
  maxWeekOfMaxYear: number,
  r: { windowYears: number } = RULES,
): { from: number; to: number } {
  const to = lastFullYear(maxYear, maxWeekOfMaxYear);
  return { from: to - r.windowYears + 1, to };
}
