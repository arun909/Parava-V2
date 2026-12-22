/**
 * "Arriving near me" on the Migration page: which visiting birds to expect in a district, and
 * which district a visitor is in. Pure functions, so they can be unit-tested; arriving-data.ts
 * does the file reading.
 *
 * Two eBird features answer it (docs/Parava — eBird data plan.md). The district calendar says how
 * often a bird is reported there each month. The arrival weeks are the state's: most districts
 * have too few outings to date an arrival. Both are the usual pattern of past years, not a
 * forecast for this year.
 */
import { type MigrantKind, type PhenologySeason, weekDelta } from "@parava/shared";
import type { MigrantSeason } from "./migration";
import type { DistrictPoint } from "./near";

/** Arrivals shown: from this many weeks ago (just in) to this many weeks ahead (week48 weeks). */
export const ARRIVING_SPAN = { before: 1, after: 4 } as const;

/**
 * How likely somebody reports a bird in the district in a month, from its share of the month's
 * outings in past years. Checked on January 2025 against 2016-2024, in districts with enough
 * outings: a share of 5% or more was reported again 93-99% of the time, 1-5% 73%, under 1% 34%.
 */
export type Chance = "very-likely" | "likely" | "possible";
export const CHANCE_LABEL: Record<Chance, string> = {
  "very-likely": "Very likely",
  likely: "Likely",
  possible: "Possible",
};
export const chanceOf = (share: number): Chance =>
  share >= 0.05 ? "very-likely" : share >= 0.01 ? "likely" : "possible";

/** One visiting bird on a district's calendar. */
export interface ArrivingBird {
  /** eBird species code, the species page's slug. */
  code: string;
  name: string;
  /** Null for birds with no migrant type (local and altitudinal movers). */
  kind: MigrantKind | null;
  photo: string | null;
  /** The photo's credit line. */
  credit: string | null;
  /** Share of outings reporting it, January first; null for a month that isn't counted. */
  share: (number | null)[];
  /** Its usual weeks in the state; null when they aren't known. */
  season: MigrantSeason | null;
  /** The last day it was reported in the district ('2026-12-14'), in the recent sightings. */
  seen: string | null;
}

/** /near/arriving/{district}.json */
export interface ArrivingFile {
  district: string;
  name: string;
  state: string;
  stateName: string;
  /** The years the shares come from, e.g. [2016, 2025]. */
  years: [number, number];
  /** [west, south, east, north] of the district's hotspots; null without any. */
  bbox: [number, number, number, number] | null;
  /** Per month, January first: 'none' is too few outings to say, 'limited' a rough guide. */
  months: ("ok" | "limited" | "none")[];
  /** Whether any bird has arrival weeks in the state. */
  hasWeeks: boolean;
  birds: ArrivingBird[];
}

/** /near/districts.json: the districts with a calendar, by state, for the picker. */
export interface ArrivingState {
  code: string;
  name: string;
  districts: [code: string, name: string][];
}

export interface ArrivingRow {
  bird: ArrivingBird;
  chance: Chance;
  /** The week it usually arrives in the state; null in the "expected" list. */
  arriveWeek: number | null;
  /** The arrival week varies a lot between years, or rests on few years. */
  rough: boolean;
}

/** The month (0-11) of a week48. */
export const monthOfWeek = (week: number): number => Math.floor((week - 1) / 4);

/** A bird's arrival weeks: its main season's and, with two seasons, the second's. */
function arrivals(s: MigrantSeason): PhenologySeason["arriveWeek"][] {
  return s[3] === undefined ? [s[1]] : [s[1], s[3]];
}

/**
 * The two lists for a week: birds that usually arrive in the state about now or in the coming
 * weeks, soonest first, and the other visitors likely in the district this month, most often
 * reported first. A bird is only in one of them.
 */
export function arrivingNear(
  birds: ArrivingBird[],
  week: number,
): { soon: ArrivingRow[]; expected: ArrivingRow[] } {
  const now = monthOfWeek(week);
  const soon: (ArrivingRow & { d: number; share: number })[] = [];
  const expected: (ArrivingRow & { share: number })[] = [];
  for (const bird of birds) {
    const next = bird.season
      ? arrivals(bird.season)
          .map((w) => ({ w, d: weekDelta(week, w) }))
          .filter(({ d }) => d >= -ARRIVING_SPAN.before && d <= ARRIVING_SPAN.after)
          .sort((a, b) => a.d - b.d)[0]
      : undefined;
    if (next) {
      // The bird is there from its arrival on, so the month after counts too
      const m = monthOfWeek(next.w);
      const share = Math.max(bird.share[m] ?? 0, bird.share[(m + 1) % 12] ?? 0);
      // On the calendar for another time of year only: not a bird to expect here now
      if (share > 0) {
        soon.push({
          bird,
          chance: chanceOf(share),
          arriveWeek: next.w,
          rough: bird.season?.[0] === 1,
          d: next.d,
          share,
        });
      }
      continue;
    }
    const share = bird.share[now] ?? 0;
    if (chanceOf(share) !== "possible") {
      expected.push({ bird, chance: chanceOf(share), arriveWeek: null, rough: false, share });
    }
  }
  soon.sort((a, b) => a.d - b.d || b.share - a.share);
  expected.sort((a, b) => b.share - a.share);
  return { soon, expected };
}

/** Squared distance in degrees, longitude scaled to the latitude. */
const dist2 = (lat: number, lon: number, la: number, lo: number): number =>
  (la - lat) ** 2 + ((lo - lon) * Math.cos((lat * Math.PI) / 180)) ** 2;

/** The states of the districts whose centres are closest: where to look for the closest hotspot. */
export function statesNear(points: DistrictPoint[], lat: number, lon: number, n = 5): string[] {
  const closest = points
    .map(([code, la, lo]) => ({ code, d: dist2(lat, lon, la, lo) }))
    .sort((a, b) => a.d - b.d)
    .slice(0, n);
  return [...new Set(closest.map((c) => c.code.split("-").slice(0, 2).join("-")))];
}

/** A location further than this from every hotspot isn't in India, or can't be placed. */
export const MAX_HOTSPOT_KM = 100;

/**
 * The district of the closest hotspot, or null when none is within MAX_HOTSPOT_KM. Left-out
 * hotspots land in their own district about 94% of the time this way, against 84% by the closest
 * district centre; a visitor near a border may still need to correct it.
 */
export function nearestDistrict(
  hotspots: { district: string; lat: number; lon: number }[],
  lat: number,
  lon: number,
): string | null {
  let best: string | null = null;
  let bd = (MAX_HOTSPOT_KM / 111.2) ** 2;
  for (const h of hotspots) {
    const d = dist2(lat, lon, h.lat, h.lon);
    if (d < bd) {
      bd = d;
      best = h.district;
    }
  }
  return best;
}
