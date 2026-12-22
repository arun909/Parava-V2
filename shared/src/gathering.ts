/**
 * Gatherings (eBird data plan feature 'gathering'): the published result in a species bundle
 * (EbdFeatureResult.result) and in a district bundle. Places and weeks only, never an observer
 * or a checklist. Weeks are week48 (week.ts): four per month, 1 = 1-7 Jan.
 */

/** One of the largest counts: at most one per district and year. */
export interface GatheringCount {
  count: number;
  /** District (or state) scope code, e.g. 'IN-GJ-KA'. */
  scope: string;
  /** 25 km cell key, 'g25_<lat>_<lon>'. */
  cell: string;
  year: number;
  week48: number;
}

/** A district where big flocks turn up year after year. */
export interface GatheringPlace {
  scope: string;
  /** Cell of the largest count there. */
  cell: string;
  /** Years with a big flock there. */
  years: number;
  /** Latest year with one. */
  lastYear: number;
  /** The week big flocks there are most often reported. */
  week48: number;
  /** Largest count there. */
  maxCount: number;
}

/** A week of the year when big flocks are most often reported, allowing for birding effort. */
export interface GatheringWeek {
  week48: number;
  /** Years with a big flock that week. */
  years: number;
  /** Place-weeks (district, cell, year) with a big flock per 1,000 outings in India that week: an index for comparing weeks. */
  per1000: number;
  maxCount: number;
}

/** A 25 km cell where the species' sightings bunch into a few weeks: a passage stop. */
export interface GatheringHotspot {
  scope: string;
  cell: string;
  /** First and last week48 of the window; to < from when it runs past the year's end. */
  from: number;
  to: number;
  /** Years with sightings in the window. */
  years: number;
  /** Share of the cell's sightings that fall in the window, 0-1. */
  share: number;
  /** share divided by the window's share of the cell's outings (birding effort). */
  lift: number;
  /** Largest count in the window, null when only 'X' was reported. */
  maxCount: number | null;
}

/** result for the 'gathering' feature in EbdSpeciesBundle.features. */
export interface GatheringResult {
  /** A big flock for places and weeks: at least this many birds (the species' own bar); null without either. */
  bigFlock: number | null;
  largest: GatheringCount[];
  places: GatheringPlace[];
  weeks: GatheringWeek[];
  hotspots: GatheringHotspot[];
}

/** One row of a district bundle's gatherings: a species with a big count or hotspot there. */
export interface DistrictGathering {
  taxonId: string;
  kind: "max_count" | "place" | "hotspot";
  count: number | null;
  year: number | null;
  week48: number | null;
}
