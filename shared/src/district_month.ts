/**
 * District calendar (docs/Parava — eBird data plan.md, "Features"): for every district, which
 * species are recorded in each month and how often, each species' best months, how many species
 * a month holds and how many of them are visitors rather than residents.
 *
 * Every share is of rate-usable outings (complete; travelling, stationary or area; at most 5 h
 * and 10 km; shared copies once, RATE_RULE in ebd.ts) in the district and month, pooled over the
 * "normal" window: the last DM_RULES.years full years of the release (2016-2025 in relOct-2026).
 * A district-month needs DM_RULES.minMonthLists outings to say anything; below
 * DM_RULES.okMonthLists its numbers are 'limited'.
 *
 * Built by pipeline/src/features/district_month/. Only derived numbers are published, never
 * eBird records (eBird terms; Parava is non-commercial).
 */
import type { EbdStamp } from "./feature.ts";

/** The thresholds every district and species is held to. */
export const DM_RULES = {
  /** The normal window: this many full years, ending with the release's last full year. */
  years: 10,
  /** Rate-usable outings in a district-month (over the window) for the month to count at all. */
  minMonthLists: 10,
  /** ... and for its numbers to be 'ok' rather than 'limited'. */
  okMonthLists: 30,
  /**
   * A species is on a district's calendar with this many outings reporting it in the district's
   * counted months, in at least minSpeciesYears different years: one-off vagrants stay off.
   */
  minSpeciesHits: 3,
  minSpeciesYears: 2,
  /** A month is one of the species' best when its share is at least this part of its peak ... */
  bestShareOfPeak: 0.75,
  /** ... and at least this many outings report it then, so a thin month can't top the chart. */
  bestMinHits: 3,
  /**
   * Resident or visitor, for species whose national movement doesn't say (mixed, local,
   * altitudinal, within-India, uncertain): resident in the district when, in at least
   * residentMonthShare of its counted months, its share reaches residentShareOfPeak of its peak
   * (so a few stray records outside the season don't make a visitor resident). Judged only where
   * at least residentMinMonths are counted; elsewhere a movement starting 'resident' says resident.
   */
  residentMonthShare: 0.75,
  residentShareOfPeak: 0.25,
  residentMinMonths: 6,
  /** Districts listed in a species bundle (highest peak share first); the count covers all. */
  publishTopDistricts: 25,
} as const;

/** Whether a species lives in the district all year or comes for part of it. */
export type DmLocalStatus = "resident" | "visitor";

/** What the national movement (SoIB migratory status) says, before the district's own data. */
export type DmMovementClass = "resident" | "visitor" | "mixed";

/**
 * The SoIB migratory status as a class: 'resident' (and 'resident-extirpated') is resident; a
 * status made only of winter, summer or passage migration is visitor; anything with a resident
 * part, local, altitudinal or within-India movement, 'uncertain' or none is mixed, and the
 * district's data decides.
 */
export function dmMovementClass(movement: string | null): DmMovementClass {
  if (!movement) return "mixed";
  if (movement === "resident" || movement === "resident-extirpated") return "resident";
  if (/resident|local-migrant|altitudinal|within-india|uncertain/.test(movement)) return "mixed";
  if (/(winter|summer|passage)-migrant|localized-summer/.test(movement)) return "visitor";
  return "mixed";
}

/**
 * Resident or visitor in a district: from the movement class, or for a mixed species from the
 * months its share reaches residentShareOfPeak of its peak, out of the district's counted months.
 * build.ts does the same in SQL; its test holds the two together.
 */
export function dmLocalStatus(
  cls: DmMovementClass,
  monthsNearPeak: number,
  monthsCounted: number,
  movement: string | null = null,
): DmLocalStatus {
  if (cls !== "mixed") return cls;
  if (monthsCounted >= DM_RULES.residentMinMonths)
    return monthsNearPeak / monthsCounted >= DM_RULES.residentMonthShare ? "resident" : "visitor";
  return movement?.startsWith("resident") ? "resident" : "visitor";
}

/** One district in a species bundle's district_month result. */
export interface DmSpeciesDistrict {
  /** District scope code, e.g. 'IN-KL-TV'. */
  code: string;
  local: DmLocalStatus;
  /** Best months, 1-12; empty when no month has bestMinHits outings. */
  best: number[];
  /** Highest monthly share of outings reporting it, 0-1. */
  peak: number;
  /** Months it is recorded in. */
  months: number;
  /** True when every month it's recorded in has fewer than okMonthLists outings. */
  limited: boolean;
}

/** district_month's result in a species bundle (species/<slug>.json). */
export interface DmSpeciesResult {
  /** The normal window, e.g. [2016, 2025]. */
  years: [number, number];
  /** Districts with the species on their calendar. */
  nDistricts: number;
  /** As resident and as visitor. */
  nResident: number;
  nVisitor: number;
  /**
   * Months eBird hides the species in all of India (sensitive species): left out of every
   * calendar, so they say nothing about whether it is there. Usually empty.
   */
  hiddenMonths: number[];
  /** The top DM_RULES.publishTopDistricts districts, well-counted first, highest peak share first. */
  districts: DmSpeciesDistrict[];
}

/** One month of a district's calendar. */
export interface DmMonth {
  month: number;
  /** Rate-usable outings over the window; null when below minMonthLists (not counted). */
  nLists: number | null;
  nSpecies: number | null;
  nResident: number | null;
  nVisitor: number | null;
  /** nVisitor / nSpecies. */
  visitorShare: number | null;
  /** Counted, but with fewer than okMonthLists outings. */
  limited: boolean;
}

/** One species on a district's calendar. */
export interface DmDistrictSpecies {
  taxonId: string;
  local: DmLocalStatus;
  best: number[];
  /**
   * Twelve shares, January first: 0 when counted but not recorded, null when the month isn't
   * counted or eBird hides the species then (hiddenMonths).
   */
  share: (number | null)[];
}

/** districts/<code>.json: one district's calendar. */
export interface DmDistrictFile {
  stamp: EbdStamp;
  code: string;
  years: [number, number];
  months: DmMonth[];
  /** Highest peak share first. */
  species: DmDistrictSpecies[];
}
