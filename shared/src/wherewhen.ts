/**
 * "Where and when in India" on the species page: the long-term picture of a bird in India from
 * eBird observations (the eBird Basic Dataset, EBD), the same rules for every bird.
 *
 * Everything is a share of complete checklists, not a count of birds or records: of the
 * checklists in a place (or week) where the observer reported every species they identified,
 * the part that reports this bird. So a heavily birded place doesn't look like a hotspot just
 * because many people go there. Only checklists that pin a bird to a place and a time count
 * (complete; travelling, stationary or area counts; at most 5 hours and 10 km), copies of one
 * shared outing count once, and only records eBird's reviewers accepted. See
 * pipeline/src/wherewhen/build.ts.
 *
 * A share is shown only when enough checklists stand behind it (WW_MIN); otherwise the page says
 * "too few checklists to say". Nothing is filled in between: an empty cell is never guessed.
 *
 * eBird hides some species ("sensitive species") where and when they are at risk: their records
 * are left out of the EBD there. Those places and dates are left out of the checklists counted
 * for that bird too, and the page says so (sensitiveEffect, sensitiveNote).
 *
 * The grid is the near-me grid (cell.ts): 0.25° cells, about 25-28 km across in India.
 */
import { cell25 } from "./cell.ts";
import { distanceKm } from "./path.ts";

/** The thresholds every bird is held to. */
export const WW_MIN = {
  /** Complete checklists in a grid cell (over the years, or in the season shown) to show its share. */
  cellLists: 20,
  /** Checklists in India reporting the bird (over the years) to show a map or chart at all. */
  speciesLists: 10,
  /** Complete checklists in India in a week to show that week's share. */
  weekLists: 50,
  /** Complete checklists in a state in a month to show that month's share. */
  stateMonthLists: 30,
} as const;

/** The seasonal maps: India's four seasons, which between them cover every month once. */
export type WwSeason = "all" | "winter" | "summer" | "monsoon" | "autumn";
export const WW_SEASONS = ["winter", "summer", "monsoon", "autumn"] as const;
export const WW_SEASON_MONTHS: Record<Exclude<WwSeason, "all">, number[]> = {
  winter: [12, 1, 2],
  summer: [3, 4, 5],
  monsoon: [6, 7, 8, 9],
  autumn: [10, 11],
};
export const WW_SEASON_LABEL: Record<WwSeason, { name: string; months: string }> = {
  all: { name: "All year", months: "Jan–Dec" },
  winter: { name: "Winter", months: "Dec–Feb" },
  summer: { name: "Summer", months: "Mar–May" },
  monsoon: { name: "Monsoon", months: "Jun–Sep" },
  autumn: { name: "Autumn", months: "Oct–Nov" },
};
const SEASON_COLUMN: Record<WwSeason, 1 | 2 | 3 | 4 | 5> = {
  all: 1,
  winter: 2,
  summer: 3,
  monsoon: 4,
  autumn: 5,
};

/**
 * [cell, all year, winter, summer, monsoon, autumn]: checklists, or checklists reporting the
 * bird. The four seasons add up to the year.
 */
export type CellCounts = [string, number, number, number, number, number];

/** The months compared to tell whether a bird moves within India: the two ends of its year. */
const MOVE_MONTHS = { aprJul: [4, 5, 6, 7], novFeb: [11, 12, 1, 2] };

/** Checklists counted, the denominators. where-when/effort.json, shared by every bird. */
export interface WwEffort {
  /** Complete checklists that qualify (shared outings once). */
  total: number;
  cells: CellCounts[];
  /** 48 weeks (eBird's: four a month, week.ts). */
  weeks: number[];
  /** Per eBird state code, 12 months. */
  states: Record<string, number[]>;
}

/** where-when/effort.json */
export interface WwEffortFile extends WwEffort {
  /** EBD release, e.g. 'relOct-2026'. */
  release: string;
  /** First and last year counted. */
  years: [number, number];
  built: string;
}

/** The centre of where a bird is reported in a month: [lon, lat, checklists reporting it]. */
export type MonthCentre = [number, number, number];

/** Whether a bird's sightings show it moving within India, and if not, why (in plain words). */
export interface WwMovement {
  ok: boolean;
  reason: string | null;
  /** Distance between the April-July and November-February centres, km; null if not worked out. */
  shiftKm: number | null;
  /** 12 monthly centres (January first); null for a month with too few sightings. */
  months: (MonthCentre | null)[];
}

/** Places and dates where eBird hides the bird's records, as they apply to its file. */
export interface WwHidden {
  /** In plain words, for under the map and chart. */
  note: string;
  /** States hidden all year. */
  states: string[];
  /** Weeks hidden in all of India. */
  weeks: number[];
}

/** where-when/{code}.json: the checklists reporting one bird, counted like WwEffort. */
export interface WwFile {
  code: string;
  release: string;
  years: [number, number];
  /** Checklists reporting the bird. */
  total: number;
  cells: CellCounts[];
  weeks: number[];
  states: Record<string, number[]>;
  movement: WwMovement;
  /** eBird hides some of its records; then `effort` leaves those places and dates out. */
  hidden?: WwHidden;
  /** Its own denominators, when some checklists don't count for it (hidden records). */
  effort?: WwEffort;
  built: string;
}

/** where-when/index.json: which birds have a file, and how many checklists report each. */
export interface WwIndex {
  release: string;
  years: [number, number];
  /** Code → checklists reporting it (0: none; no file). */
  species: Record<string, number>;
}

// ---------------------------------------------------------------- grid

/** [west, south, east, north] of a near-me grid cell 'g25_<row>_<col>'. */
export function cellBox(key: string): [number, number, number, number] {
  const m = /^g25_(\d+)_(\d+)$/.exec(key);
  if (!m) throw new Error(`not a grid cell: ${key}`);
  const south = Number(m[1]) * 0.25 - 90;
  const west = Number(m[2]) * 0.25 - 180;
  return [west, south, west + 0.25, south + 0.25];
}

/** [lon, lat] of a cell's centre. */
export function cellCentre(key: string): [number, number] {
  const [w, s, e, n] = cellBox(key);
  return [(w + e) / 2, (s + n) / 2];
}

/** The cell a point falls in (cell25, re-exported here for the binning tests). */
export const cellOf = (lat: number, lon: number): string => cell25(lat, lon);

// ---------------------------------------------------------------- shares

/** How a cell or week is shown. */
export type ShareStatus = "ok" | "thin" | "hidden";

export interface CellShare {
  cell: string;
  /** Checklists there. */
  lists: number;
  /** Checklists there reporting the bird. */
  det: number;
  /** det / lists, 0-1. */
  share: number;
}

export interface CellShares {
  /** Cells with enough checklists, with the bird's share (0 where it wasn't reported). */
  shown: CellShare[];
  /** Cells with some checklists but too few to say (whether or not the bird was reported). */
  thin: string[];
  /** Reports of the bird in thin cells, not shown. */
  thinDet: number;
  /** Checklists and reports behind the shown cells. */
  lists: number;
  det: number;
}

/**
 * The bird's share of checklists in each grid cell for a season, from its file and the
 * checklists counted (its own when it has them). A cell needs `min` checklists to be shown.
 */
export function cellShares(
  file: Pick<WwFile, "cells" | "effort">,
  shared: Pick<WwEffort, "cells">,
  season: WwSeason = "all",
  min: number = WW_MIN.cellLists,
): CellShares {
  const col = SEASON_COLUMN[season];
  const effort = file.effort ?? shared;
  const det = new Map(file.cells.map((c) => [c[0], c[col]]));
  const out: CellShares = { shown: [], thin: [], thinDet: 0, lists: 0, det: 0 };
  for (const c of effort.cells) {
    const lists = c[col];
    if (lists <= 0) continue;
    const d = Math.min(det.get(c[0]) ?? 0, lists);
    if (lists < min) {
      out.thin.push(c[0]);
      out.thinDet += d;
      continue;
    }
    out.shown.push({ cell: c[0], lists, det: d, share: d / lists });
    out.lists += lists;
    out.det += d;
  }
  return out;
}

export interface BinShare {
  /** Checklists in the bin (week, month). */
  lists: number;
  det: number;
  /** det / lists when status is ok, else null. */
  share: number | null;
  status: ShareStatus;
}

/**
 * Shares for a run of bins (48 weeks, 12 months): each needs `min` checklists; a bin listed in
 * `hidden` (1-based) is one where eBird hides the bird's records, never shown as a share.
 */
export function binShares(
  det: number[],
  lists: number[],
  min: number,
  hidden: number[] = [],
): BinShare[] {
  const h = new Set(hidden);
  return lists.map((n, i) => {
    const d = Math.min(det[i] ?? 0, n);
    if (h.has(i + 1)) return { lists: n, det: d, share: null, status: "hidden" };
    if (n < min) return { lists: n, det: d, share: null, status: "thin" };
    return { lists: n, det: d, share: d / n, status: "ok" };
  });
}

/** The bird's share of checklists in India for each of the 48 weeks. */
export function weekShares(
  file: Pick<WwFile, "weeks" | "effort" | "hidden">,
  shared: Pick<WwEffort, "weeks">,
): BinShare[] {
  const lists = (file.effort ?? shared).weeks;
  return binShares(file.weeks, lists, WW_MIN.weekLists, file.hidden?.weeks ?? []);
}

/** The bird's share of checklists in India for each month: its weeks added up. */
export function monthShares(
  file: Pick<WwFile, "weeks" | "effort" | "hidden">,
  shared: Pick<WwEffort, "weeks">,
): BinShare[] {
  const perMonth = (weeks: number[]) =>
    Array.from({ length: 12 }, (_, m) =>
      weeks.slice(m * 4, m * 4 + 4).reduce((sum, n) => sum + n, 0),
    );
  return binShares(
    perMonth(file.weeks),
    perMonth((file.effort ?? shared).weeks),
    WW_MIN.weekLists,
    monthsOfWeeks(file.hidden?.weeks ?? []),
  );
}

/** The bird's share of checklists in one state for each month, or null if the state is hidden. */
export function stateShares(
  file: Pick<WwFile, "states" | "effort" | "hidden">,
  shared: Pick<WwEffort, "states">,
  state: string,
): BinShare[] | null {
  if (file.hidden?.states.includes(state)) return null;
  const lists = (file.effort ?? shared).states[state] ?? new Array(12).fill(0);
  const det = file.states[state] ?? new Array(12).fill(0);
  return binShares(det, lists, WW_MIN.stateMonthLists, monthsOfWeeks(file.hidden?.weeks ?? []));
}

/** The months (1-12) that hold any of the weeks (1-48). */
export function monthsOfWeeks(weeks: number[]): number[] {
  return [...new Set(weeks.map((w) => Math.ceil(w / 4)))].sort((a, b) => a - b);
}

/**
 * Colour steps for a share on the map: the upper bound of each step. Five, because that is as
 * many steps of one colour as stay clearly apart on a light background.
 */
export const SHARE_STEPS = [0.02, 0.1, 0.25, 0.5, 1] as const;

/** The step (0-4) a share above zero falls in; -1 for zero. */
export function shareStep(share: number): number {
  if (share <= 0) return -1;
  const i = SHARE_STEPS.findIndex((s) => share <= s);
  return i === -1 ? SHARE_STEPS.length - 1 : i;
}

/** A step's range in words: 'up to 2%', '2-5%', … 'over 50%'. */
export function stepLabel(step: number): string {
  const pct = (v: number) => `${Math.round(v * 100)}`;
  if (step <= 0) return `up to ${pct(SHARE_STEPS[0])}%`;
  if (step >= SHARE_STEPS.length - 1)
    return `over ${pct(SHARE_STEPS[SHARE_STEPS.length - 2] as number)}%`;
  return `${pct(SHARE_STEPS[step - 1] as number)}–${pct(SHARE_STEPS[step] as number)}%`;
}

/** A share as a percentage in words: '<1%' for anything below 1% but above zero. */
export function pct(share: number): string {
  const p = share * 100;
  if (p > 0 && p < 1) return "<1%";
  return `${Math.round(p)}%`;
}

// ---------------------------------------------------------------- sensitive species

export interface SensitiveRule {
  /** 'all' (all of India) or eBird state codes. */
  states: "all" | string[];
  /** 'MM-DD'; both or neither. */
  from?: string;
  to?: string;
}
export interface SensitiveEntry {
  code: string;
  en: string;
  sci: string;
  rules: SensitiveRule[];
}

/** Whether a date ('MM-DD') falls in a rule's dates, which can run over the year end. */
export function inDates(mmdd: string, r: Pick<SensitiveRule, "from" | "to">): boolean {
  if (!r.from || !r.to) return true;
  return r.from <= r.to ? mmdd >= r.from && mmdd <= r.to : mmdd >= r.from || mmdd <= r.to;
}

/** Whether eBird hides the bird's records in a state on a date. */
export function hiddenAt(rules: SensitiveRule[], state: string, mmdd: string): boolean {
  return rules.some((r) => (r.states === "all" || r.states.includes(state)) && inDates(mmdd, r));
}

const WEEK_DAYS = (w: number): string[] => {
  const m = Math.ceil(w / 4);
  const q = (w - 1) % 4;
  const first = q * 7 + 1;
  const last = q === 3 ? 31 : first + 6;
  const out: string[] = [];
  for (let d = first; d <= last; d++)
    out.push(`${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`);
  return out;
};

/** The weeks (1-48) that have at least one day in the dates. */
export function weeksInDates(r: Pick<SensitiveRule, "from" | "to">): number[] {
  const out: number[] = [];
  for (let w = 1; w <= 48; w++) if (WEEK_DAYS(w).some((d) => inDates(d, r))) out.push(w);
  return out;
}

export interface SensitiveEffect {
  /** Hidden in all of India all year: nothing to map. */
  whole: boolean;
  /** States hidden all year. */
  states: string[];
  /** Weeks hidden in all of India. */
  weeks: number[];
  /** Rules limited to some states and some dates (left out of the counts, noted in words). */
  partial: SensitiveRule[];
}

/** What eBird's hiding of a bird means for its map and chart. */
export function sensitiveEffect(rules: SensitiveRule[]): SensitiveEffect {
  const out: SensitiveEffect = { whole: false, states: [], weeks: [], partial: [] };
  const weeks = new Set<number>();
  for (const r of rules) {
    const allYear = !r.from || !r.to;
    if (r.states === "all" && allYear) out.whole = true;
    else if (r.states === "all") for (const w of weeksInDates(r)) weeks.add(w);
    else if (allYear) out.states.push(...r.states);
    else out.partial.push(r);
  }
  out.states = [...new Set(out.states)].sort();
  out.weeks = [...weeks].sort((a, b) => a - b);
  return out;
}

const MONTH = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const dayMonth = (mmdd: string) => {
  const [m, d] = mmdd.split("-").map(Number) as [number, number];
  return `${d} ${MONTH[m - 1]}`;
};
const list = (xs: string[]) =>
  xs.length <= 1 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`;

/**
 * In plain words where and when eBird hides the bird, for under its map and chart; null when
 * it doesn't (or hides it everywhere: then sightingsReason says so instead).
 */
export function sensitiveNote(
  rules: SensitiveRule[],
  stateName: (code: string) => string = (c) => c,
): string | null {
  const e = sensitiveEffect(rules);
  if (e.whole || !rules.length) return null;
  const parts: string[] = [];
  if (e.states.length) parts.push(`in ${list(e.states.map(stateName))}`);
  for (const r of rules) {
    if (!r.from || !r.to) continue;
    const when = `from ${dayMonth(r.from)} to ${dayMonth(r.to)}`;
    parts.push(
      r.states === "all"
        ? `everywhere in India ${when}`
        : `in ${list(r.states.map(stateName))} ${when}`,
    );
  }
  return `To protect this bird, eBird hides its sightings ${list(parts)}. Those places and dates are left out here, so the map and chart show only the rest.`;
}

// ---------------------------------------------------------------- movement from sightings

/** A cell's checklists and reports of the bird in one month. */
export interface CellMonth {
  cell: string;
  /** 1-12 */
  month: number;
  lists: number;
  det: number;
}

/** Checklists a cell needs in each of the two seasons to be used for the centres. */
export const MOVE_MIN_CELL_LISTS = 10;
/** Checklists a cell needs in a month to count in that month's centre. */
export const MOVE_MIN_CELL_MONTH_LISTS = 5;
/** Reports of the bird a month needs (in the cells used) for its centre. */
export const MOVE_MIN_MONTH_DET = 20;
/**
 * Reports of the bird each season (April-July, November-February) needs, in the cells used,
 * to compare where it is. A bird that leaves India for part of the year falls short in one.
 */
export const MOVE_MIN_SEASON_DET = 30;
/**
 * Below this the April-July and November-February centres are too close to call a movement:
 * shifts in where people go birding can move them that much. Provisional until it is checked
 * against birds known to stay put (e.g. House Crow) on the full data.
 */
export const MOVE_MIN_SHIFT_KM = 300;

const RAD = Math.PI / 180;

/** The weighted average of points on the sphere, or null when the weights sum to zero. */
export function weightedCentre(pts: [number, number, number][]): [number, number] | null {
  let x = 0;
  let y = 0;
  let z = 0;
  let sum = 0;
  for (const [lon, lat, w] of pts) {
    if (w <= 0) continue;
    x += w * Math.cos(lat * RAD) * Math.cos(lon * RAD);
    y += w * Math.cos(lat * RAD) * Math.sin(lon * RAD);
    z += w * Math.sin(lat * RAD);
    sum += w;
  }
  if (sum <= 0) return null;
  return [Math.atan2(y, x) / RAD, Math.atan2(z, Math.hypot(x, y)) / RAD];
}

/**
 * Whether the bird's sightings show it moving within India. Only cells with enough checklists
 * in both April-July and November-February are used, so a place birded in one season only
 * (high Himalaya in summer) can't pull the centre. Each cell weighs by the bird's share of
 * checklists there, not by the number of checklists. The centre of each season is compared,
 * so a bird absent from India in other months can still show its movement; monthly centres
 * (where a month has enough reports) are kept for drawing.
 */
export function movementFromCells(rows: CellMonth[], status?: string | null): WwMovement {
  const season = (m: number) =>
    MOVE_MONTHS.aprJul.includes(m) ? "a" : MOVE_MONTHS.novFeb.includes(m) ? "n" : null;
  const tot = new Map<string, { a: [number, number]; n: [number, number] }>();
  for (const r of rows) {
    const s = season(r.month);
    if (!s) continue;
    const t = tot.get(r.cell) ?? { a: [0, 0], n: [0, 0] };
    t[s][0] += r.lists;
    t[s][1] += Math.min(r.det, r.lists);
    tot.set(r.cell, t);
  }
  const used = new Set(
    [...tot]
      .filter(([, t]) => t.a[0] >= MOVE_MIN_CELL_LISTS && t.n[0] >= MOVE_MIN_CELL_LISTS)
      .map(([c]) => c),
  );
  const months: (MonthCentre | null)[] = [];
  for (let m = 1; m <= 12; m++) {
    const pts: [number, number, number][] = [];
    let det = 0;
    for (const r of rows) {
      if (r.month !== m || !used.has(r.cell) || r.lists < MOVE_MIN_CELL_MONTH_LISTS) continue;
      const d = Math.min(r.det, r.lists);
      det += d;
      pts.push([...cellCentre(r.cell), d / r.lists]);
    }
    const c = det >= MOVE_MIN_MONTH_DET ? weightedCentre(pts) : null;
    months.push(c ? [round(c[0]), round(c[1]), det] : null);
  }
  const centre = (s: "a" | "n") =>
    weightedCentre(
      [...used].map((c) => {
        const t = tot.get(c) as { a: [number, number]; n: [number, number] };
        return [...cellCentre(c), t[s][1] / t[s][0]] as [number, number, number];
      }),
    );
  const a = centre("a");
  const n = centre("n");
  const shiftKm = a && n ? Math.round(distanceKm(a[0], a[1], n[0], n[1])) : null;
  let detA = 0;
  let detN = 0;
  for (const c of used) {
    const t = tot.get(c) as { a: [number, number]; n: [number, number] };
    detA += t.a[1];
    detN += t.n[1];
  }
  const no = (reason: string): WwMovement => ({ ok: false, reason, shiftKm, months });
  if (detA + detN < 2 * MOVE_MIN_SEASON_DET)
    return no("Too few sightings through the year to tell whether it moves around India.");
  if (Math.min(detA, detN) < MOVE_MIN_SEASON_DET) {
    const [more, less] =
      detA > detN ? ["April–July", "November–February"] : ["November–February", "April–July"];
    return no(
      `It's reported in India mainly in ${more} and too rarely in ${less} to compare where it is, so no movement within India is drawn.`,
    );
  }
  if (shiftKm === null)
    return no("Too few sightings through the year to tell whether it moves around India.");
  if (shiftKm < MOVE_MIN_SHIFT_KM) {
    const hills = (status ?? "").includes("altitudinal")
      ? " Moving up and down the hills is too short a distance to show on this map."
      : "";
    return no(
      `Seen in much the same parts of India all year: where it's reported shifts by about ${shiftKm} km between April–July and November–February, too little to call a movement.${hills}`,
    );
  }
  return { ok: true, reason: null, shiftKm, months };
}

const round = (v: number) => Math.round(v * 1000) / 1000;

// ---------------------------------------------------------------- reasons

export interface SightingsInput {
  /** The EBD summaries have been built (where-when/index.json exists). */
  loaded: boolean;
  years: [number, number] | null;
  /** Checklists reporting the bird in India (0 or undefined: none). */
  total: number | undefined;
  /** National migratory status (India Checklist). */
  status: string | null | undefined;
  /** eBird's rules for hiding it, if it is a sensitive species. */
  sensitive: SensitiveRule[] | undefined;
}

const yearsWords = (y: [number, number] | null) => (y ? `in ${y[0]}–${y[1]}` : "");

/**
 * Why a bird has no map or chart from eBird sightings, in plain words, or null when it has
 * them. Shared by the map and the chart; whereReason/whenReason add what only one of them needs.
 */
export function sightingsReason(i: SightingsInput): string | null {
  if (i.sensitive && sensitiveEffect(i.sensitive).whole)
    return "To protect this bird from disturbance and trapping, eBird hides where it is seen, so its sightings can't be mapped or charted here.";
  if (!i.loaded) return "eBird's long-term sightings for India haven't been added to Parava yet.";
  const n = i.total ?? 0;
  const when = yearsWords(i.years);
  if (n === 0) {
    if (i.sensitive?.length)
      return `No eBird checklist from India reported it ${when} outside the places and dates where eBird hides it to protect it.`;
    if ((i.status ?? "").includes("extirpated"))
      return `It no longer occurs in India: no eBird checklist from India reported it ${when}.`;
    return `No eBird checklist from India reported it ${when}.`;
  }
  if (n < WW_MIN.speciesLists) {
    const hidden = i.sensitive?.length ? " eBird also hides some of its sightings." : "";
    return `Too few records in India to say: only ${n} checklist${n === 1 ? "" : "s"} reported it ${when} (at least ${WW_MIN.speciesLists} are needed).${hidden}`;
  }
  return null;
}

/** Why there is no "where" map, or null. `shares`: once loaded, the cells for the season shown. */
export function whereReason(i: SightingsInput, shares?: CellShares): string | null {
  const r = sightingsReason(i);
  if (r || !shares) return r;
  if (shares.det === 0)
    return shares.thinDet > 0
      ? "It has been reported only in places with too few checklists to say how often it's seen there."
      : "It wasn't reported in this season anywhere with enough checklists.";
  return null;
}

/** Why there is no "when" chart, or null. `bins`: once loaded, the weeks or months shown. */
export function whenReason(i: SightingsInput, bins?: BinShare[]): string | null {
  const r = sightingsReason(i);
  if (r || !bins) return r;
  if (!bins.some((b) => b.status === "ok"))
    return bins.some((b) => b.status === "hidden")
      ? "eBird hides this bird's sightings here for the whole year."
      : "Too few checklists here to say when it's seen.";
  return null;
}

/** Why the sightings show no movement within India (a line), or null when they do. */
export function movementReason(i: SightingsInput, movement?: WwMovement | null): string | null {
  const r = sightingsReason(i);
  if (r) return r;
  if (!movement) return null;
  return movement.ok ? null : movement.reason;
}

/**
 * One plain line on whether the bird moves within India, for the top of the section; null when
 * the sightings can't say. Read from movementFromCells' result and reason.
 */
export function movementSummary(m: WwMovement | null): string | null {
  if (!m) return null;
  if (m.ok)
    return m.shiftKm === null
      ? null
      : `Where it's seen in India shifts by about ${(Math.round(m.shiftKm / 50) * 50).toLocaleString("en-IN")} km between summer and winter.`;
  const reason = m.reason ?? "";
  if (reason.startsWith("Seen in much the same parts"))
    return reason.includes("up and down the hills")
      ? "Seen in much the same parts of India all year, but may move up and down the hills."
      : "Seen in much the same parts of India all year.";
  // The reason names the season with more sightings first
  if (reason.includes("mainly in November")) return "Seen in India mainly in winter.";
  if (reason.includes("mainly in April")) return "Seen in India mainly in summer.";
  return null;
}

// ---------------------------------------------------------------- modelled range (eBird S&T)

/** ranges/index.json: per bird, whether S&T models it and the range seasons near India. */
export interface RangeIndexEntry {
  /** S&T has a model for the bird. */
  model: boolean;
  /** Seasons with a range near India ('breeding', 'nonbreeding', 'resident'). */
  seasons: string[];
  /** S&T treats it as resident (no seasons). */
  resident: boolean;
}
export type RangeIndex = Record<string, RangeIndexEntry>;

/** ranges/{code}.json: S&T's range outlines near India. */
export interface RangeFile {
  code: string;
  version: number;
  resident: boolean;
  ranges: { season: string; coords: number[][][][] }[];
  built: string;
}

/** [west, south, east, north] around India that a range must reach to be shown. */
export const RANGE_BOX: [number, number, number, number] = [66, 5, 99, 38];

/**
 * Why a bird has no modelled range ("where it lives", from eBird Status & Trends), in plain
 * words, or null when it has one. `index` null: the ranges haven't been built.
 */
export function rangeReason(index: RangeIndex | null, code: string): string | null {
  if (!index) return "eBird Status & Trends ranges haven't been added to Parava yet.";
  const e = index[code];
  if (!e) return "This bird hasn't been checked against eBird Status & Trends yet.";
  if (!e.model)
    return "eBird Status & Trends hasn't modelled this bird, so there's no modelled range.";
  if (!e.seasons.length)
    return "eBird Status & Trends' model for this bird has no range in or near India that passed its review.";
  return null;
}
