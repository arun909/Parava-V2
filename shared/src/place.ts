/**
 * Places (states, districts) and eBird hotspots, as exported for the site.
 * Region codes are eBird's (see region.ts).
 */
import type { RegionCode } from "./region.ts";
import type { Sighting } from "./sighting.ts";

/** [west, south, east, north] in degrees. */
export type BBox = [number, number, number, number];

export interface StateSummary {
  code: RegionCode; // 'IN-KL'
  name: string;
  nDistricts: number;
  nHotspots: number;
  /** Box around the state's hotspots; null when it has none. Not an official boundary. */
  bbox: BBox | null;
  /** Species and sightings reported in the recent-sightings window (0 before the first fetch). */
  nRecentSpecies: number;
  nRecent: number;
}

export interface DistrictSummary {
  code: RegionCode; // 'IN-KL-ER'
  name: string;
  state: RegionCode;
  nHotspots: number;
}

export interface PlacesIndex {
  states: StateSummary[];
  districts: DistrictSummary[];
  /** When recent sightings were fetched; null if they haven't been. */
  recentFetchedAt: string | null;
  recentBack: number | null;
}

/** [site id, name, lat, lon, district, species all time, checklists all time] */
export type PackedHotspot = [string, string, number, number, RegionCode, number, number];

export interface HotspotsFile {
  state: RegionCode;
  hotspots: PackedHotspot[]; // most species first
}

export interface Hotspot {
  id: string; // 'L123456'
  name: string;
  lat: number;
  lon: number;
  district: RegionCode;
  nSpecies: number;
  nLists: number;
}

export function unpackHotspots(file: HotspotsFile): Hotspot[] {
  return file.hotspots.map(([id, name, lat, lon, district, nSpecies, nLists]) => ({
    id,
    name,
    lat,
    lon,
    district,
    nSpecies,
    nLists,
  }));
}

/** Everything a state page needs at build time (site/.data/places/{state}.json). */
export interface StateDetail {
  state: StateSummary;
  districts: DistrictSummary[];
  topHotspots: Hotspot[];
  /** Notable reports in the state, newest first. */
  notable: Sighting[];
  /** Species reported from the most places recently. */
  mostReported: { code: string; nLocs: number; lastAt: string }[];
}

export const ebirdHotspotUrl = (id: string): string => `https://ebird.org/hotspot/${id}`;
