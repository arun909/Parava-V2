/**
 * Rules for "Two homes" (range_season). The thresholds live in shared/src/range_season.ts so
 * the site can explain them; this file adds the version and the per-species decision.
 *
 * Who gets a result:
 *   - extirpated species and passage migrants (rules.notApplicable): not_applicable.
 *   - migrants (SoIB movement names any kind of migrant, including altitudinal and partial
 *     migrants): ok when both seasons are present in India and the overlap can be read on
 *     cells; limited when only on districts; too_few when the data is short; not_applicable
 *     when the species is in India in one season only, or neither.
 *   - residents and species of uncertain status: not_applicable, unless the data shows a clear
 *     seasonal shift (both seasons present, overlap read on cells and below
 *     residentMaxOverlap): then ok with the flag 'resident-shift'.
 */
import type { FeatureStatus } from "@parava/shared";
// Not in shared's index yet: the integration step adds it there.
import {
  RANGE_SEASON_RULES,
  type RangeSeason,
  type RangeSeasonFlag,
  relativeOverlap,
} from "../../../../shared/src/range_season.ts";

export { RANGE_SEASON_RULES };

export const RANGE_SEASON_VERSION = "1";
export const FEATURE_NAME = "range_season";

/** The rules with their literal types widened, so a test or a tuning run can change them. */
type Widen<T> = T extends number
  ? number
  : T extends string
    ? string
    : T extends readonly (infer U)[]
      ? readonly Widen<U>[]
      : T extends object
        ? { readonly [K in keyof T]: Widen<T[K]> }
        : T;
export type Rules = Widen<typeof RANGE_SEASON_RULES>;

/** One season's figures for a species, across India. */
export interface SeasonStats {
  /** Rate-usable outings reporting it. */
  hits: number;
  /** Share of rate-usable outings in India reporting it. */
  freq: number;
  /** Outings with a breeding code. */
  breeding: number;
  /** Cells with a rate-usable hit or breeding evidence. */
  cells: number;
}

/** The overlap of the two seasons on one kind of place (rules: RANGE_SEASON_RULES). */
export interface OverlapStats {
  /** Schoener's D between the seasons on all years; null when a season has no hit. */
  overlap: number | null;
  /** Mean D within a season, odd vs even years: the noise floor. */
  within: number | null;
  /** Mean D between the seasons across halves (winter odd vs summer even, and the reverse). */
  between: number | null;
  /** Places sampled in both seasons and halves where the species was reported. */
  units: number;
}

export interface SpeciesStats {
  movement: string | null;
  winter: SeasonStats;
  summer: SeasonStats;
  cell: OverlapStats;
  district: OverlapStats;
}

export interface Decision {
  status: FeatureStatus;
  reason: string | null;
  level?: "cell" | "district";
  /** Relative overlap (between / within, capped at 1). */
  overlap?: number;
  distinct?: boolean;
  flags: RangeSeasonFlag[];
}

export const isExtirpated = (movement: string | null): boolean =>
  !!movement && movement.includes("extirpated");

/** Any kind of migrant in SoIB's movement names ('resident-and-winter-migrant' counts). */
export const isMigrant = (movement: string | null): boolean =>
  !!movement && !isExtirpated(movement) && movement.includes("migrant");

/**
 * Whether a season is a range in India rather than a few stragglers or passage birds. Breeding
 * evidence can stand in for share in summer only, and not in the season SoIB says it lacks.
 */
export function seasonPresent(
  season: RangeSeason,
  s: SeasonStats,
  other: SeasonStats,
  r: Rules,
  movement: string | null = null,
): boolean {
  if (s.hits < r.minSeasonHits || s.cells < r.minSeasonCells) return false;
  const off = r.offSeason[movement ?? ""] === season;
  if (s.freq >= (off ? r.offSeasonMinShare : r.minSeasonShare) * other.freq) return true;
  return (
    season === "summer" &&
    !off &&
    s.breeding >= r.minSeasonBreeding &&
    s.freq >= r.minSeasonShareWithBreeding * other.freq
  );
}

const months: Record<RangeSeason, string> = { winter: "Dec-Feb", summer: "May-Aug" };
const round2 = (x: number) => Math.round(x * 100) / 100;

export function decide(s: SpeciesStats, r: Rules = RANGE_SEASON_RULES): Decision {
  if (isExtirpated(s.movement))
    return { status: "not_applicable", reason: "extirpated in India", flags: [] };
  if (r.notApplicable.includes(s.movement ?? ""))
    return {
      status: "not_applicable",
      reason: `${s.movement}: no winter or summer range in India`,
      flags: [],
    };
  const migrant = isMigrant(s.movement);
  const resident = (why: string): Decision => ({
    status: "not_applicable",
    reason: `${s.movement ?? "movement unknown"}; ${why}`,
    flags: [],
  });

  const hits = s.winter.hits + s.summer.hits;
  if (hits < r.minHits) {
    const why = `${hits} rate-usable outings reported it in ${months.winter} and ${months.summer} (< ${r.minHits})`;
    return migrant ? { status: "too_few", reason: why, flags: [] } : resident(why);
  }
  const w = seasonPresent("winter", s.winter, s.summer, r, s.movement);
  const su = seasonPresent("summer", s.summer, s.winter, r, s.movement);
  if (!w || !su) {
    if (!migrant) {
      // A resident short of records in one season is not evidence that it leaves
      const [few, n] = w
        ? (["summer", s.summer.hits] as const)
        : (["winter", s.winter.hits] as const);
      return resident(
        !w && !su
          ? "too few records in either season to compare"
          : `too few ${few} records to compare (${n} rate-usable outings)`,
      );
    }
    const why =
      !w && !su
        ? `few records in ${months.winter} or ${months.summer} (passes through)`
        : w
          ? `in India in winter only (${s.summer.hits} rate-usable outings in ${months.summer})`
          : `in India in summer only (${s.winter.hits} rate-usable outings in ${months.winter})`;
    return { status: "not_applicable", reason: why, flags: [] };
  }

  /** The relative overlap on a kind of place, when it can be read there. */
  const readable = (o: OverlapStats, minUnits: number): number | null =>
    o.units >= minUnits && o.within !== null && o.within >= r.minWithin
      ? relativeOverlap(o.between, o.within)
      : null;
  const atCells = readable(s.cell, r.minOverlapCells);
  const atDistricts = readable(s.district, r.minOverlapDistricts);
  if (!migrant) {
    if (atCells !== null && atCells < r.residentMaxOverlap)
      return {
        status: "ok",
        reason: `listed as ${s.movement ?? "of unknown movement"}, but summer and winter ranges overlap only ${round2(atCells)}`,
        level: "cell",
        overlap: atCells,
        distinct: true,
        flags: ["resident-shift"],
      };
    return resident(
      atCells !== null
        ? `no clear seasonal shift (overlap ${round2(atCells)})`
        : "no clear seasonal shift",
    );
  }
  if (atCells !== null)
    return {
      status: "ok",
      reason: null,
      level: "cell",
      overlap: atCells,
      distinct: atCells < r.distinctMaxOverlap,
      flags: [],
    };
  if (atDistricts !== null)
    return {
      status: "limited",
      reason: `overlap read on districts: cells too few or too patchy (${s.cell.units} cells sampled in both seasons have it)`,
      level: "district",
      overlap: atDistricts,
      distinct: atDistricts < r.distinctMaxOverlap,
      flags: [],
    };
  return {
    status: "too_few",
    reason: `only ${s.cell.units} cells and ${s.district.units} districts sampled in both seasons have it, or too patchy to compare`,
    flags: [],
  };
}
