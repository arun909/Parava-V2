/**
 * Migration routes as exported for the site: the centre of a species' range, month by month.
 *
 * A centre is an average place, not a track any bird flew. When a species is split between
 * two areas (part of it still on the wintering grounds, part already north), the centre can
 * fall between them, even over the sea. Months resting on few records are marked `thin`.
 */
import type { BBox } from "./place.ts";

/** [month 1-12, lon, lat, records, grid squares] */
export type PackedRoutePoint = [number, number, number, number, number];

export interface RouteFile {
  code: string; // eBird species code
  /** Name of the population or flyway the window was drawn around, e.g. 'Central Asian Flyway'. */
  population: string;
  /** Records outside this window were left out, so other populations don't pull the centre. */
  window: BBox;
  /** e.g. 'gbif-map-2026-11-25' */
  release: string;
  points: PackedRoutePoint[];
}

export interface RoutePoint {
  month: number;
  lon: number;
  lat: number;
  nRecords: number;
  nBins: number;
  /** Too few records for the centre to be trusted. */
  thin: boolean;
}

/** One entry per species that has a route, for the map's species list. */
export interface RouteIndexEntry {
  code: string;
  population: string;
}

/** Below this many records in a month, its centre is drawn as uncertain. */
export const ROUTE_THIN_RECORDS = 150;

export function unpackRoute(file: RouteFile): RoutePoint[] {
  return file.points.map(([month, lon, lat, nRecords, nBins]) => ({
    month,
    lon,
    lat,
    nRecords,
    nBins,
    thin: nRecords < ROUTE_THIN_RECORDS,
  }));
}

export const MONTH_SHORT = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;
