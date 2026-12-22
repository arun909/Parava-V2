/**
 * Arrival shift from weekly counts: the pure part of the feature, kept apart from the SQL so
 * it can be tested on small fixtures (build.test.ts).
 *
 * For one region with a season from phenology (arrival week A, departure week D):
 *  1. Frame each season-year from the middle of the off-season, as phenology does
 *     (seasonYears), so a winter is never split; counts are smoothed the same way.
 *  2. In each frame, the year's peak is the highest share from A to the pooled peak week plus
 *     marginWeeks (not past D), so a late flush in a long season isn't taken for the peak. The
 *     year counts only if it has enough outings in every week from the search start (A minus
 *     marginWeeks) to the peak and enough hits at the peak.
 *  3. The arrival is the first week from the search start that reaches half of that year's
 *     peak and starts a run of at least minRunWeeks such weeks (so a one-week blip isn't an
 *     arrival, and a higher second wave later in the season doesn't hide the first). The
 *     crossing is placed between that week and the one before by linear interpolation, so
 *     the trend isn't limited to whole weeks. A year already above half at the search start
 *     has its arrival before it and is dropped, as is an arrival more than maxOffsetWeeks
 *     from A: it measures something other than arrival.
 *  4. A straight line (least squares) through (year, arrival) gives days per decade; the 95%
 *     interval uses Student's t with n - 2 degrees of freedom.
 */
import { seasonYears, share, type WeekCounts } from "../phenology/compute.ts";
import type { ArrivalShiftRules } from "./rules.ts";

const W = 48;
const mod = (i: number, n = W) => ((i % n) + n) % n;
export const DAYS_PER_WEEK = 365 / W;

/** The pooled season as frame indices: frame start (calendar week index), arrival, departure. */
export interface Frame {
  startIdx: number;
  a: number;
  d: number;
  /** Search start for the arrival. */
  lo: number;
  /** Last week searched for the year's peak. */
  peakTo: number;
}

/** A season from phenology: arrival, peak and departure weeks (1-48). */
export interface Season {
  arriveWeek: number;
  peakWeek: number;
  departWeek: number;
}

/** Frame a season from the middle of its off-season. */
export function frameOf(s: Season, marginWeeks: number): Frame {
  const start = s.arriveWeek - 1;
  const len = mod(s.departWeek - s.arriveWeek) + 1;
  const startIdx = mod(start + len + Math.floor((W - len) / 2));
  const a = mod(start - startIdx);
  const d = a + len - 1;
  const pk = Math.min(d, Math.max(a, mod(s.peakWeek - 1 - startIdx)));
  return {
    startIdx,
    a,
    d,
    lo: Math.max(0, a - marginWeeks),
    peakTo: Math.min(d, pk + marginWeeks),
  };
}

/** One frame's arrival: the interpolated crossing (frame index), the whole week, the peak. */
export interface YearArrival {
  /** Frame index of the first week at or above half the peak. */
  week: number;
  /** Interpolated crossing, in (week - 1, week]. */
  x: number;
  peak: number;
  peakHits: number;
  /** Fewest smoothed outings in a week from the search start to the peak. */
  minLists: number;
}

/**
 * One season-year's arrival, or null when it can't be measured: too few outings before the
 * peak, too few hits at the peak, or an arrival that runs into the search start.
 */
export function yearArrival(
  c: WeekCounts,
  f: Frame,
  rules: Pick<ArrivalShiftRules, "half" | "minRunWeeks" | "year">,
): YearArrival | null {
  const freq = share(c);
  let p = -1;
  for (let i = f.a; i <= f.peakTo; i++) {
    const v = freq[i];
    if (v !== null && v !== undefined && (p < 0 || v > (freq[p] as number))) p = i;
  }
  if (p < 0) return null;
  const peakHits = c.hits[p] ?? 0;
  if (peakHits < rules.year.minPeakHits) return null;
  let minLists = Number.POSITIVE_INFINITY;
  for (let i = f.lo; i <= p; i++) minLists = Math.min(minLists, c.lists[i] ?? 0);
  if (minLists < rules.year.minListsWeek) return null;
  const peak = freq[p] as number;
  const t = rules.half * peak;
  const above = (i: number) => (freq[i] ?? 0) >= t;
  if (above(f.lo)) return null; // already in season at the search start
  for (let i = f.lo + 1; i <= p; i++) {
    if (!above(i)) continue;
    let run = 1;
    while (run < rules.minRunWeeks && i + run <= p && above(i + run)) run++;
    if (run < rules.minRunWeeks && i + run <= p) continue;
    const lo = freq[i - 1] ?? 0;
    const hi = freq[i] ?? 0;
    const frac = hi > lo ? (t - lo) / (hi - lo) : 1;
    return { week: i, x: i - 1 + frac, peak, peakHits, minLists };
  }
  return null;
}

/** Two-sided 95% Student's t quantile (0.975) for df degrees of freedom. */
const T975 = [
  12.706, 4.303, 3.182, 2.776, 2.571, 2.447, 2.365, 2.306, 2.262, 2.228, 2.201, 2.179, 2.16, 2.145,
  2.131, 2.12, 2.11, 2.101, 2.093, 2.086, 2.08, 2.074, 2.069, 2.064, 2.06, 2.056, 2.052, 2.048,
  2.045, 2.042,
];
export function t975(df: number): number {
  if (df < 1) return Number.NaN;
  if (df <= T975.length) return T975[df - 1] as number;
  // Cornish-Fisher expansion around the normal quantile
  const z = 1.959964;
  return z + (z ** 3 + z) / (4 * df) + (5 * z ** 5 + 16 * z ** 3 + 3 * z) / (96 * df ** 2);
}

export interface Trend {
  /** Change per year, in the points' units. */
  slope: number;
  lo: number;
  hi: number;
}

/** Least-squares slope with its 95% interval; null with fewer than 3 points or one year. */
export function trendOf(points: { year: number; y: number }[]): Trend | null {
  const n = points.length;
  if (n < 3) return null;
  const mx = points.reduce((s, p) => s + p.year, 0) / n;
  const my = points.reduce((s, p) => s + p.y, 0) / n;
  let sxx = 0;
  let sxy = 0;
  for (const p of points) {
    sxx += (p.year - mx) ** 2;
    sxy += (p.year - mx) * (p.y - my);
  }
  if (sxx === 0) return null;
  const slope = sxy / sxx;
  let sse = 0;
  for (const p of points) sse += (p.y - (my + slope * (p.year - mx))) ** 2;
  const se = Math.sqrt(sse / (n - 2) / sxx);
  const half = t975(n - 2) * se;
  return { slope, lo: slope - half, hi: slope + half };
}

/** One year's arrival in a region, ready for arrival_shift_year. */
export interface RegionYear {
  /** The season's year: the calendar year of the pooled arrival week in the season's frame. */
  year: number;
  /** Calendar week48 of the arrival. */
  week: number;
  /** Days from the pooled arrival week (negative: earlier). */
  offsetDays: number;
  minLists: number;
  peakHits: number;
}

export interface RegionShift {
  status: "ok" | "limited";
  years: RegionYear[];
  yearFrom: number;
  yearTo: number;
  daysPerDecade: number;
  daysPerDecadeLo: number;
  daysPerDecadeHi: number;
}

const round1 = (x: number) => Math.round(x * 10) / 10;

/**
 * A region's arrival in each qualifying year and the trend, or why it has none ('reason').
 * `years` holds calendar-year counts from window[0] to window[1]; arrivals labelled after
 * lastYear (the last full year) are left out.
 */
export function regionShift(
  years: Map<number, WeekCounts>,
  window: [number, number],
  lastYear: number,
  season: Season,
  rules: ArrivalShiftRules,
): RegionShift | { reason: string } {
  const f = frameOf(season, rules.marginWeeks);
  const out: RegionYear[] = [];
  for (const sy of seasonYears(years, window, f.startIdx, rules.smoothHalfWidth)) {
    const e = yearArrival(sy.counts, f, rules);
    if (!e || Math.abs(e.x - f.a) > rules.maxOffsetWeeks) continue;
    // The season's year: the calendar year of the pooled arrival week in this frame, so a
    // year's arrival that wobbles across 1 January keeps its season's label
    const year = sy.year + Math.floor((f.startIdx + f.a) / W);
    if (year > lastYear) continue;
    out.push({
      year,
      week: mod(f.startIdx + e.week) + 1,
      offsetDays: round1((e.x - f.a) * DAYS_PER_WEEK),
      minLists: e.minLists,
      peakHits: e.peakHits,
    });
  }
  const tr = rules.trend;
  if (out.length < tr.minYears)
    return { reason: `${out.length} years with an arrival < ${tr.minYears}` };
  const yearFrom = out[0]?.year as number;
  const yearTo = out[out.length - 1]?.year as number;
  if (yearTo - yearFrom + 1 < tr.minSpan)
    return { reason: `arrivals span ${yearFrom}-${yearTo}, < ${tr.minSpan} years` };
  const t = trendOf(out.map((r) => ({ year: r.year, y: r.offsetDays })));
  if (!t) return { reason: "no spread of years for a trend" };
  return {
    status: out.length >= tr.minYearsOk && yearTo - yearFrom + 1 >= tr.minSpanOk ? "ok" : "limited",
    years: out,
    yearFrom,
    yearTo,
    daysPerDecade: round1(t.slope * 10),
    daysPerDecadeLo: round1(t.lo * 10),
    daysPerDecadeHi: round1(t.hi * 10),
  };
}
