/**
 * The Migration page: which kind of migrant a bird is, and when its range centre is in India.
 * Pure functions, so they can be unit-tested; migration-data.ts does the file reading.
 *
 * The kind comes from the India Checklist's national migratory status (e.g.
 * 'winter-migrant-and-localized-summer-migrant'): the first migratory part decides it, the
 * rest becomes a short note. It is a status for India as a whole, not for one state.
 */
import {
  arrivingLeaving,
  type MigrantKind,
  MONTH_SHORT,
  type PhenologyRegion,
  type RoutePoint,
} from "@parava/shared";

export type { MigrantKind } from "@parava/shared";

export const KINDS: MigrantKind[] = ["winter", "summer", "passage", "within"];

export const KIND_LABEL: Record<MigrantKind, string> = {
  winter: "Winter visitor",
  summer: "Summer visitor",
  passage: "Passage migrant",
  within: "Moves within India",
};

/** One word or two, for the filter chips (the question above them gives the context). */
export const KIND_SHORT: Record<MigrantKind, string> = {
  winter: "Winter",
  summer: "Summer",
  passage: "Passage",
  within: "Within India",
};

/** Plural, for headings. */
export const KIND_PLURAL: Record<MigrantKind, string> = {
  winter: "Winter visitors",
  summer: "Summer visitors",
  passage: "Passage migrants",
  within: "Move within India",
};

export interface MigrantBird {
  code: string;
  name: string;
  sci: string;
  kind: MigrantKind;
  /** A second part of the status in plain words, e.g. 'Some breed in India'. */
  note: string | null;
  /** The population or flyway the route was drawn for. */
  population: string;
  /** One point per month that has a centre, January first: up to twelve. */
  points: RoutePoint[];
  /** Twelve flags, January first: whether that month has a centre (rare birds miss some). */
  hasMonth: boolean[];
  /**
   * Twelve flags, January first: whether that month's centre is in India or within
   * NEAR_INDIA_KM of it (false for a month with no centre). A centre is an average place, so
   * it often sits just over a border or off the coast.
   */
  inIndia: boolean[];
  /**
   * An eBird Status & Trends path file: true when its path line can be drawn, false when only
   * its ranges can, null when it has none (bun run paths:build).
   */
  path: boolean | null;
  /**
   * The grounds its card can show on the map (lib/homes.ts): both, or only one; null for none.
   * From its path file, or its winter and summer sightings in India.
   */
  grounds: "two" | "one" | null;
  /** Its winter and summer sightings in India are in its eBird bundle (range_season). */
  inSeasons: boolean;
  /** Why it has no path line, in words; null when it has one. */
  pathReason: string | null;
  /** Endemic to India, threatened (IUCN CR, EN or VU) and SoIB 2023 high priority: the
   * species page's filters (species-filter.ts). */
  endemic: boolean;
  threatened: boolean;
  priority: boolean;
  /** The species' photo, about 500 px wide (large: about 1,000–1,280 px, for the photo
   * viewer), with its credit line; null if it has none. */
  photo: { url: string; large: string; width: number; height: number; credit: string } | null;
}

/** Whether a bird is in India in month index i (0 = January): its route's centre then. */
export const inIndiaIn = (b: Pick<MigrantBird, "inIndia">, i: number): boolean =>
  b.inIndia[i] ?? false;

/** The twelve months of inIndiaIn, for monthRuns. */
export const inIndiaMonths = (b: Pick<MigrantBird, "inIndia">): boolean[] =>
  b.inIndia.map((_, i) => inIndiaIn(b, i));

/** How many numbers each place takes in MigrantSightings.pts: lon, lat, checklists, state. */
export const SEEN_STRIDE = 4;

/**
 * Where each migrant was actually seen: eBird sightings from the recent-sightings files, one
 * entry per place. `pts` maps a species code to a flat [lon, lat, checklists, state, ...]
 * list, where state is an index into `states`.
 */
export interface MigrantSightings {
  /** The window the sightings cover, as ISO dates. */
  from: string;
  to: string;
  /** State codes ('IN-KL'), indexed by the state number in `pts`. */
  states: string[];
  pts: Record<string, number[]>;
  /** `pts` kept to the last 7 days. */
  pts7: Record<string, number[]>;
}

/** The "Moving" filter: birds whose usual arrival or departure is about now. */
export type Moving = "arriving" | "leaving";

/**
 * A bird's usual weeks in one region (eBird, the phenology feature): [varies, arrive, depart] and
 * a second season's [arrive, depart] when it has one. Weeks are week48; varies is 1 when the dates
 * differ a lot from year to year or rest on few years (low confidence).
 */
export type MigrantSeason = [0 | 1, number, number] | [0 | 1, number, number, number, number];

/** Species code → region ('IN' or a state code) → its usual weeks. */
export type MigrantSeasons = Record<string, Record<string, MigrantSeason>>;

/** A phenology region packed for the map; null when it has no arrival (there all year). */
export function packSeason(
  r: Pick<PhenologyRegion, "arriveWeek" | "departWeek" | "second" | "confidence">,
): MigrantSeason | null {
  if (r.arriveWeek === null || r.departWeek === null) return null;
  const varies = r.confidence === "low" ? 1 : 0;
  return r.second
    ? [varies, r.arriveWeek, r.departWeek, r.second.arriveWeek, r.second.departWeek]
    : [varies, r.arriveWeek, r.departWeek];
}

/** Whether a season's arrival (or departure) is within a week of the given week. */
export function isMoving(s: MigrantSeason | undefined, moving: Moving, week: number): boolean {
  if (!s) return false;
  const [, arriveWeek, departWeek, a2, d2] = s;
  const second =
    a2 !== undefined && d2 !== undefined ? { arriveWeek: a2, peakWeek: a2, departWeek: d2 } : null;
  return arrivingLeaving({ arriveWeek, departWeek, second }, week)[moving];
}

/** A state in the "Where?" filter. */
export interface MigrationPlace {
  code: string; // 'IN-KL'
  name: string;
  /** [west, south, east, north] */
  bbox: [number, number, number, number];
  /** Codes of the route birds reported in the state in the last NEAR_DAYS days. */
  reported: string[];
}

/**
 * The months flagged true, as runs across the year end: 'Nov–Mar', 'Nov', 'Oct–Nov, Mar'.
 * 'all year' when every month is, '' when none is.
 */
export function monthRuns(flags: boolean[]): string {
  const n = flags.length;
  if (n === 0 || flags.every((f) => !f)) return "";
  if (flags.every(Boolean)) return "all year";
  // Start just after a month that is off, so a run over December–January stays whole
  const start = flags.indexOf(false) + 1;
  const runs: [number, number][] = [];
  for (let k = 0; k < n; k++) {
    const m = (start + k) % n;
    if (!flags[m]) continue;
    const last = runs[runs.length - 1];
    if (last && (last[1] + 1) % n === m) last[1] = m;
    else runs.push([m, m]);
  }
  return runs
    .map(([a, b]) => (a === b ? MONTH_SHORT[a] : `${MONTH_SHORT[a]}–${MONTH_SHORT[b]}`))
    .join(", ");
}

type Ring = number[][];

function inRing(lon: number, lat: number, ring: Ring): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i] as [number, number];
    const [xj, yj] = ring[j] as [number, number];
    if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export const NEAR_INDIA_KM = 300;

/** Point in a GeoJSON MultiPolygon's outer rings. */
export function inMultiPolygon(lon: number, lat: number, polys: Ring[][]): boolean {
  return polys.some((poly) => poly[0] !== undefined && inRing(lon, lat, poly[0]));
}

function km(lon1: number, lat1: number, lon2: number, lat2: number): number {
  const r = Math.PI / 180;
  const a =
    Math.sin(((lat2 - lat1) * r) / 2) ** 2 +
    Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(((lon2 - lon1) * r) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(a));
}

/** Inside the outer rings, or within `maxKm` of one of their points (edges sampled ~25 km). */
export function nearMultiPolygon(
  lon: number,
  lat: number,
  polys: Ring[][],
  maxKm: number,
): boolean {
  if (inMultiPolygon(lon, lat, polys)) return true;
  for (const poly of polys) {
    const ring = poly[0] ?? [];
    for (let i = 1; i < ring.length; i++) {
      const [x0, y0] = ring[i - 1] as [number, number];
      const [x1, y1] = ring[i] as [number, number];
      const steps = Math.max(1, Math.ceil(km(x0, y0, x1, y1) / 25));
      for (let t = 0; t <= steps; t++) {
        const f = t / steps;
        if (km(lon, lat, x0 + (x1 - x0) * f, y0 + (y1 - y0) * f) <= maxKm) return true;
      }
    }
  }
  return false;
}
