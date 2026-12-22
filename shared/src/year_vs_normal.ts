/**
 * "This year vs normal" (docs/Parava — eBird data plan.md, "Features"): for tier A species, the
 * current year's weekly share of rate-usable outings reporting the bird, in India and in each
 * state where it is regular, against the normal range of the last 10 full years.
 *
 * The current year is the latest year in the release (relOct-2026: 2026, to October). It is
 * never part of "normal": the normal window is the 10 full years before it (2016-2025).
 *
 * The normal range for a week is spread across those years: the share in each year that has
 * enough outings that week, then the 10th percentile, the median and the 90th percentile of
 * them, so about 8 years in 10 fall inside it. A week is labelled:
 *   above   this year's share is above the range, even at the low end of its own 95% interval
 *   below   this year's share is below the range, even at the high end of its 95% interval
 * and in both cases at least YVN_RULES.minDiff away from it.
 *   within  otherwise, including when the evidence is too thin to tell
 * The interval is Wilson's, so a handful of outings can't make a week look unusual.
 *
 * Birding in India has spread out over the years (Kerala and Karnataka once held a far larger
 * share of outings than now), which alone would move an all-India share. So for India, each
 * normal year's share is worked out state by state and weighted by each state's outings this
 * year: what that year would have looked like with this year's birding. A state with too few
 * outings that year counts at this year's share. States are compared as they are; birding
 * within a state shifts too, but district weeks are too thin to weigh the same way.
 *
 * The pipeline applies these rules in SQL (pipeline/src/features/year_vs_normal/build.ts); the
 * functions here are the same rules in TypeScript, for the site and the tests.
 */

/** The thresholds; the pipeline hashes them, so a change rebuilds the feature. */
export const YVN_RULES = {
  /** Full years before the current one that make "normal". */
  normalYears: 10,
  /** Rate-usable outings in a region and week, in a year, for that year's share to count. */
  minLists: 50,
  /** Normal years with enough outings in a week for the week to have a normal range. */
  minNormalYears: 5,
  /** Percentiles of the yearly shares that bound the normal range (the median is the middle). */
  normalQuantiles: [0.1, 0.9] as const,
  /** z for this year's interval (95%). */
  z: 1.96,
  /** Outings reporting the bird this week before a week can be "above" normal. */
  aboveMinHits: 3,
  /**
   * Least gap between this year's share and the range (0.001: 0.1% of outings) before a week
   * is called above or below, so 3 reports in 10,000 outings out of season aren't news.
   */
  minDiff: 0.001,
  /**
   * India's normal years weigh each state by its outings this year (below), counting a state
   * in a year when it had this many outings that week ...
   */
  minStateLists: 10,
  /** ... and only years whose counted states hold this share of this year's outings that week. */
  minCoverage: 0.75,
  /** Rate-usable outings reporting the bird in a region over the normal years, to show the region. */
  minRegionHits: 50,
  /** Weeks with a label in a region, this year, to show the region. */
  minWeeks: 4,
  /** Data tier the feature applies to. */
  tier: "A",
} as const;

/** The whole of India, as a region; states use their eBird code ('IN-KL'). */
export const YVN_INDIA = "IN";

export type YvnLabel = "above" | "within" | "below";

/** Wilson's interval for hits out of n, [low, high]; [0, 1] when n is 0. */
export function wilson(hits: number, n: number, z: number = YVN_RULES.z): [number, number] {
  if (n <= 0) return [0, 1];
  const p = hits / n;
  const z2 = z * z;
  const d = 1 + z2 / n;
  const centre = (p + z2 / (2 * n)) / d;
  const half = (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / d;
  return [Math.max(0, centre - half), Math.min(1, centre + half)];
}

/** How a week this year compares with its normal range [lo, hi] (shares, 0-1). */
export function yvnLabel(
  hits: number,
  n: number,
  lo: number,
  hi: number,
  rules: { z: number; aboveMinHits: number; minDiff: number } = YVN_RULES,
): YvnLabel {
  const [low, high] = wilson(hits, n, rules.z);
  const share = n > 0 ? hits / n : 0;
  if (low > hi && hits >= rules.aboveMinHits && share - hi >= rules.minDiff) return "above";
  if (high < lo && lo - share >= rules.minDiff) return "below";
  return "within";
}

/**
 * One week this year in a region:
 * [week48, outings, outings reporting it, share, normal low, normal median, normal high, label].
 * Shares are 0-1, rounded to 4 places.
 */
export type YvnWeek = [number, number, number, number, number, number, number, YvnLabel];

export interface YvnRegion {
  /** 'IN' for India, else the state's eBird code. */
  scope: string;
  /** Weeks this year with a label, in order. */
  weeks: YvnWeek[];
  /** Weeks above, within and below normal. */
  above: number;
  within: number;
  below: number;
}

/** The feature's result in a species bundle (status ok or limited). */
export interface YvnResult {
  /** The current, usually partial, year. */
  year: number;
  /** First and last year of the normal window. */
  normalYears: [number, number];
  /** Last week48 of the year in the release (40: end of October). */
  throughWeek: number;
  /** India first, then states by code. Limited: India only. */
  regions: YvnRegion[];
}
