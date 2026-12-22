/**
 * Pure helpers for the map island: URL state, filtering, and GeoJSON for MapLibre.
 * Kept out of the component so they can be unit-tested.
 */
import { daysAgo, type Hotspot, MONTH_SHORT, type RoutePoint, type Sighting } from "@parava/shared";

export type MapLayer = "migration" | "recent" | "hotspots";
export const DAY_CHOICES = [3, 7, 14, 30] as const;
const LAYERS: MapLayer[] = ["migration", "recent", "hotspots"];

/** Everything the map shows that is worth sharing; the view itself lives in the URL hash. */
export interface MapQuery {
  layer: MapLayer;
  state: string; // '' = all India
  species: string; // '' = every species
  days: number;
}

export const DEFAULT_QUERY: MapQuery = { layer: "recent", state: "", species: "", days: 30 };

const STATE_RE = /^IN-[A-Z]{2}$/;
const SPECIES_RE = /^[a-z0-9]{3,12}$/;

export function parseQuery(search: string): MapQuery {
  const p = new URLSearchParams(search);
  const days = Number(p.get("days"));
  const state = p.get("state") ?? "";
  const species = p.get("species") ?? "";
  return {
    layer: LAYERS.includes(p.get("layer") as MapLayer) ? (p.get("layer") as MapLayer) : "recent",
    state: STATE_RE.test(state) ? state : "",
    species: SPECIES_RE.test(species) ? species : "",
    days: (DAY_CHOICES as readonly number[]).includes(days) ? days : DEFAULT_QUERY.days,
  };
}

/** Query string with defaults left out, so shared links stay short. */
export function formatQuery(q: MapQuery): string {
  const p = new URLSearchParams();
  if (q.layer !== DEFAULT_QUERY.layer) p.set("layer", q.layer);
  if (q.state) p.set("state", q.state);
  if (q.species) p.set("species", q.species);
  if (q.days !== DEFAULT_QUERY.days) p.set("days", String(q.days));
  const s = p.toString();
  return s ? `?${s}` : "";
}

/**
 * Which recent-sightings file answers a query: one species across India, one state, or
 * (neither chosen) the notable reports across India. Relative to the data base URL.
 */
export function recentFileFor(q: MapQuery): string {
  if (q.species) return `recent/species/${q.species}.json`;
  if (q.state) return `recent/${q.state}.json`;
  return "recent/notable.json";
}

export function filterSightings(list: Sighting[], q: MapQuery, now: Date): Sighting[] {
  return list.filter(
    (s) =>
      daysAgo(s.at, now) <= q.days &&
      (!q.species || s.code === q.species) &&
      (!q.state || s.district.startsWith(`${q.state}-`)),
  );
}

/** Sightings at one place, newest first. */
export interface LocationGroup {
  locId: string;
  locName: string | null;
  lat: number;
  lon: number;
  district: string;
  sightings: Sighting[];
  notable: boolean;
  latest: string;
}

export function groupByLocation(list: Sighting[]): LocationGroup[] {
  const m = new Map<string, LocationGroup>();
  for (const s of list) {
    let g = m.get(s.locId);
    if (!g) {
      g = {
        locId: s.locId,
        locName: s.locName,
        lat: s.lat,
        lon: s.lon,
        district: s.district,
        sightings: [],
        notable: false,
        latest: s.at,
      };
      m.set(s.locId, g);
    }
    g.sightings.push(s);
    if (s.notable) g.notable = true;
    if (s.at > g.latest) g.latest = s.at;
  }
  for (const g of m.values()) g.sightings.sort((a, b) => (a.at < b.at ? 1 : -1));
  return [...m.values()].sort((a, b) => (a.latest < b.latest ? 1 : -1));
}

export interface PointCollection {
  type: "FeatureCollection";
  features: {
    type: "Feature";
    id: number;
    geometry: { type: "Point"; coordinates: [number, number] };
    properties: Record<string, string | number | boolean>;
  }[];
}

/** One point per location; `i` indexes back into `groups` for the popup. */
export function locationsGeoJson(groups: LocationGroup[]): PointCollection {
  return {
    type: "FeatureCollection",
    features: groups.map((g, i) => ({
      type: "Feature",
      id: i,
      geometry: { type: "Point", coordinates: [g.lon, g.lat] },
      properties: { i, n: g.sightings.length, notable: g.notable },
    })),
  };
}

export function hotspotsGeoJson(list: Hotspot[]): PointCollection {
  return {
    type: "FeatureCollection",
    features: list.map((h, i) => ({
      type: "Feature",
      id: i,
      geometry: { type: "Point", coordinates: [h.lon, h.lat] },
      properties: { i, species: h.nSpecies },
    })),
  };
}

/** '2026-11-20 07:15' → 'Fri 20 Nov, 07:15'; a date without a time drops the time. */
export function formatWhen(at: string): string {
  const d = new Date(`${at.slice(0, 10)}T00:00:00`);
  const date = d.toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short" });
  return at.length > 10 ? `${date}, ${at.slice(11, 16)}` : date;
}

export const escapeHtml = (s: string): string =>
  s.replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string,
  );

// ---------------------------------------------------------------- migration routes

type LonLat = [number, number];
const RAD = Math.PI / 180;

/**
 * Points along the great circle from a to b, about one every `stepDeg` degrees, ends included.
 * A straight line on the map would bend the long legs (southern Africa to India) badly.
 */
export function greatCircle(a: LonLat, b: LonLat, stepDeg = 2): LonLat[] {
  const toV = ([lon, lat]: LonLat) => [
    Math.cos(lat * RAD) * Math.cos(lon * RAD),
    Math.cos(lat * RAD) * Math.sin(lon * RAD),
    Math.sin(lat * RAD),
  ];
  const va = toV(a);
  const vb = toV(b);
  const dot = Math.min(1, Math.max(-1, va[0] * vb[0] + va[1] * vb[1] + va[2] * vb[2]));
  const angle = Math.acos(dot);
  const n = Math.max(1, Math.ceil(angle / RAD / stepDeg));
  if (angle < 1e-9) return [a, b];
  const out: LonLat[] = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const ka = Math.sin((1 - t) * angle) / Math.sin(angle);
    const kb = Math.sin(t * angle) / Math.sin(angle);
    const x = ka * va[0] + kb * vb[0];
    const y = ka * va[1] + kb * vb[1];
    const z = ka * va[2] + kb * vb[2];
    out.push([Math.atan2(y, x) / RAD, Math.atan2(z, Math.hypot(x, y)) / RAD]);
  }
  return out;
}

export interface LineCollection {
  type: "FeatureCollection";
  features: {
    type: "Feature";
    id: number;
    geometry: { type: "LineString"; coordinates: LonLat[] };
    properties: { from: number; to: number; thin: boolean; current: boolean };
  }[];
}

/**
 * One leg per month to the next, round the year (December back to January), so each leg can
 * be styled on its own: dashed when either end is thin, bold for the leg under way now.
 * Months with no centre are skipped; the leg joins the months either side and is dashed too,
 * since nobody knows where the birds were in between.
 */
export function routeLegs(points: RoutePoint[], nowMonth: number): LineCollection {
  const ps = [...points].sort((a, b) => a.month - b.month);
  const features: LineCollection["features"] = [];
  if (ps.length < 2) return { type: "FeatureCollection", features };
  for (let i = 0; i < ps.length; i++) {
    const a = ps[i] as RoutePoint;
    const b = ps[(i + 1) % ps.length] as RoutePoint;
    features.push({
      type: "Feature",
      id: i,
      geometry: { type: "LineString", coordinates: greatCircle([a.lon, a.lat], [b.lon, b.lat]) },
      properties: {
        from: a.month,
        to: b.month,
        thin: a.thin || b.thin || (b.month - a.month + 12) % 12 !== 1,
        current: a.month === nowMonth,
      },
    });
  }
  return { type: "FeatureCollection", features };
}

export function routePointsGeoJson(points: RoutePoint[], nowMonth: number): PointCollection {
  return {
    type: "FeatureCollection",
    features: points.map((p, i) => ({
      type: "Feature",
      id: i,
      geometry: { type: "Point", coordinates: [p.lon, p.lat] },
      properties: {
        i,
        month: p.month,
        label: MONTH_SHORT[p.month - 1] ?? String(p.month),
        thin: p.thin,
        current: p.month === nowMonth,
      },
    })),
  };
}

/** '25.1°N 82.5°E' */
export function formatLatLon(lat: number, lon: number): string {
  const ns = lat >= 0 ? "N" : "S";
  const ew = lon >= 0 ? "E" : "W";
  return `${Math.abs(lat).toFixed(1)}°${ns} ${Math.abs(lon).toFixed(1)}°${ew}`;
}
