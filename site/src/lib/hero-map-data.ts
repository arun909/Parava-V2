/**
 * Build-time data for the hero maps (HeroMap.astro, IndiaMap.astro): recent sightings as
 * thinned dots, and the autumn journeys of a few winter visitors as smooth curves.
 * Each map passes its own projection; points come back in that map's SVG units.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { type RecentFile, type RouteFile, unpackRoute } from "@parava/shared";
import districtsJson from "../data/india-districts.json";
import { speciesDetail, speciesIndex } from "./data";
import { inRing, levelOf, ranked, tallyVisitors } from "./hero-slides";

export type Pt = [number, number];
export type Project = (lon: number, lat: number) => Pt;

const dataDir = join(process.cwd(), "public", "data");
const r1 = (n: number) => Math.round(n * 10) / 10;

/** Recent sightings: one dot per `cell`-degree square, so dense states don't turn into blobs. */
export function sightingDots(project: Project, cell = 0.8): Pt[] {
  const cells = new Map<string, Pt>();
  const recentDir = join(dataDir, "recent");
  if (!existsSync(recentDir)) return [];
  for (const n of readdirSync(recentDir).filter((n) => /^IN-.*\.json$/.test(n))) {
    const file = JSON.parse(readFileSync(join(recentDir, n), "utf8")) as { locs?: unknown[][] };
    for (const loc of file.locs ?? []) {
      const [lat, lon] = [loc[2], loc[3]] as number[];
      const key = `${Math.floor(lat / cell)}:${Math.floor(lon / cell)}`;
      if (!cells.has(key)) cells.set(key, project(lon, lat));
    }
  }
  return [...cells.values()];
}

/** A fixed, evenly spread handful of the dots, to pulse. */
export function pulseDots(dots: Pt[], count: number): Pt[] {
  return dots
    .filter((_, i) => i % Math.max(1, Math.floor(dots.length / count)) === 0)
    .slice(0, count);
}

/** Smooth curve through points (Catmull–Rom, as cubic Béziers), and its direction at the end. */
export function smooth(pts: Pt[]): { d: string; end: Pt; angle: number } {
  const p = (q: Pt) => q.map(r1).join(",");
  let d = `M${p(pts[0])}`;
  let c2: Pt = pts[0];
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i - 1] ?? pts[i];
    const [p1, p2] = [pts[i], pts[i + 1]];
    const p3 = pts[i + 2] ?? p2;
    const c1: Pt = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6];
    c2 = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6];
    d += `C${p(c1)} ${p(c2)} ${p(p2)}`;
  }
  const end = pts[pts.length - 1];
  const angle = (Math.atan2(end[1] - c2[1], end[0] - c2[0]) * 180) / Math.PI;
  return { d, end, angle };
}

type Centre = { month: number; lon: number; lat: number };

/**
 * The autumn leg of a yearly loop of monthly centres, as [lon, lat]: from the last month
 * still near the northernmost point to the first month that reaches the southernmost.
 */
function autumnLeg(points: { month: number; lon: number; lat: number }[]): Centre[] {
  const byMonth = [...points].sort((a, b) => a.month - b.month);
  if (byMonth.length < 12) return [];
  const lats = byMonth.map((p) => p.lat);
  const max = Math.max(...lats);
  const min = Math.min(...lats);
  const top = lats.indexOf(max);
  let start = top;
  while ((byMonth[(start + 1) % 12]?.lat ?? -90) >= max - 2 && (start + 1) % 12 !== top) {
    start = (start + 1) % 12;
  }
  const leg = [byMonth[start]];
  for (let i = 1; i < 12; i++) {
    const p = byMonth[(start + i) % 12];
    leg.push(p);
    if (p && p.lat <= min + 2) break;
  }
  // Keep only months that move on south: a centre that drifts back north for a month is
  // noise in the averages, and would draw as a hook or a loop.
  const south: Centre[] = [];
  for (const p of leg) {
    const last = south[south.length - 1];
    if (p && (!last || p.lat < last.lat - 0.5)) south.push(p);
  }
  return south;
}

// Winter visitors whose starts spread from Kazakhstan to Mongolia, so the arcs fan in from
// the north rather than piling up. (The Amur Falcon only passes through, and its centres
// jump across the Bay of Bengal; residents like the Indian Pitta stay inside India.)
export const ROUTE_SPECIES = [
  "rossta2",
  "comcra",
  "rudshe",
  "comros",
  "palhar1",
  "demcra1",
  "grewar3",
  "bahgoo",
  "blrwar1",
];

export interface HeroRoute {
  code: string;
  name: string;
  leg: Centre[]; // monthly centres, north to south
  start: Pt;
  end: Pt;
  d: string;
  angle: number; // direction at the end, degrees
}

export function autumnRoutes(project: Project, species = ROUTE_SPECIES): HeroRoute[] {
  const routeDir = join(dataDir, "routes");
  const namesFile = join(dataDir, "species-names.json");
  const names = existsSync(namesFile)
    ? (JSON.parse(readFileSync(namesFile, "utf8")) as Record<string, [string, string]>)
    : {};
  return species
    .filter((code) => existsSync(join(routeDir, `${code}.json`)))
    .flatMap((code) => {
      const file = JSON.parse(readFileSync(join(routeDir, `${code}.json`), "utf8")) as RouteFile;
      const leg = autumnLeg(unpackRoute(file));
      if (leg.length < 2) return [];
      const pts = leg.map((c) => project(c.lon, c.lat));
      return [{ code, name: names[code]?.[0] ?? code, leg, start: pts[0], ...smooth(pts) }];
    });
}

/** A district on the map, shaded by `level` 0 (nothing reported) to 4 (the most). */
export interface Area {
  d: string;
  level: number;
  /** 1–3 for the top districts, 0 otherwise. */
  rank: number;
}

/** A small label on the map, such as a district's count. */
export interface Badge {
  x: number;
  y: number;
  text: string;
}

type DistrictRow = [
  code: string,
  name: string,
  state: string,
  label: number[],
  rings: number[][][],
];

/** Survey of India districts (pipeline/src/db/export-districts.ts), with their bounding boxes. */
function districtShapes() {
  return (districtsJson.districts as DistrictRow[]).map(([code, name, state, label, rings]) => {
    const pts = rings.flat();
    const lons = pts.map((p) => p[0]);
    const lats = pts.map((p) => p[1]);
    return {
      code,
      name,
      state,
      label: label as [number, number],
      rings: rings as [number, number][][],
      box: [Math.min(...lons), Math.min(...lats), Math.max(...lons), Math.max(...lats)],
    };
  });
}

export interface HeroSlides {
  days: number;
  /** Visiting migrant species reported anywhere in the window. */
  nSpecies: number;
  /** Districts with at least one. */
  nDistricts: number;
  /** District names with the most, best first. */
  topDistricts: { name: string; state: string; n: number }[];
  /** Districts with reports, shaded by their number of visiting species; the top three ranked. */
  areas: Area[];
  /** The top districts' counts, at a point inside each. */
  badges: Badge[];
  /** The most widespread visitor, and the districts that reported it. */
  widespread: {
    slug: string;
    name: string;
    nDistricts: number;
    photo: { src: string; credit: string | null } | null;
    areas: Area[];
    next: string[];
  } | null;
}

/**
 * The "This week" and "Most widespread" slides: visiting migrants reported in the last `days`
 * days, per district. Each report is placed in the Survey of India district it falls in, so the
 * counts and the shapes on the map agree. Null when the sightings files are missing.
 */
export function heroSlides(project: Project, days = 7): HeroSlides | null {
  const recentDir = join(dataDir, "recent");
  if (!existsSync(recentDir)) return null;
  const files = readdirSync(recentDir)
    .filter((n) => /^IN-[A-Z]+\.json$/.test(n))
    .map((n) => JSON.parse(readFileSync(join(recentDir, n), "utf8")) as RecentFile);
  const species = new Map(speciesIndex().map((s) => [s.slug, s]));
  const shapes = districtShapes();
  const byCode = new Map(shapes.map((d) => [d.code, d]));
  const districtOf = (lat: number, lon: number): string | null =>
    shapes.find(
      (d) =>
        lon >= d.box[0] &&
        lat >= d.box[1] &&
        lon <= d.box[2] &&
        lat <= d.box[3] &&
        d.rings.some((ring) => inRing(ring, lon, lat)),
    )?.code ?? null;
  const { byDistrict, bySpecies } = tallyVisitors(
    files,
    (c) => species.get(c)?.migratoryStatus,
    days,
    districtOf,
  );
  if (byDistrict.size === 0) return null;

  const pathOf = (code: string) =>
    (byCode.get(code)?.rings ?? [])
      .map((ring) => `M${ring.map(([lon, lat]) => project(lon, lat).map(r1).join(",")).join("L")}Z`)
      .join("");
  const districts = ranked(byDistrict);
  // Every key came from districtOf, so every district is in byCode.
  const top = districts.slice(0, 3).flatMap(([code, n]) => {
    const d = byCode.get(code);
    return d ? [{ ...d, n }] : [];
  });
  const areas = districts.map(([code, n], i) => ({
    d: pathOf(code),
    level: levelOf(n),
    rank: i < 3 ? i + 1 : 0,
  }));
  const badges = top.map((d) => {
    const [x, y] = project(...d.label);
    return { x: r1(x), y: r1(y), text: String(d.n) };
  });

  const spread = ranked(bySpecies);
  const first = spread[0];
  let widespread: HeroSlides["widespread"] = null;
  if (first) {
    const s = species.get(first[0]);
    const photo = speciesDetail(first[0])?.photo ?? null;
    widespread = {
      slug: first[0],
      name: s?.enName ?? first[0],
      nDistricts: first[1],
      photo: photo ? { src: photo.sm.src, credit: photo.credit ?? null } : null,
      areas: [...(bySpecies.get(first[0]) ?? [])].map((code) => ({
        d: pathOf(code),
        level: 3,
        rank: 0,
      })),
      next: spread.slice(1, 3).map(([c]) => species.get(c)?.enName ?? c),
    };
  }

  return {
    days,
    nSpecies: bySpecies.size,
    nDistricts: byDistrict.size,
    topDistricts: top.map(({ name, state, n }) => ({ name, state, n })),
    areas,
    badges,
    widespread,
  };
}
