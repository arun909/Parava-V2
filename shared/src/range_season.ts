/**
 * "Two homes" (docs/Parava — eBird data plan.md, "Features"): where a migrant spends winter and
 * where it spends summer inside India, from the share of rate-usable outings reporting it in
 * each 25 km cell and district, plus breeding evidence by season. The pipeline builds it
 * (pipeline/src/features/range_season/); the site reads the thresholds to explain the result.
 */

export type RangeSeason = "winter" | "summer";

export const RANGE_SEASONS: readonly RangeSeason[] = ["winter", "summer"];

/**
 * Thresholds for the feature. Kept in one object so a change is hashed into feature_run and
 * the feature reruns.
 */
export const RANGE_SEASON_RULES = {
  /** Calendar months of each season: winter Dec-Feb, summer (breeding) May-Aug. */
  months: { winter: [12, 1, 2], summer: [5, 6, 7, 8] },
  /** Full years used: the last this many before the release's partial year. */
  years: 10,

  /** A season counts as "present in India" with at least this many rate-usable outings… */
  minSeasonHits: 30,
  /** …in at least this many cells… */
  minSeasonCells: 3,
  /**
   * …and with a share of outings at least this fraction of the other season's, or with
   * breeding evidence: a few birds that linger over summer are not a summer range.
   */
  minSeasonShare: 0.1,
  /**
   * Summer only: outings with a breeding code that make it a range despite a low share (a
   * small Himalayan breeding population of a bird that winters widely)…
   */
  minSeasonBreeding: 5,
  /**
   * …as long as the share is at least this fraction of winter's. The cube counts every code
   * but 'F', so 'H' (in suitable habitat) on a few lingering ducks would count.
   */
  minSeasonShareWithBreeding: 0.02,
  /**
   * The season SoIB says a species lacks (a winter migrant's summer, a summer migrant's
   * winter) needs a share at least this fraction of the other season's, and breeding codes
   * don't stand in: oversummering shorebirds and May and August passage are not a range.
   */
  offSeason: { "winter-migrant": "summer", "summer-migrant": "winter" } as Record<
    string,
    RangeSeason
  >,
  offSeasonMinShare: 0.25,
  /** SoIB movements the feature doesn't fit: passage migrants have no winter or summer range. */
  notApplicable: ["passage-migrant"],
  /** Below this many rate-usable outings in both seasons together: too few. */
  minHits: 50,

  /**
   * Overlap is read on cells with at least this many rate-usable outings in each season of
   * each half of the years (odd and even years; see overlap below)…
   */
  minCellListsPerHalf: 10,
  /** …and needs the species in at least this many of them; else it falls back to districts. */
  minOverlapCells: 10,
  /** District fallback ('limited'): districts with this many outings per season and half… */
  minDistrictListsPerHalf: 25,
  /** …and the species in at least this many of them. */
  minOverlapDistricts: 5,

  /**
   * Overlap of the winter and summer ranges, 0 (apart) to 1 (the same). Schoener's D: one minus
   * half the summed difference of the two seasons' shares, each scaled to sum to 1 over the
   * places sampled in both. D falls with sampling noise alone (a patchy resident scores ~0.5),
   * so the overlap used is relative: D between the seasons (winter of the odd years vs summer
   * of the even ones, and the reverse) over D within them (odd vs even years of one season),
   * capped at 1. Each pair compares half the years, so noise affects both alike. The
   * within-season D must reach this, else the places are too noisy to compare.
   */
  minWithin: 0.25,
  /** Relative overlap below this: a migrant has distinct summer and winter ranges. */
  distinctMaxOverlap: 0.5,
  /**
   * A resident (or a species of uncertain status) gets a result only when the data shows a
   * clear shift: relative overlap below this, at cell level. It is flagged 'resident-shift'.
   */
  residentMaxOverlap: 0.35,
} as const;

/** Notes on a result. */
export type RangeSeasonFlag = "resident-shift";

/** One season's figures across India. */
export interface RangeSeasonTotals {
  /** Rate-usable outings in India in the season and years (the same for every species). */
  nLists: number;
  /** Rate-usable outings reporting the species. */
  nHits: number;
  /** nHits / nLists. */
  freq: number;
  /** Outings (any kind) with a breeding code. */
  nBreeding: number;
  /** Cells where a rate-usable outing reported it or one gave breeding evidence. */
  nCells: number;
  /** Mean latitude of the cells sampled in both seasons, weighted by the share; null if none. */
  lat: number | null;
}

/** A place in one season: [cell25 or district code, nLists, nHits, nBreeding]. */
export type RangeSeasonPlace = [string, number, number, number];

/** The published result (species bundle, feature 'range_season'), for ok and limited. */
export interface RangeSeasonResult {
  years: [number, number];
  /** Where the overlap was read: 25 km cells ('ok') or districts only ('limited'). */
  level: "cell" | "district";
  /** Relative overlap, 0 (apart) to 1 (as alike as two halves of one season); see the rules. */
  overlap: number;
  /** Schoener's D between the seasons on all years, before the noise floor. */
  overlapRaw: number;
  /** Schoener's D within a season (odd vs even years): the noise floor. */
  within: number;
  /** Separate summer and winter ranges inside India. */
  distinct: boolean;
  /** Cells (or districts) sampled in both seasons where the species was reported. */
  nUnits: number;
  flags: RangeSeasonFlag[];
  winter: RangeSeasonTotals;
  summer: RangeSeasonTotals;
  /** Places with the species or breeding evidence, by season. */
  cells: Record<RangeSeason, RangeSeasonPlace[]>;
  districts: Record<RangeSeason, RangeSeasonPlace[]>;
}

/** week48 values (four a month) of a season. */
export function seasonWeeks(season: RangeSeason): number[] {
  return RANGE_SEASON_RULES.months[season].flatMap((m) => [1, 2, 3, 4].map((q) => (m - 1) * 4 + q));
}

/**
 * Schoener's D between two seasons' shares over the same places (pairs [winter, summer]):
 * 1 - ½ Σ |w/Σw - s/Σs|. Null when either season has nothing. The build does the same in SQL;
 * this is the reference its tests check against.
 */
export function overlapD(pairs: readonly (readonly [number, number])[]): number | null {
  let tw = 0;
  let ts = 0;
  for (const [w, s] of pairs) {
    tw += w;
    ts += s;
  }
  if (tw <= 0 || ts <= 0) return null;
  let diff = 0;
  for (const [w, s] of pairs) diff += Math.abs(w / tw - s / ts);
  return 1 - diff / 2;
}

/** Relative overlap: D between the seasons over D within them, capped at 1; null if unknown. */
export function relativeOverlap(between: number | null, within: number | null): number | null {
  if (between === null || within === null || within <= 0) return null;
  return Math.min(1, between / within);
}
