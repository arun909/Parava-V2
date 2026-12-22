/**
 * Rules for arrival and departure (phenology). The arrival threshold and the site's
 * "arriving this week" window live in shared/src/phenology.ts; the sample minimums are here.
 * Every value is hashed into feature_run.rules_hash, so a change reruns the feature.
 */
import {
  ARRIVING_WINDOW,
  PHENOLOGY_BAND_DEG,
  PHENOLOGY_HALF,
} from "../../../../shared/src/phenology.ts";

export const PHENOLOGY_VERSION = "1";

export const PHENOLOGY_RULES = {
  /** Share of the seasonal peak that marks arrival and departure (decided 2026-12-15). */
  half: PHENOLOGY_HALF,
  bandDeg: PHENOLOGY_BAND_DEG,
  arrivingWindow: ARRIVING_WINDOW,
  /** The normal window: the last this many full years in the release (relOct-2026: 2016-2025). */
  windowYears: 10,
  /** SoIB movement kinds that get a result (migrantKind, shared/src/migrant.ts); others n/a. */
  kinds: ["winter", "summer", "passage", "within"],
  /** Weeks either side summed into each week's share, wrapping the year (1 = 3-week window). */
  smoothHalfWidth: 1,
  /** Below-threshold weeks bridged inside one season (noise, a thin week). */
  maxGapWeeks: 2,
  /**
   * A second season (flag two_peaks): outside the main season, a peak at least this share of
   * the main peak whose own half-peak run is apart from the main season and at least
   * minSecondWeeks long. Its arrival and departure use half of its own peak.
   */
  secondMinShare: 0.25,
  minSecondWeeks: 2,
  /** A season this long or longer counts as present all year (flag all_year). */
  allYearWeeks: 44,
  /** Lowest week at least this share of the peak: flag year_round_base. */
  yearRoundBase: 0.25,
  /** Pooled curve for a region (all window years together, smoothed). */
  region: {
    /** Rate-usable outings in every smoothed week (3 weeks x 10 years summed). */
    minListsWeek: 30,
    /** Outings reporting it in the window. */
    minHits: 50,
    /** Outings reporting it in the smoothed peak week. */
    minPeakHits: 15,
    /**
     * Share at the peak, by kind of region: below it the curve is mostly noise. Larger regions
     * dilute a regional bird's share, and their hit minimums already guard against noise.
     */
    minPeakFreq: { district: 0.01, state: 0.002, band: 0.002, national: 0.001 },
  },
  /** One season-year's curve, for the year-to-year spread. */
  year: {
    /** Rate-usable outings in every smoothed week around the season. */
    minListsWeek: 8,
    /** Outings reporting it in that year's smoothed peak week. */
    minPeakHits: 5,
    /** Weeks around the pooled season searched for the year's peak and edges. */
    marginWeeks: 6,
  },
  /** Years with their own estimate needed for a row to be 'ok' (else 'limited'). */
  minYearsOk: 3,
  /** Confidence from years used and the larger of the arrival and departure spreads (days). */
  confidence: {
    high: { minYears: 5, maxSdDays: 10 },
    medium: { minYears: 3, maxSdDays: 21 },
  },
} as const;

export type PhenologyRules = typeof PHENOLOGY_RULES;
