/**
 * Rules for the 'gathering' feature (docs/Parava — eBird data plan.md, "Features": Gatherings).
 * They are hashed into feature_run.rules_hash, so changing one reruns the feature; bump
 * GATHERING_VERSION when the output's meaning changes.
 *
 * Counts are detect_cube.max_count: the largest numeric count of the species on one outing in a
 * district, 25 km cell, year and week48, shared copies already collapsed (cube/build.ts). A
 * "counted place-week" is a detect_cube row with a numeric count.
 */
export const GATHERING_VERSION = "1";

export const GATHERING_RULES = {
  /** First year read. All years count (the plan's window for gatherings); thin years add little. */
  fromYear: 2000,
  /** Below this many counted place-weeks: too_few. */
  minCounted: 20,
  /** A flock: a count of at least this many birds. */
  flockSize: 20,
  /**
   * A flocking species has flocks on at least minFlockRows place-weeks and on at least
   * minFlockShare of its counted place-weeks; else not_applicable. The share keeps out common
   * birds with a handful of odd counts (Black-rumped Flameback: 9 flocks in 112K counts).
   */
  minFlockRows: 5,
  minFlockShare: 0.01,
  /**
   * A "big flock" for places and weeks is a count at or above this quantile of the species' own
   * counted place-weeks (and at least flockSize), so a flamingo and a babbler each get their own
   * bar.
   */
  bigQuantile: 0.9,
  /** Largest counts kept, at most one per district and year (one flock seen all season counts once). */
  maxRanks: 5,
  /** Places: districts with a big flock in at least this many years. Ok needs at least one. */
  placeMinYears: 2,
  placeRanks: 5,
  /** Weeks: week48s with big flocks in at least this many years, ranked per 1,000 outings. */
  weekMinYears: 2,
  weekRanks: 3,
  /**
   * Passage hotspots: 25 km cells where the species' sightings (all outings, all years) bunch into
   * a short window. The window holds at least minShare of the cell's sightings and at least
   * minLift times its share of the cell's outings (so a week of heavy birding alone can't make
   * one), with minHits sightings over minYears years and a flock (minCount birds) in the window.
   * Only for species that move: residents (SoIB movement in skipMovement) have no passage.
   */
  hotspot: {
    weeks: 3,
    minCount: 20,
    skipMovement: ["resident"],
    minCellHits: 10,
    minHits: 10,
    minYears: 3,
    minShare: 0.5,
    minLift: 4,
    ranks: 5,
  },
};

export type GatheringRules = typeof GATHERING_RULES;
