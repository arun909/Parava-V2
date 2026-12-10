/**
 * "Near you this week" on the home page: which migrants to show for a place, and which place
 * a visitor is in. Pure functions, so they can be unit-tested; near-data.ts does the file reading.
 *
 * eBird's recent feed gives the latest report of each species in each district (the pipeline asks
 * per district), so the honest measure of how widespread a bird is this week is the number of a
 * state's districts that reported it. It is not a count of sites or a likelihood.
 */
import { daysAgo, type RecentFile, stateOf } from "@parava/shared";

export const NEAR_DAYS = 7;
export const NEAR_LIMIT = 12;

/** Any status with a migratory part, except populations that no longer occur. */
export function isMigrant(status: string | null | undefined): boolean {
  return !!status && /winter|summer|passage/.test(status) && !status.includes("extirpated");
}

/** A short status for a card: the first part of the status, in plain words. */
export function shortStatus(status: string | null | undefined): string {
  const s = status ?? "";
  if (s.startsWith("winter")) return "Winter visitor";
  if (s.startsWith("summer")) return "Summer visitor";
  if (s.startsWith("passage")) return "Passage migrant";
  if (s.startsWith("within-india")) return "Migrant within India";
  if (s.startsWith("resident-and-winter")) return "Resident, more in winter";
  if (s.startsWith("resident-and-summer") || s.startsWith("resident-and-localized-summer")) {
    return "Resident, more in summer";
  }
  if (s.startsWith("local-migrant")) return "Local migrant";
  if (s.startsWith("localized")) return "Local visitor";
  return "Migrant";
}

export interface RankedBird {
  code: string;
  /** Districts of the state with a report in the window. */
  districts: number;
  /** Biggest single count in the window; 0 when only marked present. */
  maxCount: number;
}

/**
 * Migrants reported in the last `days` days (counted back from `now`), the most widespread first.
 * Ties go to the bigger single count, then to the species code so the order is stable.
 */
export function rankMigrants(
  file: RecentFile,
  statusOf: (code: string) => string | null | undefined,
  now: Date,
  days = NEAR_DAYS,
): RankedBird[] {
  const by = new Map<string, { districts: Set<string>; maxCount: number }>();
  for (const [code, i, at, n] of file.rows) {
    if (daysAgo(at, now) >= days || !isMigrant(statusOf(code))) continue;
    const loc = file.locs[i];
    if (!loc) continue;
    const e = by.get(code) ?? { districts: new Set<string>(), maxCount: 0 };
    e.districts.add(loc[4]);
    e.maxCount = Math.max(e.maxCount, n ?? 0);
    by.set(code, e);
  }
  return [...by]
    .map(([code, e]) => ({ code, districts: e.districts.size, maxCount: e.maxCount }))
    .sort(
      (a, b) => b.districts - a.districts || b.maxCount - a.maxCount || (a.code < b.code ? -1 : 1),
    );
}

/** [district code, lat, lon]: the middle of a district's eBird hotspots. */
export type DistrictPoint = [code: string, lat: number, lon: number];

/** Mean position of each district's hotspots. Districts without hotspots are left out. */
export function districtCentres(
  hotspots: { district: string; lat: number; lon: number }[],
): DistrictPoint[] {
  const m = new Map<string, [number, number, number]>();
  for (const h of hotspots) {
    const e = m.get(h.district) ?? [0, 0, 0];
    m.set(h.district, [e[0] + h.lat, e[1] + h.lon, e[2] + 1]);
  }
  const r = (x: number) => Math.round(x * 1000) / 1000;
  return [...m].map(([code, [la, lo, n]]) => [code, r(la / n), r(lo / n)]);
}

/** The state whose nearest district centre is closest to a point; null if there are none. */
export function nearestState(points: DistrictPoint[], lat: number, lon: number): string | null {
  const k = Math.cos((lat * Math.PI) / 180);
  let best: string | null = null;
  let bd = Number.POSITIVE_INFINITY;
  for (const [code, la, lo] of points) {
    const d = (la - lat) ** 2 + ((lo - lon) * k) ** 2;
    if (d < bd) {
      bd = d;
      best = code;
    }
  }
  return best ? stateOf(best) : null;
}

/** One card, packed: [slug, English name, short status, districts, photo src, credit, licence, photo page]. */
export type NearCard = [
  slug: string,
  name: string,
  status: string,
  districts: number,
  photo: string | null,
  credit: string | null,
  licence: string | null,
  sourceUrl: string | null,
];

/** /near/{state}.json */
export interface NearFile {
  state: string;
  name: string;
  nDistricts: number;
  /** All migrants reported in the window, not just the cards. */
  total: number;
  days: number;
  fetchedAt: string | null;
  birds: NearCard[];
}
