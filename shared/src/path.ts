/**
 * Migration paths from eBird Status & Trends (S&T): where a species' population is, week by
 * week, modelled by the Cornell Lab of Ornithology from eBird checklists.
 *
 * The path is the weekly centre of the population that reaches India: S&T's weekly share of
 * the population in each 27 km cell, averaged over the cells inside a window around that
 * population (the flyway; see pipeline/src/routes/windows.ts), so birds in Europe or the
 * Americas don't pull it. Without S&T's rasters it falls back to S&T's own centroid of the
 * whole world population (`window` null). Either way it is an average place, not a track any
 * bird flew. When the population lives in two areas at once, the centre falls between them,
 * where there may be no birds at all. pathTrust() catches that by checking that the breeding
 * and non-breeding centres lie in or near those seasons' ranges; when they don't, only the
 * ranges are shown. Weeks when most of the population has left the window are marked unsure.
 *
 * The ranges are S&T's seasonal range outlines (smoothed, 27 km), simplified for the web.
 * Seasons, their dates and their quality (0-3, from expert review) come from S&T's config.
 */

/** S&T's season names. */
export type PathSeasonName =
  | "breeding"
  | "nonbreeding"
  | "prebreeding_migration"
  | "postbreeding_migration"
  | "resident";

export interface PathSeason {
  season: PathSeasonName;
  /** 'MM-DD'; a season can run over the year end (start after end). */
  start: string;
  end: string;
  /** Whether the season passed S&T's expert review; a failed season has no range or dates to trust. */
  pass: boolean;
  /** 0-3 from S&T's review, 3 best; null when not given. */
  quality: number | null;
}

/** A GeoJSON MultiPolygon's coordinates: polygons → rings → [lon, lat]. */
export type MultiPolygonCoords = number[][][][];

export interface PathRange {
  season: PathSeasonName;
  coords: MultiPolygonCoords;
}

/** India's part of the population in a season, from S&T's regional statistics. */
export interface PathIndiaShare {
  season: PathSeasonName;
  /** Share of the whole population in India in that season, 0-1 (averaged over its weeks). */
  share: number;
  /** The week ('MM-DD') with the most of the population in India, and that share. */
  peak: string | null;
  peakShare: number | null;
}

/** Minimal GeoJSON shapes (the package has no GeoJSON types of its own). */
export interface GeoFeature<G> {
  type: "Feature";
  geometry: G;
  properties: Record<string, unknown>;
}
export interface GeoCollection<G> {
  type: "FeatureCollection";
  features: GeoFeature<G>[];
}
export type GeoLine = { type: "LineString"; coordinates: number[][] };
export type GeoPoint = { type: "Point"; coordinates: number[] };
export type GeoMultiPolygon = { type: "MultiPolygon"; coordinates: MultiPolygonCoords };

/**
 * [week 'MM-DD', lon, lat, share]: share is the part of the world population inside the
 * window that week (0-1, 2 decimals), absent for S&T's world centroids.
 */
export type PathWeek = [string, number, number, number?];

export interface PathFile {
  code: string;
  /** S&T data version, e.g. 2023. */
  version: number;
  /** S&T treats the species as resident: no seasons, no path. */
  resident: boolean;
  /** 52 weekly centres (empty when S&T has none for the species). */
  weeks: PathWeek[];
  /** The population the path follows, e.g. 'Central Asian Flyway'; null: the whole world. */
  population: string | null;
  /** [west, south, east, north] the weekly centres were limited to; null: the whole world. */
  window: [number, number, number, number] | null;
  seasons: PathSeason[];
  ranges: PathRange[];
  india: PathIndiaShare[];
  /** Whether the weekly path can be drawn, and if not, why (in plain words). */
  trust: PathTrust;
  /** When the file was built, ISO date. */
  built: string;
}

export interface PathTrust {
  ok: boolean;
  reason: string | null;
}

/** paths/index.json: the species that have a path file. */
export interface PathIndexEntry {
  code: string;
  /** trust.ok: a weekly path can be drawn (otherwise only the ranges). */
  path: boolean;
  /** S&T has a model for the bird (false: asked for, but S&T has none; no file). */
  model: boolean;
  /** Why there is no path line (trust.reason, or NOT_MODELLED); null when there is one. */
  reason: string | null;
}

export const NOT_MODELLED =
  "eBird Status & Trends hasn't modelled this bird, so there is no data to draw its path.";

/**
 * Why a bird has no migration path, in plain words, or null when it has one. From its path
 * index entry when there is one, else from its national migratory status (the India
 * Checklist's, e.g. 'resident-and-altitudinal-migrant'). `isMigrant` is whether the status
 * makes it a migrant (migrantKind), passed in to keep this module free of that rule.
 */
export function noPathReason(
  entry: PathIndexEntry | undefined,
  status: string | null | undefined,
  isMigrant: boolean,
): string | null {
  if (entry) return entry.path ? null : entry.reason;
  const st = status ?? "";
  if (st.includes("extirpated")) return "It no longer occurs in India, so no path is drawn.";
  if (!isMigrant) {
    if (st.includes("altitudinal"))
      return "It moves up and down the hills with the seasons rather than migrating far, so there's no long-distance path to draw.";
    if (st.includes("local"))
      return "It makes only short, local movements, so there's no long-distance path to draw.";
    if (st.startsWith("resident"))
      return "It lives in India all year, so it has no migration path.";
    if (st === "uncertain")
      return "Whether it migrates in India is uncertain, so no path is drawn.";
    return "It isn't known to migrate, so no path is drawn.";
  }
  return "No path has been built for this bird yet.";
}

export const PATH_SEASON_LABEL: Record<PathSeasonName, string> = {
  breeding: "Breeding",
  nonbreeding: "Non-breeding (winter)",
  prebreeding_migration: "Spring migration",
  postbreeding_migration: "Autumn migration",
  resident: "All year",
};

export const PATH_CITATION =
  "eBird Status and Trends, Data Version: 2023; Released: 2025. Cornell Lab of Ornithology, Ithaca, New York. https://doi.org/10.2173/WZTW8903";

/**
 * A week is unsure when the share of the population in the window falls below this part of
 * the year's highest: most of the birds have left the window, and the centre rests on the rest.
 */
export const UNSURE_SHARE = 0.4;

/** The highest weekly share of the world population in the window, or null. */
export function maxShare(file: Pick<PathFile, "weeks">): number | null {
  const s = file.weeks.map((w) => w[3]).filter((v): v is number => v !== undefined);
  return s.length ? Math.max(...s) : null;
}

/** Whether a week's centre rests on few of the population (see UNSURE_SHARE). */
export function unsureWeek(week: PathWeek, max: number | null): boolean {
  return max !== null && week[3] !== undefined && week[3] < UNSURE_SHARE * max;
}

/** Whether the week 'MM-DD' falls in a season, which can run over the year end. */
export function inSeason(week: string, s: Pick<PathSeason, "start" | "end">): boolean {
  return s.start <= s.end ? week >= s.start && week <= s.end : week >= s.start || week <= s.end;
}

/** The season a week belongs to (passed seasons only), or null. */
export function seasonOf(week: string, seasons: PathSeason[]): PathSeason | null {
  return seasons.find((s) => s.pass && inSeason(week, s)) ?? null;
}

const RAD = Math.PI / 180;

export function distanceKm(lon1: number, lat1: number, lon2: number, lat2: number): number {
  const a =
    Math.sin(((lat2 - lat1) * RAD) / 2) ** 2 +
    Math.cos(lat1 * RAD) * Math.cos(lat2 * RAD) * Math.sin(((lon2 - lon1) * RAD) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(a));
}

function inRing(lon: number, lat: number, ring: number[][]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i] as [number, number];
    const [xj, yj] = ring[j] as [number, number];
    if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** In a polygon (outer ring, not in a hole). */
function inPolygon(lon: number, lat: number, poly: number[][][]): boolean {
  const [outer, ...holes] = poly;
  return !!outer && inRing(lon, lat, outer) && !holes.some((h) => inRing(lon, lat, h));
}

/** Inside the MultiPolygon, or within maxKm of one of its vertices. */
export function nearRange(
  lon: number,
  lat: number,
  coords: MultiPolygonCoords,
  maxKm: number,
): boolean {
  if (coords.some((p) => inPolygon(lon, lat, p))) return true;
  for (const poly of coords)
    for (const ring of poly)
      for (const [x, y] of ring)
        if (distanceKm(lon, lat, x as number, y as number) <= maxKm) return true;
  return false;
}

/** The average of some weekly centres, on the sphere. */
export function meanPoint(pts: PathWeek[]): [number, number] | null {
  if (!pts.length) return null;
  let x = 0;
  let y = 0;
  let z = 0;
  for (const [, lon, lat] of pts) {
    x += Math.cos(lat * RAD) * Math.cos(lon * RAD);
    y += Math.cos(lat * RAD) * Math.sin(lon * RAD);
    z += Math.sin(lat * RAD);
  }
  return [Math.atan2(y, x) / RAD, Math.atan2(z, Math.hypot(x, y)) / RAD];
}

/** How far a season's centre may sit from its range and still count as in it. */
export const TRUST_NEAR_KM = 300;
/** Below this, breeding and non-breeding centres are too close for a path to say anything. */
export const TRUST_MIN_SPAN_KM = 500;

/**
 * Whether the weekly path is worth drawing: the species migrates, both the breeding and the
 * non-breeding season passed review, each season's average centre lies in (or within
 * TRUST_NEAR_KM of) that season's range, and the two are at least TRUST_MIN_SPAN_KM apart.
 */
export function pathTrust(
  file: Pick<PathFile, "resident" | "weeks" | "seasons" | "ranges">,
): PathTrust {
  const no = (reason: string): PathTrust => ({ ok: false, reason });
  if (file.resident)
    return no("eBird treats this bird as resident: it stays in the same area all year.");
  if (file.weeks.length < 40) {
    return no(
      file.weeks.length
        ? "For part of the year eBird's model has none of these birds in the area we follow, so a year-round path can't be drawn."
        : "eBird has no weekly centres for this bird.",
    );
  }
  const centres: Partial<Record<"breeding" | "nonbreeding", [number, number]>> = {};
  for (const name of ["breeding", "nonbreeding"] as const) {
    const s = file.seasons.find((x) => x.season === name);
    if (!s?.pass) {
      return no(
        `eBird's ${name === "breeding" ? "breeding" : "non-breeding"} season for this bird did not pass review, so the path can't be checked.`,
      );
    }
    const c = meanPoint(file.weeks.filter(([w]) => inSeason(w, s)));
    const range = file.ranges.find((r) => r.season === name);
    if (!c || !range)
      return no(
        `eBird has no ${name === "breeding" ? "breeding" : "non-breeding"} range for this bird.`,
      );
    if (!nearRange(c[0], c[1], range.coords, TRUST_NEAR_KM)) {
      return no(
        `The bird lives in more than one area at the same time, so its average position falls where it doesn't live (the ${name === "breeding" ? "breeding" : "non-breeding"} average is outside its ${name === "breeding" ? "breeding" : "non-breeding"} range).`,
      );
    }
    centres[name] = c;
  }
  const b = centres.breeding as [number, number];
  const n = centres.nonbreeding as [number, number];
  if (distanceKm(b[0], b[1], n[0], n[1]) < TRUST_MIN_SPAN_KM) {
    return no("Its breeding and non-breeding areas overlap, so a path would only wobble in place.");
  }
  return { ok: true, reason: null };
}

const MONTH = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** 'MM-DD' as '4 Jan'. */
export function weekLabel(week: string): string {
  const [m, d] = week.split("-").map(Number) as [number, number];
  return `${d} ${MONTH[m - 1]}`;
}

/** A season's dates in words, '22 Nov – 8 Mar'. */
export function seasonDates(s: Pick<PathSeason, "start" | "end">): string {
  return `${weekLabel(s.start)} – ${weekLabel(s.end)}`;
}

/** A share 0-1 as a percentage in words: '<1%', '12%'. */
export function sharePct(share: number): string {
  const p = share * 100;
  if (p > 0 && p < 1) return "<1%";
  return `${Math.round(p)}%`;
}

/**
 * The weekly path as GeoJSON for a map: one line per leg between consecutive weeks (closing
 * the year), each marked with the season of its start week (`season`, null outside any passed
 * season) and `unsure` when that season failed review or either end is an unsure week; and a
 * point for the first week of each month, labelled with the month.
 */
export function pathGeoJson(file: Pick<PathFile, "weeks" | "seasons">): {
  legs: GeoCollection<GeoLine>;
  months: GeoCollection<GeoPoint>;
} {
  const w = file.weeks;
  const max = maxShare(file);
  const legs: GeoFeature<GeoLine>[] = w.map((a, i) => {
    const b = w[(i + 1) % w.length] as PathWeek;
    const season = seasonOf(a[0], file.seasons)?.season ?? null;
    return {
      type: "Feature",
      geometry: {
        type: "LineString",
        coordinates: [
          [a[1], a[2]],
          [b[1], b[2]],
        ],
      },
      properties: {
        season,
        week: a[0],
        unsure: season === null || unsureWeek(a, max) || unsureWeek(b, max),
      },
    };
  });
  const seen = new Set<string>();
  const months: GeoFeature<GeoPoint>[] = [];
  for (const [week, lon, lat] of w) {
    const m = week.slice(0, 2);
    if (seen.has(m)) continue;
    seen.add(m);
    months.push({
      type: "Feature",
      geometry: { type: "Point", coordinates: [lon, lat] },
      properties: { label: MONTH[Number(m) - 1] ?? m, week },
    });
  }
  return {
    legs: { type: "FeatureCollection", features: w.length > 1 ? legs : [] },
    months: { type: "FeatureCollection", features: months },
  };
}

/** The seasonal ranges as GeoJSON (breeding, non-breeding and resident only: the areas). */
export function rangesGeoJson(file: Pick<PathFile, "ranges">): GeoCollection<GeoMultiPolygon> {
  return {
    type: "FeatureCollection",
    features: file.ranges
      .filter(
        (r) => r.season === "breeding" || r.season === "nonbreeding" || r.season === "resident",
      )
      .map((r) => ({
        type: "Feature",
        geometry: { type: "MultiPolygon", coordinates: r.coords },
        properties: { season: r.season },
      })),
  };
}

/**
 * [west, south, east, north] around the ranges and the path; with a window, only the parts of
 * the ranges inside it (the population the path follows).
 */
export function pathBounds(
  file: Pick<PathFile, "weeks" | "ranges"> & { window?: PathFile["window"] },
  withPath: boolean,
): [number, number, number, number] | null {
  const win = file.window ?? null;
  let w = 180;
  let s = 90;
  let e = -180;
  let n = -90;
  const add = (x: number, y: number) => {
    if (win && (x < win[0] || x > win[2] || y < win[1] || y > win[3])) return;
    w = Math.min(w, x);
    e = Math.max(e, x);
    s = Math.min(s, y);
    n = Math.max(n, y);
  };
  for (const r of file.ranges) {
    if (r.season !== "breeding" && r.season !== "nonbreeding" && r.season !== "resident") continue;
    for (const p of r.coords) for (const [x, y] of p[0] ?? []) add(x as number, y as number);
  }
  if (withPath) for (const [, x, y] of file.weeks) add(x, y);
  return w <= e ? [w, s, e, n] : null;
}
