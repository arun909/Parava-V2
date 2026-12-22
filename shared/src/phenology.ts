/**
 * Arrival and departure (docs/Parava — eBird data plan.md, "Features"): when a migrant arrives
 * in a region, peaks and leaves, from the weekly share of rate-usable outings that report it.
 * Shared by the pipeline (pipeline/src/features/phenology/) and the site, which explains the
 * method and works out "arriving / leaving this week" from the published weeks.
 *
 *   arrival    first week the share reaches PHENOLOGY_HALF of the seasonal peak
 *   peak       the week of the highest share
 *   departure  last such week of the same season
 *
 * Weeks are week48 (four a month: days 1-7, 8-14, 15-21, 22-end), as in the cube. A season can
 * wrap the year end (a winter visitor arrives in week 40 and leaves in week 12).
 */

/** The arrival threshold: share of the seasonal peak (decided 2026-12-15). */
export const PHENOLOGY_HALF = 0.5;

/** Latitude band width in degrees; bands start at multiples of it (6-9°N, 9-12°N, ...). */
export const PHENOLOGY_BAND_DEG = 3;

/** "Arriving / leaving this week": weeks either side of the arrival or departure week. */
export const ARRIVING_WINDOW = { before: 1, after: 1 } as const;

export type PhenologyScopeKind = "national" | "state" | "band" | "district";

/** Notes on a region's curve (phenology_flag.flag). */
export type PhenologyFlag =
  /** The share stays at or above half the peak nearly all year: no arrival or departure. */
  | "all_year"
  /** A second season apart from the main one (often spring and autumn passage). */
  | "two_peaks"
  /** The main season runs across the year end (winter visitors). */
  | "wraps_year_end"
  /** Even the lowest week holds a good share of the peak: some birds stay all year. */
  | "year_round_base";

export type PhenologyConfidence = "high" | "medium" | "low";

/** The national scope code. */
export const NATIONAL_SCOPE = "IN";

/** Scope code of the latitude band holding a latitude: 'lat-27-30' for 28.4°N. */
export function bandScope(lat: number): string {
  const lo = Math.floor(lat / PHENOLOGY_BAND_DEG) * PHENOLOGY_BAND_DEG;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `lat-${pad(lo)}-${pad(lo + PHENOLOGY_BAND_DEG)}`;
}

/** What kind of region a phenology scope code names. */
export function scopeKind(scope: string): PhenologyScopeKind {
  if (scope === NATIONAL_SCOPE) return "national";
  if (scope.startsWith("lat-")) return "band";
  return scope.split("-").length >= 3 ? "district" : "state";
}

const MONTH_DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const MONTH_START: number[] = [];
for (let m = 0, day = 1; m < 12; day += MONTH_DAYS[m] ?? 0, m++) MONTH_START.push(day);

/** First day of a week48 as a day of a non-leap year (week 1 → 1, week 48 → 356). */
export function weekStartDoy(week: number): number {
  const m = Math.floor((week - 1) / 4);
  const q = (week - 1) % 4;
  return (MONTH_START[m] ?? 1) + 7 * q;
}

/** Last day of a week48 as a day of a non-leap year (week 4 → 31, week 48 → 365). */
export function weekEndDoy(week: number): number {
  const m = Math.floor((week - 1) / 4);
  const q = (week - 1) % 4;
  return q < 3
    ? (MONTH_START[m] ?? 1) + 7 * q + 6
    : (MONTH_START[m] ?? 1) + (MONTH_DAYS[m] ?? 30) - 1;
}

/** Signed distance from week a to week b around the year, in -24..23. */
export function weekDelta(a: number, b: number): number {
  return ((((b - a) % 48) + 48 + 24) % 48) - 24;
}

/** One season in a region: arrival, peak and departure weeks (1-48). */
export interface PhenologySeason {
  arriveWeek: number;
  peakWeek: number;
  departWeek: number;
}

/** One region's result as published in the species bundle. */
export interface PhenologyRegion {
  scope: string;
  kind: PhenologyScopeKind;
  /** 'ok' when the year-to-year spread was measured, 'limited' when only the pooled curve. */
  status: "ok" | "limited";
  /** Null when the share stays high all year (flag all_year). */
  arriveWeek: number | null;
  arriveDoy: number | null;
  arriveSdDays: number | null;
  peakWeek: number;
  departWeek: number | null;
  departDoy: number | null;
  departSdDays: number | null;
  /** The second season, when flagged two_peaks. */
  second: PhenologySeason | null;
  /** Share of rate-usable outings reporting it in the peak week (smoothed). */
  peakFreq: number;
  yearsUsed: number;
  confidence: PhenologyConfidence;
  flags: PhenologyFlag[];
}

/** The phenology feature's result in a species bundle (ok and limited species). */
export interface PhenologyResult {
  /** The years the curves come from, e.g. [2016, 2025]. */
  years: [number, number];
  /** National, state and latitude band rows; districts are in the district files. */
  regions: PhenologyRegion[];
  /** How many districts have their own result. */
  districts: number;
}

/** One species' weeks in a district, for the Arriving / Leaving filter. */
export interface PhenologyDistrictEntry {
  taxonId: string;
  arriveWeek: number;
  departWeek: number;
  second: PhenologySeason | null;
  confidence: PhenologyConfidence;
}

/** True when week is within the window around target (both week48, wrapping the year). */
export function nearWeek(week: number, target: number, w = ARRIVING_WINDOW): boolean {
  const d = weekDelta(target, week);
  return d >= -w.before && d <= w.after;
}

/** Whether a species is arriving or leaving a district in a week (either season). */
export function arrivingLeaving(
  e: Pick<PhenologyDistrictEntry, "arriveWeek" | "departWeek" | "second">,
  week: number,
): { arriving: boolean; leaving: boolean } {
  const seasons = [
    { arriveWeek: e.arriveWeek, departWeek: e.departWeek },
    ...(e.second ? [e.second] : []),
  ];
  return {
    arriving: seasons.some((s) => nearWeek(week, s.arriveWeek)),
    leaving: seasons.some((s) => nearWeek(week, s.departWeek)),
  };
}
