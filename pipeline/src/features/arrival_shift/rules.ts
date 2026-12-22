/**
 * Rules for arrival shift. The threshold (half of the seasonal peak), the smoothing, the gap
 * bridging and the search margin come from arrival and departure (phenology/rules.ts), so the
 * two features always measure arrival the same way; the per-year and trend minimums are here.
 * Every value is hashed into feature_run.rules_hash, so a change reruns the feature.
 */
import { SHIFT_MIN_DAYS_PER_DECADE } from "../../../../shared/src/arrival_shift.ts";
import { PHENOLOGY_RULES } from "../phenology/rules.ts";

export const ARRIVAL_SHIFT_VERSION = "1";
export const ARRIVAL_SHIFT_FEATURE = "arrival_shift";

export const ARRIVAL_SHIFT_RULES = {
  /** From phenology: share of the year's own peak that marks arrival. */
  half: PHENOLOGY_RULES.half,
  /** From phenology: weeks either side summed into each week (1 = 3-week window). */
  smoothHalfWidth: PHENOLOGY_RULES.smoothHalfWidth,
  /**
   * A year's arrival is the first week at or above half its peak that starts a run of at
   * least this many such (smoothed) weeks: a one-week blip isn't an arrival.
   */
  minRunWeeks: 2,
  /** From phenology: weeks before the pooled season searched for a year's arrival. */
  marginWeeks: PHENOLOGY_RULES.year.marginWeeks,
  /** Same movement kinds as phenology; the species also needs phenology's ok or limited. */
  kinds: PHENOLOGY_RULES.kinds,
  /** Data tiers that get a trend (A 1,000+ records, B 100-999); others are too_few. */
  tiers: ["A", "B"],
  /**
   * Region kinds from phenology's rows. Districts are left out: year by year they only pass
   * from about 2020, too few years for a trend, and a district's arrival is noisy. India as a
   * whole is left out too: its curve mixes regions that arrive weeks apart, so as birding
   * spread from the south (early years) to the north its arrival moved with the observers,
   * not the birds (Rosy Starling: -30 days a decade nationally, with no such shift across
   * the bands).
   */
  scopeKinds: ["state", "band"],
  /** First year looked at; thin years drop out by the minimums below, not by this. */
  firstYear: 2000,
  /**
   * A year's arrival more than this many weeks from the pooled arrival is dropped: in a long
   * season it is a late flush, not an arrival.
   */
  maxOffsetWeeks: 8,
  /** One year's arrival in a region. */
  year: {
    /** Rate-usable outings in every smoothed (3-week) week from the search start to the peak. */
    minListsWeek: 30,
    /** Outings reporting it in that year's smoothed peak week. */
    minPeakHits: 10,
  },
  /** The trend across years. */
  trend: {
    /** Years with an arrival needed for any trend ('limited' below minYearsOk). */
    minYears: 5,
    /** First to last year needed for any trend: six dense years alone aren't a trend. */
    minSpan: 8,
    /** Years needed for 'ok'. */
    minYearsOk: 8,
    /** First to last year needed for 'ok' (inclusive span, years). */
    minSpanOk: 10,
  },
  /** The site's "earlier / later" line (shared/src/arrival_shift.ts). */
  shiftMinDaysPerDecade: SHIFT_MIN_DAYS_PER_DECADE,
} as const;

export type ArrivalShiftRules = typeof ARRIVAL_SHIFT_RULES;
