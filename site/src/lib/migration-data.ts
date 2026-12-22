/**
 * Build-time data for the Migration page: the exported routes in public/data/routes, the
 * national migratory status from the species export in .data, and India's outline to tell
 * which months each route's centre is in or near India. Files missing → no birds.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  daysAgo,
  migrantKind,
  noPathReason,
  type PathFile,
  PHOTO_SOURCE_NAME,
  type PhenologyResult,
  type RecentFile,
  type RouteFile,
  type RouteIndexEntry,
  unpackRoute,
} from "@parava/shared";
import outline from "../data/india-outline.json";
import { ebdBundle, pathIndex, photoUrl, speciesIndex, speciesPhoto } from "./data";
import { THREATENED_IUCN } from "./species-filter";
import {
  type MigrantBird,
  type MigrantSeasons,
  type MigrantSightings,
  type MigrationPlace,
  NEAR_INDIA_KM,
  nearMultiPolygon,
  packSeason,
} from "./migration";
import { NEAR_DAYS } from "./near";
import { nearStates, placesIndex } from "./near-data";

const routesDir = join(process.cwd(), "public", "data", "routes");

function read<T>(file: string): T | null {
  const path = join(routesDir, file);
  return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as T) : null;
}

export function migrantBirds(): MigrantBird[] {
  const index = read<RouteIndexEntry[]>("index.json") ?? [];
  const bySlug = new Map(speciesIndex().map((s) => [s.slug, s]));
  const india = outline.india as number[][][][];
  const paths = pathIndex();
  return index
    .flatMap((entry): MigrantBird[] => {
      const s = bySlug.get(entry.code);
      const file = read<RouteFile>(`${entry.code}.json`);
      const k = migrantKind(s?.migratoryStatus);
      if (!s || !file || !k) return [];
      const points = unpackRoute(file).sort((a, b) => a.month - b.month);
      // A rare bird can miss some months; two points still make a (dashed) route
      if (points.length < 2) return [];
      const byMonth = new Map(points.map((pt) => [pt.month, pt]));
      const byMonth12 = Array.from({ length: 12 }, (_, i) => byMonth.get(i + 1));
      const p = speciesPhoto(entry.code);
      const pe = paths.get(entry.code);
      const inSeasons = Boolean(ebdBundle(entry.code)?.features.range_season?.result);
      const areas = pe?.model
        ? (read<PathFile>(`../paths/${entry.code}.json`)?.ranges ?? []).filter((x) =>
            /^(non)?breeding$/.test(x.season),
          ).length
        : 0;
      return [
        {
          code: entry.code,
          name: s.enName,
          sci: s.sciName,
          kind: k.kind,
          note: k.note,
          population: entry.population,
          points,
          hasMonth: byMonth12.map((pt) => pt !== undefined),
          inIndia: byMonth12.map(
            (pt) => pt !== undefined && nearMultiPolygon(pt.lon, pt.lat, india, NEAR_INDIA_KM),
          ),
          path: pe?.model ? pe.path : null,
          grounds: areas === 2 || (!pe?.model && inSeasons) ? "two" : pe?.model ? "one" : null,
          inSeasons,
          pathReason: noPathReason(pe, s.migratoryStatus, true),
          endemic: s.endemicIndia === true,
          threatened: THREATENED_IUCN.includes(s.iucn ?? ""),
          priority: s.priority === "high",
          photo: p
            ? {
                url: photoUrl(p.sm.src),
                large: photoUrl(p.lg.src),
                width: p.sm.width,
                height: p.sm.height,
                credit: `${p.credit}, ${p.licence}, via ${PHOTO_SOURCE_NAME[p.source]}`,
              }
            : null,
        },
      ];
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * The states the "Where?" filter offers: every state with a recent-sightings file, with its
 * bounding box and which of `birds` were reported there in the last NEAR_DAYS days (the same
 * window as the home page's "Near you this week", which links here with ?state=).
 */
export function migrationPlaces(birds: MigrantBird[]): MigrationPlace[] {
  const codes = new Set(birds.map((b) => b.code));
  const boxes = new Map((placesIndex()?.states ?? []).map((s) => [s.code, s.bbox]));
  return nearStates().flatMap((s) => {
    const path = join(process.cwd(), "public", "data", "recent", `${s.code}.json`);
    const bbox = boxes.get(s.code);
    if (!bbox || !existsSync(path)) return [];
    const recent = JSON.parse(readFileSync(path, "utf8")) as RecentFile;
    const now = new Date(recent.fetchedAt);
    const reported = new Set<string>();
    for (const [code, , at] of recent.rows) {
      if (codes.has(code) && daysAgo(at, now) < NEAR_DAYS) reported.add(code);
    }
    return [{ code: s.code, name: s.name, bbox, reported: [...reported] }];
  });
}

/**
 * Where the route birds were seen: every state's recent-sightings file, kept to the route
 * birds, one point per place (coordinates to 3 decimals, about 100 m) with the number of
 * checklists that reported the bird there and the state whose file it came from, so the map
 * can show one state's dots. Served as /migration/sightings.json.
 */
export function migrantSightings(birds: MigrantBird[]): MigrantSightings {
  const codes = new Set(birds.map((b) => b.code));
  type Places = Map<string, Map<string, [number, number, number, number]>>;
  const byBird: Places = new Map();
  // The same, kept to the last 7 days (counted from each state's fetch)
  const byBird7: Places = new Map();
  const add = (into: Places, code: string, lon: number, lat: number, si: number) => {
    let places = into.get(code);
    if (!places) {
      places = new Map();
      into.set(code, places);
    }
    const key = `${lon},${lat}`;
    const p = places.get(key);
    if (p) p[2]++;
    else places.set(key, [lon, lat, 1, si]);
  };
  const states: string[] = [];
  let to = "";
  let back = 0;
  for (const s of nearStates()) {
    const path = join(process.cwd(), "public", "data", "recent", `${s.code}.json`);
    if (!existsSync(path)) continue;
    const recent = JSON.parse(readFileSync(path, "utf8")) as RecentFile;
    const si = states.push(s.code) - 1;
    if (recent.fetchedAt > to) to = recent.fetchedAt;
    back = Math.max(back, recent.back);
    const fetched = new Date(recent.fetchedAt);
    for (const [code, i, at] of recent.rows) {
      const loc = recent.locs[i];
      if (!codes.has(code) || !loc) continue;
      const lon = Math.round(loc[3] * 1000) / 1000;
      const lat = Math.round(loc[2] * 1000) / 1000;
      add(byBird, code, lon, lat, si);
      if (daysAgo(at, fetched) < 7) add(byBird7, code, lon, lat, si);
    }
  }
  const flat = (from: Places) => {
    const out: Record<string, number[]> = {};
    for (const [code, places] of from) out[code] = [...places.values()].flat();
    return out;
  };
  const pts = flat(byBird);
  const pts7 = flat(byBird7);
  const end = to ? new Date(to) : new Date();
  const start = new Date(end.getTime() - back * 86_400_000);
  return {
    from: start.toISOString().slice(0, 10),
    to: end.toISOString().slice(0, 10),
    states,
    pts,
    pts7,
  };
}

/** Each bird's usual arrival and departure weeks, in India and in each state that has them. */
export function migrantSeasons(birds: MigrantBird[]): MigrantSeasons {
  const out: MigrantSeasons = {};
  for (const b of birds) {
    const result = ebdBundle(b.code)?.features.phenology?.result as PhenologyResult | undefined;
    const weeks = (result?.regions ?? []).flatMap((r) => {
      const s = r.kind === "national" || r.kind === "state" ? packSeason(r) : null;
      return s ? [[r.scope, s] as const] : [];
    });
    if (weeks.length) out[b.code] = Object.fromEntries(weeks);
  }
  return out;
}
