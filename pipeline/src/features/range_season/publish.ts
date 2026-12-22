/**
 * L4 for "Two homes" (range_season): the per-species result for the species bundles
 * (RangeSeasonResult, shared/src/range_season.ts) and the per-district part for the district
 * bundles. Only derived counts per cell, district and season, never raw eBird records.
 */

import type {
  RangeSeason,
  RangeSeasonFlag,
  RangeSeasonPlace,
  RangeSeasonResult,
  RangeSeasonTotals,
} from "../../../../shared/src/range_season.ts";
import { type Db, lit } from "../../db/duck.ts";
import type { FeatureContext, PublishedResults } from "../feature.ts";

type SpeciesRow = {
  taxon_id: string;
  year_from: number;
  year_to: number;
  level: "cell" | "district";
  overlap: number;
  overlap_raw: number | null;
  within: number | null;
  is_distinct: boolean;
  n_units: number;
  flag: RangeSeasonFlag | null;
  w_lists: number;
  w_hits: number;
  w_freq: number;
  w_breeding: number;
  w_cells: number;
  w_lat: number | null;
  s_lists: number;
  s_hits: number;
  s_freq: number;
  s_breeding: number;
  s_cells: number;
  s_lat: number | null;
};

type PlaceRow = {
  taxon_id: string;
  place: string;
  season: RangeSeason;
  n_lists: number;
  n_hits: number;
  n_breeding: number;
};

const r4 = (x: number) => Math.round(x * 1e4) / 1e4;
const r2 = (x: number | null) => (x === null ? null : Math.round(Number(x) * 100) / 100);

const totals = (r: SpeciesRow, p: "w" | "s"): RangeSeasonTotals => ({
  nLists: Number(r[`${p}_lists`]),
  nHits: Number(r[`${p}_hits`]),
  freq: r4(Number(r[`${p}_freq`])),
  nBreeding: Number(r[`${p}_breeding`]),
  nCells: Number(r[`${p}_cells`]),
  lat: r2(r[`${p}_lat`]),
});

async function places(
  db: Db,
  table: string,
  col: string,
  rel: string,
): Promise<Map<string, Record<RangeSeason, RangeSeasonPlace[]>>> {
  const rows = await db.rows<PlaceRow>(`
    SELECT taxon_id, ${col} AS place, season, n_lists, n_hits, n_breeding FROM ${table}
    WHERE release_id = ${rel} ORDER BY taxon_id, season, ${col}`);
  const out = new Map<string, Record<RangeSeason, RangeSeasonPlace[]>>();
  for (const p of rows) {
    let m = out.get(p.taxon_id);
    if (!m) {
      m = { winter: [], summer: [] };
      out.set(p.taxon_id, m);
    }
    m[p.season].push([p.place, Number(p.n_lists), Number(p.n_hits), Number(p.n_breeding)]);
  }
  return out;
}

/** taxon id → RangeSeasonResult, for every species whose status is ok or limited. */
export async function speciesResults(db: Db, releaseId: string): Promise<PublishedResults> {
  const rel = lit(releaseId);
  const species = await db.rows<SpeciesRow>(
    `SELECT * FROM range_season_species WHERE release_id = ${rel} ORDER BY taxon_id`,
  );
  const cells = await places(db, "range_season", "cell25", rel);
  const districts = await places(db, "range_season_district", "scope_code", rel);
  const out: PublishedResults = new Map();
  for (const s of species) {
    const result: RangeSeasonResult = {
      years: [Number(s.year_from), Number(s.year_to)],
      level: s.level,
      overlap: r4(Number(s.overlap)),
      overlapRaw: r4(Number(s.overlap_raw)),
      within: r4(Number(s.within)),
      distinct: s.is_distinct,
      nUnits: Number(s.n_units),
      flags: s.flag ? [s.flag] : [],
      winter: totals(s, "w"),
      summer: totals(s, "s"),
      cells: cells.get(s.taxon_id) ?? { winter: [], summer: [] },
      districts: districts.get(s.taxon_id) ?? { winter: [], summer: [] },
    };
    out.set(s.taxon_id, result);
  }
  return out;
}

/** One species in a district bundle: its share there in each season. */
export interface RangeSeasonDistrictEntry {
  taxonId: string;
  /** Share of the district's rate-usable outings in winter and summer; null when unsampled. */
  winter: number | null;
  summer: number | null;
  nBreeding: number;
}

/** district code → the result species seen there, for the district bundles. */
export async function districtResults(
  db: Db,
  releaseId: string,
): Promise<Map<string, RangeSeasonDistrictEntry[]>> {
  const rows = await db.rows<{
    scope_code: string;
    taxon_id: string;
    w: number | null;
    s: number | null;
    b: number;
  }>(`
    SELECT scope_code, taxon_id,
           max(freq) FILTER (WHERE season = 'winter') AS w,
           max(freq) FILTER (WHERE season = 'summer') AS s,
           sum(n_breeding)::INTEGER AS b
    FROM range_season_district WHERE release_id = ${lit(releaseId)}
    GROUP BY ALL ORDER BY scope_code, taxon_id`);
  const out = new Map<string, RangeSeasonDistrictEntry[]>();
  for (const r of rows) {
    const list = out.get(r.scope_code) ?? [];
    list.push({
      taxonId: r.taxon_id,
      winter: r.w === null ? null : r4(Number(r.w)),
      summer: r.s === null ? null : r4(Number(r.s)),
      nBreeding: Number(r.b),
    });
    out.set(r.scope_code, list);
  }
  return out;
}

export const publish = (ctx: FeatureContext): Promise<PublishedResults> =>
  speciesResults(ctx.db, ctx.releaseId);
