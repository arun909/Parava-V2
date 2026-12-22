/**
 * State status (docs/Parava — eBird data plan.md, "Features"): how each species occurs in each
 * state, read from the years it was recorded there and the share of outings reporting it. The
 * pipeline (pipeline/src/features/state_species/) applies these rules; the site shows the result
 * and can explain the words with them.
 *
 * Words, as a state checklist uses them:
 *   regular     recorded in most years the state was watched (rare-but-regular counts)
 *   irregular   recorded in some years, not most
 *   vagrant     one or two years and a tiny share of outings: a stray (an old one too)
 *   historical  recorded in several years since 2000, but not in the recent window although
 *               the state was watched
 *   uncertain   recorded, but the state had too few outings to tell which of the above
 */

export type StateOccurrence = "regular" | "irregular" | "vagrant" | "historical" | "uncertain";

export const STATE_OCCURRENCES: readonly StateOccurrence[] = [
  "regular",
  "irregular",
  "vagrant",
  "historical",
  "uncertain",
];

/** Thresholds for the words above. A change reruns the feature (feature_run.rules_hash). */
export const STATE_SPECIES_RULES = {
  /** The recent window: the last this-many full years of the release (relOct-2026: 2016-2025). */
  windowYears: 10,
  /** A year counts as "watched" in a state when it had at least this many outings. */
  minYearOutings: 100,
  /**
   * The least judged years for a firm word. A judged year is a watched year in the window, or a
   * year the species was recorded there (a record is evidence however thin the year).
   */
  minJudgedYears: 5,
  /** Regular: recorded in at least this share of judged years. */
  regularYearShare: 0.7,
  /**
   * Vagrant: recorded in at most this many years of the window ... (with no record in the
   * window, at most this many years since 2000; more is 'historical')
   */
  vagrantMaxYears: 2,
  /** ... and in at most this many years since 2000 (more is a species that used to occur) ... */
  vagrantMaxYearsEver: 5,
  /** ... and on less than this share of the window's rate-usable outings in the state. */
  vagrantMaxShare: 0.005,
  /**
   * A thinly watched state still calls a species regular when it is on at least this share of
   * the window's rate-usable outings and was recorded in at least thinRegularMinYears years.
   * Such a row is 'limited'.
   */
  thinRegularShare: 0.01,
  thinRegularMinYears: 3,
} as const;

export type StateSpeciesRules = typeof STATE_SPECIES_RULES;

/** What the words are read from, for one species in one state. */
export interface StateStats {
  /** Last year with a record, since 2000 (the partial current year included). */
  lastYear: number;
  /** Distinct years with a record since 2000. */
  yearsTotal: number;
  /** Distinct years with a record in the window. */
  yearsRecorded: number;
  /** Watched years in the window (minYearOutings), recorded or not. */
  yearsWatched: number;
  /** Judged years: watched years plus recorded years that weren't watched. */
  yearsJudged: number;
  /** Share of the window's rate-usable outings in the state reporting it; null if none. */
  freq: number | null;
}

export interface StateWord {
  occurrence: StateOccurrence;
  /** True when the word rests on thin coverage (uncertain, or regular in a thin state). */
  limited: boolean;
}

/** The word for one species in one state; the window is [from, to]. */
export function classifyState(
  s: StateStats,
  windowFrom: number,
  r: StateSpeciesRules = STATE_SPECIES_RULES,
): StateWord {
  if (s.lastYear < windowFrom) {
    // Nothing in the window: an old stray stays a vagrant; more years is a species that left
    if (s.yearsWatched < r.minJudgedYears) return { occurrence: "uncertain", limited: true };
    return s.yearsTotal <= r.vagrantMaxYears
      ? { occurrence: "vagrant", limited: false }
      : { occurrence: "historical", limited: false };
  }
  if (s.yearsJudged < r.minJudgedYears)
    return (s.freq ?? 0) >= r.thinRegularShare && s.yearsRecorded >= r.thinRegularMinYears
      ? { occurrence: "regular", limited: true }
      : { occurrence: "uncertain", limited: true };
  if (s.yearsRecorded >= r.regularYearShare * s.yearsJudged)
    return { occurrence: "regular", limited: false };
  if (
    s.yearsRecorded <= r.vagrantMaxYears &&
    s.yearsTotal <= r.vagrantMaxYearsEver &&
    (s.freq ?? 0) < r.vagrantMaxShare
  )
    return { occurrence: "vagrant", limited: false };
  return { occurrence: "irregular", limited: false };
}

/** One state in a species' published result. */
export interface StateSpeciesEntry {
  /** State scope code, 'IN-KL'. */
  state: string;
  occurrence: StateOccurrence;
  limited: boolean;
  firstYear: number;
  lastYear: number;
  /** Years recorded in the window, out of the judged years. */
  yearsRecorded: number;
  yearsJudged: number;
  /** Outings reporting it since 2000 (shared copies once). */
  nRecords: number;
  /** Share of the window's rate-usable outings in the state reporting it. */
  freq: number | null;
}

/** state_species in a species bundle (features.state_species.result). */
export interface StateSpeciesResult {
  /** The recent window the words are read over. */
  window: { from: number; to: number };
  /** Count of states per word. */
  counts: Record<StateOccurrence, number>;
  /** States with a record since 2000, by word (regular first), then by state code. */
  states: StateSpeciesEntry[];
}
