/**
 * Recent sightings (last 30 days) from the eBird API, as the site and map read them.
 *
 * Files are packed: places once in `locs`, sightings as tuples in `rows`, which keeps a busy
 * state's file several times smaller than an array of objects. Use {@link unpackRecent} to read.
 * Personal (private) locations keep their coordinates but never their name.
 * eBird already withholds sensitive species from these API results.
 */
import type { RegionCode } from "./region.ts";

/** One eBird observation as returned by data/obs/{region}/recent (and …/notable). */
export interface EbirdObs {
  speciesCode: string;
  comName: string;
  sciName: string;
  locId: string;
  locName: string;
  obsDt: string; // '2026-11-04 16:12' (local) or '2026-11-04' (no time)
  howMany?: number | undefined; // absent when counted as 'X'
  lat: number;
  lng: number;
  obsValid: boolean;
  obsReviewed: boolean;
  locationPrivate: boolean;
  subId: string;
  subnational2Code?: string;
  subnational1Code?: string;
}

/** A sighting the site can show. */
export interface Sighting {
  code: string; // eBird species code = species slug
  subId: string; // eBird checklist, for the "view on eBird" link
  at: string; // '2026-11-04 16:12' or '2026-11-04', local time
  n: number | null; // null when present but not counted
  locId: string;
  locName: string | null; // null for a private location
  lat: number;
  lon: number;
  district: RegionCode; // 'IN-KL-ER'
  notable: boolean; // eBird flagged it as notable (rare for the place or season)
  unconfirmed: boolean; // notable but not (yet) accepted by eBird reviewers
}

export const ebirdChecklistUrl = (subId: string): string => `https://ebird.org/checklist/${subId}`;

/** State code from a district code: 'IN-KL-ER' → 'IN-KL'. */
export const stateOf = (region: RegionCode): RegionCode => region.split("-").slice(0, 2).join("-");

export function fromEbird(o: EbirdObs, district: RegionCode, notable = false): Sighting {
  return {
    code: o.speciesCode,
    subId: o.subId,
    at: o.obsDt,
    n: typeof o.howMany === "number" ? o.howMany : null,
    locId: o.locId,
    locName: o.locationPrivate ? null : o.locName,
    lat: o.lat,
    lon: o.lng,
    district: o.subnational2Code ?? district,
    notable,
    unconfirmed: notable && !o.obsValid,
  };
}

/**
 * Merge district results with notable reports: one sighting per checklist and species, newest
 * first. A notable report replaces the plain copy of the same sighting so its flags win.
 */
export function mergeSightings(plain: Sighting[], notable: Sighting[]): Sighting[] {
  const byKey = new Map<string, Sighting>();
  for (const s of plain) byKey.set(`${s.subId}:${s.code}`, s);
  for (const s of notable) byKey.set(`${s.subId}:${s.code}`, s);
  return [...byKey.values()].sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
}

const NOTABLE = 1;
const UNCONFIRMED = 2;

/** [locId, name or null, lat, lon, district] */
export type PackedLoc = [string, string | null, number, number, RegionCode];
/** [species code, index into locs, at, count or null, subId, flags] */
export type PackedRow = [string, number, string, number | null, string, number];

/**
 * Where one bird was reported in the last `back` days, in India or one state, as the Worker
 * serves it (/api/recent/{species}): the latest report at each place.
 * rows: [lon, lat, when ('2026-12-14 07:10' or '2026-12-14', local time), place name or null
 * for a private location, eBird checklist id].
 */
export interface BirdRecent {
  species: string;
  region: RegionCode; // 'IN' or a state, 'IN-KL'
  fetchedAt: string; // ISO time the Worker asked eBird
  back: number; // days covered
  rows: [number, number, string, string | null, string][];
}

export interface RecentFile {
  region: RegionCode; // 'IN-KL', or 'IN' for a species file
  fetchedAt: string; // ISO time of the fetch
  back: number; // days covered
  locs: PackedLoc[];
  rows: PackedRow[];
}

/** Coordinates to 5 decimals (about 1 m) are plenty and keep files small. */
const round5 = (x: number): number => Math.round(x * 1e5) / 1e5;

export function packRecent(
  region: RegionCode,
  fetchedAt: string,
  back: number,
  sightings: Sighting[],
): RecentFile {
  const locIndex = new Map<string, number>();
  const locs: PackedLoc[] = [];
  const rows: PackedRow[] = [];
  for (const s of sightings) {
    let i = locIndex.get(s.locId);
    if (i === undefined) {
      i = locs.length;
      locIndex.set(s.locId, i);
      locs.push([s.locId, s.locName, round5(s.lat), round5(s.lon), s.district]);
    }
    const flags = (s.notable ? NOTABLE : 0) | (s.unconfirmed ? UNCONFIRMED : 0);
    rows.push([s.code, i, s.at, s.n, s.subId, flags]);
  }
  return { region, fetchedAt, back, locs, rows };
}

export function unpackRecent(file: RecentFile): Sighting[] {
  return file.rows.map(([code, i, at, n, subId, flags]) => {
    const [locId, locName, lat, lon, district] = file.locs[i] as PackedLoc;
    return {
      code,
      subId,
      at,
      n,
      locId,
      locName,
      lat,
      lon,
      district,
      notable: (flags & NOTABLE) !== 0,
      unconfirmed: (flags & UNCONFIRMED) !== 0,
    };
  });
}

/** Whole days between a sighting's date and `now` (both read as local dates). */
export function daysAgo(at: string, now: Date): number {
  const d = new Date(`${at.slice(0, 10)}T00:00:00`);
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((today.getTime() - d.getTime()) / 86_400_000);
}
