/**
 * Rules for "Where and when" on the cube (docs/Parava — eBird data plan.md, Phase 5). The
 * thresholds the site holds the numbers to stay in shared/src/wherewhen.ts (WW_MIN, the movement
 * thresholds); these are the pipeline's. Bump WHEREWHEN_VERSION when the output would change.
 */
import { WW_MIN, WW_SEASON_MONTHS } from "@parava/shared";

export const WHEREWHEN_VERSION = "wherewhen-2";

export const WHEREWHEN_RULES = {
  /** The "normal" window: the last this-many full years in the release. */
  normalYears: 10,
  /** A year is full when the cube reaches December (week48 45 on), as the old build did. */
  fullYearWeek: 45,
  /** z of the 95% interval on each share (Wilson's). */
  z: 1.96,
  /**
   * Status: 'ok' when at least this many counted outings report the species (enough for a map
   * or chart, WW_MIN.speciesLists); 'limited' for 1 to one fewer (its counts are published, the
   * site says "too few to say"); 'too_few' for none; 'not_applicable' when eBird hides it in
   * all of India all year (sensitive.json), so there is nothing to show.
   */
  okLists: WW_MIN.speciesLists,
  seasons: WW_SEASON_MONTHS,
  /** The scope_code of the all-India rows in region_week. */
  indiaScope: "IN",
} as const;

export type WherewhenRules = typeof WHEREWHEN_RULES;

/** The window of full years for a release whose cube ends in `lastYear`, week `lastWeek`. */
export function windowYears(
  lastYear: number,
  lastWeek: number,
  r: Pick<WherewhenRules, "normalYears" | "fullYearWeek"> = WHEREWHEN_RULES,
): [number, number] {
  const to = lastWeek >= r.fullYearWeek ? lastYear : lastYear - 1;
  return [to - r.normalYears + 1, to];
}

/** Wilson's 95% interval for hits out of n, [low, high]; [0, 1] when n is 0. */
export function wilson(hits: number, n: number, z: number = WHEREWHEN_RULES.z): [number, number] {
  if (n <= 0) return [0, 1];
  const p = hits / n;
  const z2 = z * z;
  const d = 1 + z2 / n;
  const c = (p + z2 / (2 * n)) / d;
  const h = (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / d;
  return [Math.max(0, c - h), Math.min(1, c + h)];
}

/** The same interval in SQL over columns `h` and `n` (n > 0), as [low, high] expressions. */
export function wilsonSql(h: string, n: string, z: number = WHEREWHEN_RULES.z): [string, string] {
  const p = `(${h}::DOUBLE / ${n})`;
  const z2 = z * z;
  const d = `(1 + ${z2} / ${n})`;
  const c = `((${p} + ${z2} / (2.0 * ${n})) / ${d})`;
  const half = `(${z} * sqrt(${p} * (1 - ${p}) / ${n} + ${z2} / (4.0 * ${n} * ${n})) / ${d})`;
  return [`greatest(0.0, ${c} - ${half})`, `least(1.0, ${c} + ${half})`];
}
