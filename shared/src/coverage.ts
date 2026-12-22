/**
 * Coverage gaps (docs/Parava — eBird data plan.md, "Features"): how well each district and state
 * is birded in each season, from the rate-usable outings in the cube. The pipeline builds it
 * (pipeline/src/features/coverage/); the site reads the seasons, bands and result shapes here.
 *
 * Not a per-species feature: it describes the places, so it writes no feature_status rows.
 */

/** Seasons, named and split by month as Indian birders use them. 'year' is all twelve months. */
export type CoverageSeason = "winter" | "summer" | "monsoon" | "post_monsoon" | "year";

export const COVERAGE_SEASONS: readonly {
  season: CoverageSeason;
  label: string;
  months: number[];
}[] = [
  { season: "winter", label: "Winter (Dec–Feb)", months: [12, 1, 2] },
  { season: "summer", label: "Summer (Mar–May)", months: [3, 4, 5] },
  { season: "monsoon", label: "Monsoon (Jun–Sep)", months: [6, 7, 8, 9] },
  { season: "post_monsoon", label: "Post-monsoon (Oct–Nov)", months: [10, 11] },
  { season: "year", label: "All year", months: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] },
];

/**
 * How well birded a place is in a season, from rate-usable outings per month of the season per
 * year of the window (so seasons of different lengths compare):
 *   none  no rate-usable outing at all
 *   thin  fewer than `fair` a month: a few trips; district results there are unreliable
 *   fair  at least `fair` a month
 *   good  at least `good` a month: enough for district-level results every month
 */
export type CoverageBand = "none" | "thin" | "fair" | "good";

export const COVERAGE_RULES = {
  /** The window: the last `windowYears` full years in the release (2016–2025 in relOct-2026). */
  windowYears: 10,
  /** A year counts as "with data" for a season when it has at least this many rate-usable outings. */
  yearMinOutings: 1,
  /** Fewer years with data than this: the row is 'limited' (its figures rest on a few years). */
  minYears: 5,
  /** Band thresholds, in rate-usable outings per month of the season per year. */
  bands: { fair: 1, good: 10 },
  /**
   * Gap rank: 1 is the biggest gap. Places of one level (districts, states) are ranked within a
   * season by rate-usable outings per 25 km cell the place has ever had an outing in, so a big,
   * little-visited district ranks above a small one with the same outings. Ties share a rank.
   */
  rankBy: "outings-per-known-cell",
} as const;

export function coverageBand(outingsPerMonth: number): CoverageBand {
  if (!(outingsPerMonth > 0)) return "none";
  if (outingsPerMonth < COVERAGE_RULES.bands.fair) return "thin";
  if (outingsPerMonth < COVERAGE_RULES.bands.good) return "fair";
  return "good";
}

/** One place in one season. */
export interface CoverageSeasonResult {
  /** Rate-usable outings in the window (shared copies counted once). */
  nRate: number;
  /** All outings in the window, incidental and historical lists included. */
  nAll: number;
  /** Years of the window with data in the season. */
  nYears: number;
  /** 25 km cells with a rate-usable outing in the season and window. */
  nCells: number;
  /** 25 km cells the place has ever had an outing in (any year, any season). */
  nCellsKnown: number;
  band: CoverageBand;
  /** 1 = the biggest gap among places of its level in this season; ties share a rank. */
  gapRank: number;
  /** Districts only: the same rank among the districts of its state. */
  gapRankState: number | null;
  /** 'limited' when fewer than COVERAGE_RULES.minYears years have data. */
  status: "ok" | "limited";
}

/** A district's or state's coverage, for the district bundle (districts/<code>.json). */
export interface CoverageScopeResult {
  scope: string;
  level: "district" | "state";
  /** The window, e.g. [2016, 2025]. */
  years: [number, number];
  /** How many places of this level were ranked (the "of N" in "rank 12 of 735"). */
  nRanked: number;
  /** Districts only: how many districts its state has. */
  nRankedState: number | null;
  seasons: Partial<Record<CoverageSeason, CoverageSeasonResult>>;
}
