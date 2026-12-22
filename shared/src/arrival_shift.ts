/**
 * Arrival shift (docs/Parava — eBird data plan.md, "Features"): is a migrant arriving earlier
 * or later than it used to? Shared by the pipeline (pipeline/src/features/arrival_shift/) and
 * the site, which shows the trend and the year-by-year arrivals.
 *
 * For each region where arrival and departure (phenology) found a season, the arrival is
 * measured again in every year that has enough outings around it: the point where that year's
 * weekly share first reaches half (PHENOLOGY_HALF) of its own seasonal peak. A straight line
 * through those years gives the trend in days per decade, with a 95% interval.
 */

/** One year's arrival in a region. */
export interface ArrivalYear {
  /** The season's year: the calendar year of the pooled arrival week in that season. */
  year: number;
  /** week48 the share first reaches half of that year's peak. */
  week: number;
  /** Days from the region's pooled (phenology) arrival; negative is earlier. */
  offsetDays: number;
}

/** One region's arrival trend for one season, as published in the species bundle. */
export interface ArrivalShiftRegion {
  scope: string;
  /** India as a whole gets no trend: its arrival moves with where people go birding. */
  kind: "state" | "band";
  /**
   * Phenology's main season, or its second one (flag two_peaks, e.g. autumn passage when
   * spring is the main season); each has its own trend.
   */
  season: "main" | "second";
  /** 'ok': enough years over a long enough span; 'limited': fewer years or a short span. */
  status: "ok" | "limited";
  /** The pooled arrival week the offsets are measured from (phenology's arrival). */
  arriveWeek: number;
  yearFrom: number;
  yearTo: number;
  nYears: number;
  /** Negative: arriving earlier. */
  daysPerDecade: number;
  /** 95% interval of the trend. */
  daysPerDecadeLo: number;
  daysPerDecadeHi: number;
  direction: ShiftDirection;
  years: ArrivalYear[];
}

/** The arrival shift feature's result in a species bundle (ok and limited species). */
export interface ArrivalShiftResult {
  /** First and last year with an arrival in any region. */
  years: [number, number];
  regions: ArrivalShiftRegion[];
}

export type ShiftDirection = "earlier" | "later" | "no_clear_change";

/**
 * Smallest trend, in days per decade, the site calls a shift. Arrivals are measured from
 * weekly data, so a trend of a few days a decade is below what the data can resolve.
 */
export const SHIFT_MIN_DAYS_PER_DECADE = 3;

/**
 * What the trend says: earlier or later only when the whole 95% interval is on one side of
 * zero and the trend itself is at least SHIFT_MIN_DAYS_PER_DECADE.
 */
export function shiftDirection(
  daysPerDecade: number,
  lo: number,
  hi: number,
  min = SHIFT_MIN_DAYS_PER_DECADE,
): ShiftDirection {
  if (hi < 0 && daysPerDecade <= -min) return "earlier";
  if (lo > 0 && daysPerDecade >= min) return "later";
  return "no_clear_change";
}
