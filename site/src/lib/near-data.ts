/**
 * Build-time data for "Near you this week": reads the recent-sightings, places and hotspot files
 * in public/data (as HeroMap does) and the species export in .data. Files missing → empty results.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  type HotspotsFile,
  type PlacesIndex,
  type RecentFile,
  unpackHotspots,
} from "@parava/shared";
import { speciesDetail, speciesIndex } from "./data";
import {
  type DistrictPoint,
  districtCentres,
  isMigrant,
  NEAR_DAYS,
  NEAR_LIMIT,
  type NearFile,
  rankMigrants,
  shortStatus,
} from "./near";

const dataDir = join(process.cwd(), "public", "data");

function read<T>(path: string): T | null {
  const file = join(dataDir, path);
  return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as T) : null;
}

let places: PlacesIndex | null | undefined;
export function placesIndex(): PlacesIndex | null {
  if (places === undefined) places = read<PlacesIndex>("places.json");
  return places;
}

/** States with a recent-sightings file, by name. */
export function nearStates(): { code: string; name: string }[] {
  return (placesIndex()?.states ?? [])
    .filter((s) => existsSync(join(dataDir, "recent", `${s.code}.json`)))
    .map((s) => ({ code: s.code, name: s.name }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function nearFile(code: string): NearFile | null {
  const state = placesIndex()?.states.find((s) => s.code === code);
  const recent = read<RecentFile>(`recent/${code}.json`);
  if (!state || !recent) return null;
  const bySlug = new Map(speciesIndex().map((s) => [s.slug, s]));
  const ranked = rankMigrants(
    recent,
    (c) => bySlug.get(c)?.migratoryStatus,
    new Date(recent.fetchedAt),
    NEAR_DAYS,
  );
  const birds = ranked.slice(0, NEAR_LIMIT).flatMap((b) => {
    const s = bySlug.get(b.code);
    if (!s) return [];
    const photo = speciesDetail(b.code)?.photo ?? null;
    return [
      [
        s.slug,
        s.enName,
        shortStatus(s.migratoryStatus),
        b.districts,
        photo?.sm.src ?? null,
        photo?.credit ?? null,
        photo?.licence ?? null,
        photo?.sourceUrl ?? null,
      ] as NearFile["birds"][number],
    ];
  });
  return {
    state: code,
    name: state.name,
    nDistricts: state.nDistricts,
    total: ranked.length,
    days: NEAR_DAYS,
    fetchedAt: recent.fetchedAt,
    birds,
  };
}

/** Centre of every district's hotspots, for turning a location into a state. */
export function districtPoints(): DistrictPoint[] {
  return nearStates().flatMap((s) => {
    const f = read<HotspotsFile>(`hotspots/${s.code}.json`);
    return f ? districtCentres(unpackHotspots(f)) : [];
  });
}

/** Headline counts for the home page's "Who we are" band. Missing files count as zero. */
export function siteStats(): {
  species: number;
  migrants: number;
  districts: number;
  hotspots: number;
} {
  const species = speciesIndex();
  const states = placesIndex()?.states ?? [];
  return {
    species: species.length,
    migrants: species.filter((s) => isMigrant(s.migratoryStatus)).length,
    districts: placesIndex()?.districts.length ?? 0,
    hotspots: states.reduce(
      (n, s) => n + (read<HotspotsFile>(`hotspots/${s.code}.json`)?.hotspots.length ?? 0),
      0,
    ),
  };
}

/** When the recent sightings were last fetched, as e.g. "3 Dec 2026" (IST); null if unknown. */
export function sightingsUpdated(): string | null {
  const fetchedAt = placesIndex()?.recentFetchedAt;
  if (!fetchedAt) return null;
  return new Intl.DateTimeFormat("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "Asia/Kolkata",
  }).format(new Date(fetchedAt));
}
