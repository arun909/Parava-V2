/**
 * Arrival and departure from weekly counts: the pure part of the phenology feature, kept apart
 * from the SQL so it can be tested on small fixtures (compute.test.ts).
 *
 * For one region:
 *  1. Pool the window's years: outings reporting the species (hits) and rate-usable outings
 *     (lists) per week48, each week summed with its neighbours (smoothHalfWidth), wrapping
 *     the year. The share is hits / lists.
 *  2. The peak is the week of the highest share. Weeks at or above half of it (rules.half)
 *     form runs around the year; runs a short gap apart (maxGapWeeks) are one season. The
 *     season holding the peak is the main one: arrival is its first week, departure its last.
 *     A season may wrap the year end. A long enough season means present all year.
 *  3. The year-to-year spread: each season-year (the 48 weeks starting mid off-season, so a
 *     winter is never split) gets its own peak and edges inside the pooled season widened by
 *     marginWeeks; the standard deviation of their offsets is arrive_sd and depart_sd.
 */
import {
  type PhenologyConfidence,
  type PhenologyFlag,
  type PhenologySeason,
  scopeKind,
  weekEndDoy,
  weekStartDoy,
} from "../../../../shared/src/phenology.ts";
import type { PhenologyRules } from "./rules.ts";

const W = 48;
const mod = (i: number, n = W) => ((i % n) + n) % n;
const DAYS_PER_WEEK = 365 / W;

/** Counts per week48 (index 0 = week 1). */
export interface WeekCounts {
  hits: number[];
  lists: number[];
}

export const emptyCounts = (): WeekCounts => ({
  hits: new Array(W).fill(0),
  lists: new Array(W).fill(0),
});

/** One region's counts: per calendar year, for the window's years. */
export interface RegionCounts {
  scope: string;
  years: Map<number, WeekCounts>;
}

/** Sum each week with `h` weeks either side, wrapping the year. */
export function smoothCircular(c: WeekCounts, h: number): WeekCounts {
  const out = emptyCounts();
  for (let i = 0; i < W; i++)
    for (let k = -h; k <= h; k++) {
      out.hits[i] = (out.hits[i] ?? 0) + (c.hits[mod(i + k)] ?? 0);
      out.lists[i] = (out.lists[i] ?? 0) + (c.lists[mod(i + k)] ?? 0);
    }
  return out;
}

export const share = (c: WeekCounts): (number | null)[] =>
  c.hits.map((h, i) => {
    const l = c.lists[i] ?? 0;
    return l > 0 ? h / l : null;
  });

/** A run of weeks around the year: start index (0 = week 1) and length. */
export interface Run {
  start: number;
  len: number;
}

const inRun = (r: Run, i: number) => mod(i - r.start) < r.len;

/**
 * The runs of weeks with `above` true, around the year, with runs no more than maxGap weeks
 * apart merged. Returns [] when no week is above, and one run of 48 when the merged runs
 * cover the year.
 */
export function circularRuns(above: boolean[], maxGap: number): Run[] {
  const n = above.length;
  if (above.every(Boolean)) return [{ start: 0, len: n }];
  if (!above.some(Boolean)) return [];
  const i0 = above.indexOf(false);
  const runs: Run[] = [];
  let cur: Run | null = null;
  for (let k = 1; k <= n; k++) {
    const i = mod(i0 + k, n);
    if (above[i]) {
      if (cur) cur.len++;
      else cur = { start: i, len: 1 };
    } else if (cur) {
      runs.push(cur);
      cur = null;
    }
  }
  if (cur) runs.push(cur);
  // Merge neighbours (the list is in circular order from just after i0)
  const gap = (a: Run, b: Run) => mod(b.start - (a.start + a.len), n);
  const merged: Run[] = [];
  for (const r of runs) {
    const last = merged[merged.length - 1];
    if (last && gap(last, r) <= maxGap) last.len = mod(r.start - last.start, n) + r.len;
    else merged.push({ ...r });
  }
  if (merged.length > 1) {
    const last = merged[merged.length - 1] as Run;
    const first = merged[0] as Run;
    if (gap(last, first) <= maxGap) {
      last.len = mod(first.start - last.start, n) + first.len;
      merged.shift();
    }
  }
  if (merged.length === 1) {
    const only = merged[0] as Run;
    if (n - only.len <= maxGap) return [{ start: 0, len: n }];
  }
  return merged;
}

/** The pooled curve's shape: peak, main season, second season, flags. */
export interface Shape {
  peakWeek: number;
  peakFreq: number;
  peakHits: number;
  /** Null when present all year. */
  main: PhenologySeason | null;
  mainRun: Run | null;
  second: PhenologySeason | null;
  flags: PhenologyFlag[];
}

const argmax = (xs: (number | null)[], from = 0, to = xs.length - 1): number => {
  let best = -1;
  for (let i = from; i <= to; i++) {
    const v = xs[i];
    if (v !== null && v !== undefined && (best < 0 || v > (xs[best] as number))) best = i;
  }
  return best;
};

const toSeason = (r: Run, freq: (number | null)[]): PhenologySeason => {
  let p = r.start;
  for (let k = 0; k < r.len; k++) {
    const i = mod(r.start + k);
    if ((freq[i] ?? -1) > (freq[p] ?? -1)) p = i;
  }
  return { arriveWeek: r.start + 1, peakWeek: p + 1, departWeek: mod(r.start + r.len - 1) + 1 };
};

/**
 * The second season: the highest week outside the main season, if it reaches secondMinShare
 * of the main peak with enough hits, and its own half-peak run is at least minSecondWeeks long
 * and stays apart from the main season (else it is only the main season's shoulder).
 */
function secondSeason(
  sm: WeekCounts,
  freq: (number | null)[],
  mainRun: Run,
  peakFreq: number,
  rules: PhenologyRules,
): PhenologySeason | null {
  const outside = freq.map((f, i) => (inRun(mainRun, i) ? null : f));
  const q = argmax(outside);
  const qf = q < 0 ? 0 : (outside[q] as number);
  if (q < 0 || qf < rules.secondMinShare * peakFreq) return null;
  if ((sm.hits[q] ?? 0) < rules.region.minPeakHits) return null;
  const runs = circularRuns(
    freq.map((f) => f !== null && f >= rules.half * qf),
    rules.maxGapWeeks,
  );
  const run = runs.find((r) => inRun(r, q));
  if (!run || run.len < rules.minSecondWeeks) return null;
  for (let k = 0; k < run.len; k++) if (inRun(mainRun, run.start + k)) return null;
  // Apart: the weeks either side of the run aren't the main season
  if (inRun(mainRun, run.start - 1) || inRun(mainRun, run.start + run.len)) return null;
  const s = toSeason(run, freq);
  return { ...s, peakWeek: q + 1 };
}

/** The shape of a smoothed pooled curve (every week has outings). */
export function shapeOf(sm: WeekCounts, rules: PhenologyRules): Shape {
  const freq = share(sm);
  const p = argmax(freq);
  const peakFreq = p < 0 ? 0 : (freq[p] as number);
  const peakHits = p < 0 ? 0 : (sm.hits[p] ?? 0);
  const base: Shape = {
    peakWeek: p + 1,
    peakFreq,
    peakHits,
    main: null,
    mainRun: null,
    second: null,
    flags: [],
  };
  if (p < 0 || peakFreq <= 0) return base;
  const t = rules.half * peakFreq;
  const runs = circularRuns(
    freq.map((f) => f !== null && f >= t),
    rules.maxGapWeeks,
  );
  const lowest = Math.min(...freq.map((f) => f ?? 0));
  if (lowest >= rules.yearRoundBase * peakFreq) base.flags.push("year_round_base");
  const mainRun = runs.find((r) => inRun(r, p));
  if (!mainRun || mainRun.len >= rules.allYearWeeks) {
    base.flags.unshift("all_year");
    return base;
  }
  base.mainRun = mainRun;
  base.main = toSeason(mainRun, freq);
  base.main.peakWeek = p + 1;
  if (mainRun.start + mainRun.len > W) base.flags.unshift("wraps_year_end");
  const sec = secondSeason(sm, freq, mainRun, peakFreq, rules);
  if (sec) {
    base.second = sec;
    base.flags.push("two_peaks");
  }
  return base;
}

/**
 * The season-years of the window: 48 weeks from calendar week `startIdx` (0-based) of year y
 * to the week before it in y+1, both inside the window. Counts are smoothed along the joined
 * years (not wrapping), so a frame's edge weeks use their real neighbours.
 */
export function seasonYears(
  years: Map<number, WeekCounts>,
  window: [number, number],
  startIdx: number,
  h: number,
): { year: number; counts: WeekCounts }[] {
  const n = (window[1] - window[0] + 1) * W;
  const hits = new Array<number>(n).fill(0);
  const lists = new Array<number>(n).fill(0);
  for (let y = window[0]; y <= window[1]; y++) {
    const c = years.get(y);
    if (!c) continue;
    for (let i = 0; i < W; i++) {
      hits[(y - window[0]) * W + i] = c.hits[i] ?? 0;
      lists[(y - window[0]) * W + i] = c.lists[i] ?? 0;
    }
  }
  const out: { year: number; counts: WeekCounts }[] = [];
  for (let y = window[0]; y <= window[1]; y++) {
    const off = (y - window[0]) * W + startIdx;
    if (off + W > n) break;
    const c = emptyCounts();
    for (let i = 0; i < W; i++)
      for (let k = -h; k <= h; k++) {
        const j = off + i + k;
        if (j < 0 || j >= n) continue;
        c.hits[i] = (c.hits[i] ?? 0) + (hits[j] ?? 0);
        c.lists[i] = (c.lists[i] ?? 0) + (lists[j] ?? 0);
      }
    out.push({ year: y, counts: c });
  }
  return out;
}

/**
 * One season-year's arrival and departure (indices into the frame), or null when it can't be
 * measured: too few outings around the season, too few hits at the peak, or an edge that runs
 * into the search limit. The peak is searched in [a, d], the edges in [lo, hi].
 */
export function yearEdges(
  c: WeekCounts,
  a: number,
  d: number,
  lo: number,
  hi: number,
  rules: PhenologyRules,
): { arrive: number; depart: number } | null {
  for (let i = lo; i <= hi; i++) if ((c.lists[i] ?? 0) < rules.year.minListsWeek) return null;
  const freq = share(c);
  const p = argmax(freq, a, d);
  if (p < 0 || (c.hits[p] ?? 0) < rules.year.minPeakHits) return null;
  const t = rules.half * (freq[p] as number);
  const above = (i: number) => (freq[i] ?? 0) >= t;
  const edge = (step: 1 | -1): number | null => {
    let last = p;
    let gap = 0;
    for (let i = p + step; i >= lo && i <= hi; i += step) {
      if (above(i)) {
        last = i;
        gap = 0;
      } else if (++gap > rules.maxGapWeeks) return last;
    }
    return null; // ran into the search limit: the edge lies outside it
  };
  const arrive = edge(-1);
  const depart = edge(1);
  return arrive === null || depart === null ? null : { arrive, depart };
}

const sd = (xs: number[]): number => {
  const m = xs.reduce((s, x) => s + x, 0) / xs.length;
  return Math.sqrt(xs.reduce((s, x) => s + (x - m) ** 2, 0) / (xs.length - 1));
};

export function confidenceOf(
  years: number,
  sdDays: number | null,
  rules: PhenologyRules,
): PhenologyConfidence {
  const c = rules.confidence;
  const spread = sdDays ?? 0;
  if (years >= c.high.minYears && spread <= c.high.maxSdDays) return "high";
  if (years >= c.medium.minYears && spread <= c.medium.maxSdDays) return "medium";
  return "low";
}

/** A region's result: what goes into a phenology row and its flags. */
export interface RegionResult {
  scope: string;
  status: "ok" | "limited";
  arriveWeek: number | null;
  arriveDoy: number | null;
  arriveSdDays: number | null;
  peakWeek: number;
  departWeek: number | null;
  departDoy: number | null;
  departSdDays: number | null;
  second: PhenologySeason | null;
  peakFreq: number;
  nLists: number;
  nHits: number;
  yearsUsed: number;
  confidence: PhenologyConfidence;
  flags: PhenologyFlag[];
}

/** Pool a region's years. */
export function pool(years: Map<number, WeekCounts>): WeekCounts {
  const out = emptyCounts();
  for (const c of years.values())
    for (let i = 0; i < W; i++) {
      out.hits[i] = (out.hits[i] ?? 0) + (c.hits[i] ?? 0);
      out.lists[i] = (out.lists[i] ?? 0) + (c.lists[i] ?? 0);
    }
  return out;
}

/** A region's arrival and departure, or why it has none ('reason'). */
export function regionPhenology(
  r: RegionCounts,
  window: [number, number],
  rules: PhenologyRules,
): RegionResult | { reason: string } {
  const minFreq = rules.region.minPeakFreq[scopeKind(r.scope)];
  const pooled = pool(r.years);
  const nHits = pooled.hits.reduce((s, x) => s + x, 0);
  const nLists = pooled.lists.reduce((s, x) => s + x, 0);
  const lim = rules.region;
  if (nHits < lim.minHits) return { reason: `${nHits} outings with it < ${lim.minHits}` };
  const sm = smoothCircular(pooled, rules.smoothHalfWidth);
  const thin = Math.min(...sm.lists);
  if (thin < lim.minListsWeek)
    return { reason: `a week with ${thin} outings < ${lim.minListsWeek}` };
  const shape = shapeOf(sm, rules);
  if (shape.peakHits < lim.minPeakHits)
    return { reason: `${shape.peakHits} outings at the peak < ${lim.minPeakHits}` };
  if (shape.peakFreq < minFreq)
    return { reason: `peak share ${shape.peakFreq.toFixed(4)} < ${minFreq}` };

  let yearsUsed = 0;
  let arriveSd: number | null = null;
  let departSd: number | null = null;
  if (shape.main && shape.mainRun) {
    // Frame each season-year from the middle of the off-season
    const run = shape.mainRun;
    const startIdx = mod(run.start + run.len + Math.floor((W - run.len) / 2));
    const a = mod(run.start - startIdx);
    const d = a + run.len - 1;
    const m = rules.year.marginWeeks;
    const lo = Math.max(0, a - m);
    const hi = Math.min(W - 1, d + m);
    const arr: number[] = [];
    const dep: number[] = [];
    for (const sy of seasonYears(r.years, window, startIdx, rules.smoothHalfWidth)) {
      const e = yearEdges(sy.counts, a, d, lo, hi, rules);
      if (!e) continue;
      arr.push(e.arrive - a);
      dep.push(e.depart - d);
    }
    yearsUsed = arr.length;
    if (yearsUsed >= 2) {
      arriveSd = Math.round(sd(arr) * DAYS_PER_WEEK);
      departSd = Math.round(sd(dep) * DAYS_PER_WEEK);
    }
  } else {
    // Present all year: count the years with enough outings every week and hits at the peak
    for (const c of r.years.values()) {
      const s = smoothCircular(c, rules.smoothHalfWidth);
      if (
        Math.min(...s.lists) >= rules.year.minListsWeek &&
        Math.max(...s.hits) >= rules.year.minPeakHits
      )
        yearsUsed++;
    }
  }
  const spread = arriveSd === null || departSd === null ? null : Math.max(arriveSd, departSd);
  return {
    scope: r.scope,
    status: yearsUsed >= rules.minYearsOk ? "ok" : "limited",
    arriveWeek: shape.main?.arriveWeek ?? null,
    arriveDoy: shape.main ? weekStartDoy(shape.main.arriveWeek) : null,
    arriveSdDays: arriveSd,
    peakWeek: shape.peakWeek,
    departWeek: shape.main?.departWeek ?? null,
    departDoy: shape.main ? weekEndDoy(shape.main.departWeek) : null,
    departSdDays: departSd,
    second: shape.second,
    peakFreq: shape.peakFreq,
    nLists,
    nHits,
    yearsUsed,
    confidence: confidenceOf(yearsUsed, spread, rules),
    flags: shape.flags,
  };
}
