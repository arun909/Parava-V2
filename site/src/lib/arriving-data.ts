/**
 * Build-time data for "Arriving near me": joins each district's eBird calendar with the state's
 * arrival weeks, the species' names and photos, and the last report in the recent sightings.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  type HotspotsFile,
  migrantKind,
  PHOTO_SOURCE_NAME,
  type PhenologyResult,
  type RecentFile,
  stateOf,
  unpackHotspots,
} from "@parava/shared";
import type { ArrivingBird, ArrivingFile, ArrivingState } from "./arriving";
import {
  districtNames,
  ebdBundle,
  ebdDistrict,
  ebdDistricts,
  indiaStates,
  photoUrl,
  speciesIndex,
  speciesPhoto,
} from "./data";
import { type MigrantSeason, packSeason } from "./migration";

function read<T>(path: string): T | null {
  const file = join(process.cwd(), "public", "data", path);
  return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as T) : null;
}

/** The parts of a bird that are the same in every district, and its weeks by state. */
interface Common {
  bird: Pick<ArrivingBird, "code" | "name" | "kind" | "photo" | "credit">;
  weeks: Map<string, MigrantSeason>;
}
const common = new Map<string, Common>();
let byTaxon: Map<string, ReturnType<typeof speciesIndex>[number]> | undefined;

function commonOf(taxonId: string): Common | null {
  const had = common.get(taxonId);
  if (had) return had;
  byTaxon ??= new Map(speciesIndex().map((s) => [s.id, s]));
  const s = byTaxon.get(taxonId);
  if (!s) return null;
  const p = speciesPhoto(s.slug);
  const result = ebdBundle(s.slug)?.features.phenology?.result as PhenologyResult | undefined;
  const weeks = new Map<string, MigrantSeason>();
  for (const r of result?.regions ?? []) {
    const season = r.kind === "state" ? packSeason(r) : null;
    if (season) weeks.set(r.scope, season);
  }
  const c: Common = {
    bird: {
      code: s.slug,
      name: s.enName,
      kind: migrantKind(s.migratoryStatus)?.kind ?? null,
      photo: p ? photoUrl(p.sm.src) : null,
      credit: p ? `${p.credit}, ${p.licence}, via ${PHOTO_SOURCE_NAME[p.source]}` : null,
    },
    weeks,
  };
  common.set(taxonId, c);
  return c;
}

/** One state's last report of each bird ("district|species" → day) and its districts' boxes. */
interface StateExtras {
  seen: Map<string, string>;
  boxes: Map<string, [number, number, number, number]>;
}
// One state at a time is enough: districts are built in state order
let extras: { state: string; data: StateExtras } | undefined;

function stateExtras(state: string): StateExtras {
  if (extras?.state === state) return extras.data;
  const seen = new Map<string, string>();
  const recent = read<RecentFile>(`recent/${state}.json`);
  for (const [code, i, at] of recent?.rows ?? []) {
    const district = recent?.locs[i]?.[4];
    if (!district) continue;
    const key = `${district}|${code}`;
    const day = at.slice(0, 10);
    if (day > (seen.get(key) ?? "")) seen.set(key, day);
  }
  const boxes: StateExtras["boxes"] = new Map();
  const hotspots = read<HotspotsFile>(`hotspots/${state}.json`);
  for (const h of hotspots ? unpackHotspots(hotspots) : []) {
    const b = boxes.get(h.district);
    if (!b) boxes.set(h.district, [h.lon, h.lat, h.lon, h.lat]);
    else {
      b[0] = Math.min(b[0], h.lon);
      b[1] = Math.min(b[1], h.lat);
      b[2] = Math.max(b[2], h.lon);
      b[3] = Math.max(b[3], h.lat);
    }
  }
  const data = { seen, boxes };
  extras = { state, data };
  return data;
}

export function arrivingFile(code: string): ArrivingFile | null {
  const calendar = ebdDistrict(code);
  if (!calendar) return null;
  const state = stateOf(code);
  const { seen, boxes } = stateExtras(state);
  let hasWeeks = false;
  const birds = calendar.species.flatMap((s): ArrivingBird[] => {
    if (s.local !== "visitor") return [];
    const c = commonOf(s.taxonId);
    if (!c) return [];
    const season = c.weeks.get(state) ?? null;
    if (season) hasWeeks = true;
    return [
      { ...c.bird, share: s.share, season, seen: seen.get(`${code}|${c.bird.code}`) ?? null },
    ];
  });
  return {
    district: code,
    name: districtNames().get(code) ?? code,
    state,
    stateName: indiaStates().find((s) => s.code === state)?.name ?? state,
    years: calendar.years,
    bbox: boxes.get(code) ?? null,
    months: calendar.months.map((m) => (m.nLists === null ? "none" : m.limited ? "limited" : "ok")),
    hasWeeks,
    birds,
  };
}

/** The districts with a calendar, by state, for the picker. */
export function arrivingStates(): ArrivingState[] {
  const names = districtNames();
  const all = ebdDistricts().map((d): [string, string] => [d.code, names.get(d.code) ?? d.code]);
  return indiaStates()
    .map((s) => ({
      ...s,
      districts: all
        .filter(([code]) => stateOf(code) === s.code)
        .sort((a, b) => a[1].localeCompare(b[1])),
    }))
    .filter((s) => s.districts.length > 0);
}
