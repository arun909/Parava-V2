/**
 * Build-time access to species data exported by `bun run db:export-site`.
 * Reads site/.data/; if it's missing, pages build empty and say how to fill it.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  type Code,
  type DmDistrictFile,
  type EbdSpeciesBundle,
  type Lookups,
  type PathIndexEntry,
  PHOTO_SOURCE_NAME,
  type PlacesIndex,
  type RangeIndex,
  type SensitiveEntry,
  type SpeciesDetail,
  type SpeciesPhoto,
  type SpeciesSummary,
  type WwEffortFile,
  type WwFile,
  type WwIndex,
} from "@parava/shared";

const dataDir = join(process.cwd(), ".data");

function readJson<T>(path: string, fallback: T): T {
  const file = join(dataDir, path);
  return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as T) : fallback;
}

export const hasData = (): boolean => existsSync(join(dataDir, "species", "index.json"));

let index: SpeciesSummary[] | undefined;
export function speciesIndex(): SpeciesSummary[] {
  index ??= readJson<SpeciesSummary[]>("species/index.json", []);
  return index;
}

export function speciesDetail(slug: string): SpeciesDetail {
  return readJson<SpeciesDetail>(`species/${slug}.json`, undefined as never);
}

let lookups: Lookups | undefined;
/** The display label for a lookup code; falls back to the code itself. */
export function label(scheme: string, code: Code | null | undefined): string | null {
  if (code === null || code === undefined) return null;
  lookups ??= readJson<Lookups>("lookups.json", {});
  return lookups[scheme]?.[code] ?? code;
}

const photos = new Map<string, SpeciesPhoto | null>();
/** A species' selected photo, or null if it has none yet. */
export function speciesPhoto(slug: string): SpeciesPhoto | null {
  if (!photos.has(slug))
    photos.set(slug, readJson<SpeciesDetail | null>(`species/${slug}.json`, null)?.photo ?? null);
  return photos.get(slug) ?? null;
}

/** URL of one size of a photo, from R2 behind the CDN (PUBLIC_DATA_URL) or /data in dev. */
export function photoUrl(src: string): string {
  return `${(import.meta.env.PUBLIC_DATA_URL || "/data").replace(/\/$/, "")}/${src}`;
}

/** The tooltip that credits a photo, as every reusable licence requires. */
export const photoCredit = (name: string, p: SpeciesPhoto | null): string =>
  p ? `${name}. Photo: ${p.credit}, ${p.licence}, via ${PHOTO_SOURCE_NAME[p.source]}` : name;

let paths: Map<string, PathIndexEntry> | undefined;
/**
 * The species paths:build was run for (public/data/paths/index.json), by code: with a path
 * file when `model` is true (`path` false: only its ranges can be shown), and without one
 * when S&T has no model for it. `reason` says why there is no path line.
 */
export function pathIndex(): Map<string, PathIndexEntry> {
  if (!paths) {
    const file = join(process.cwd(), "public", "data", "paths", "index.json");
    const list = existsSync(file)
      ? (JSON.parse(readFileSync(file, "utf8")) as PathIndexEntry[])
      : [];
    paths = new Map(list.map((e) => [e.code, e]));
  }
  return paths;
}

const publicJson = <T>(path: string): T | null => {
  const file = join(process.cwd(), "public", "data", path);
  return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as T) : null;
};

let wwIndex: WwIndex | null | undefined;
/**
 * The "where and when" summaries from the eBird Basic Dataset (public/data/where-when/index.json,
 * bun run wherewhen:build), or null before they are built.
 */
export function whereWhenIndex(): WwIndex | null {
  if (wwIndex === undefined) wwIndex = publicJson<WwIndex>("where-when/index.json");
  return wwIndex;
}

/** One bird's "where and when" counts (public/data/where-when/{slug}.json), or null. */
export const whereWhenFile = (slug: string): WwFile | null =>
  publicJson<WwFile>(`where-when/${slug}.json`);

let wwEffort: WwEffortFile | null | undefined;
/** All the checklists those counts are out of (public/data/where-when/effort.json), or null. */
export function whereWhenEffort(): WwEffortFile | null {
  if (wwEffort === undefined) wwEffort = publicJson<WwEffortFile>("where-when/effort.json");
  return wwEffort;
}

let ranges: RangeIndex | null | undefined;
/** eBird Status & Trends ranges near India (public/data/ranges/index.json), or null. */
export function rangeIndex(): RangeIndex | null {
  if (ranges === undefined) ranges = publicJson<RangeIndex>("ranges/index.json");
  return ranges;
}

/** A species' eBird features (public/data/ebd/species/{slug}.json), or null before they're built. */
export const ebdBundle = (slug: string): EbdSpeciesBundle | null =>
  publicJson<EbdSpeciesBundle>(`ebd/species/${slug}.json`);

let sensitive: Map<string, SensitiveEntry> | undefined;
/** eBird's sensitive species in India (content/ebird/sensitive.json), by code. */
export function sensitiveSpecies(): Map<string, SensitiveEntry> {
  if (!sensitive) {
    const file = join(process.cwd(), "..", "content", "ebird", "sensitive.json");
    const list = existsSync(file)
      ? (JSON.parse(readFileSync(file, "utf8")) as { species: SensitiveEntry[] }).species
      : [];
    sensitive = new Map(list.map((s) => [s.code, s]));
  }
  return sensitive;
}

let stateList: { code: string; name: string }[] | undefined;
/** India's states and union territories (public/data/places.json), by name. */
export function indiaStates(): { code: string; name: string }[] {
  stateList ??= (
    publicJson<{ states: { code: string; name: string }[] }>("places.json")?.states ?? []
  )
    .map((s) => ({ code: s.code, name: s.name }))
    .sort((a, b) => a.name.localeCompare(b.name));
  return stateList;
}

let districts: Map<string, string> | undefined;
/** India's district names (public/data/places.json), by eBird code. */
export function districtNames(): Map<string, string> {
  districts ??= new Map(
    (publicJson<PlacesIndex>("places.json")?.districts ?? []).map((d) => [d.code, d.name]),
  );
  return districts;
}

let districtList: { code: string; nSpecies: number }[] | undefined;
/** Districts with an eBird calendar (public/data/ebd/districts/index.json); the rest have too little data. */
export function ebdDistricts(): { code: string; nSpecies: number }[] {
  districtList ??=
    publicJson<{ districts: { code: string; nSpecies: number }[] }>("ebd/districts/index.json")
      ?.districts ?? [];
  return districtList;
}

/** One district's eBird calendar (public/data/ebd/districts/{code}.json), or null. */
export const ebdDistrict = (code: string): DmDistrictFile | null =>
  publicJson<DmDistrictFile>(`ebd/districts/${code}.json`);
