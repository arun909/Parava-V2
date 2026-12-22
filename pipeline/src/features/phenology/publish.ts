/**
 * L4 for arrival and departure: the species bundles' part (PhenologyResult: India, states and
 * latitude bands; the number of districts) and the district files' part (each district's
 * migrants with their weeks, for the site's Arriving / Leaving filter). Shapes are in
 * shared/src/phenology.ts. Only derived weeks and shares, never eBird records.
 */
import {
  type PhenologyDistrictEntry,
  type PhenologyFlag,
  type PhenologyRegion,
  type PhenologyResult,
  type PhenologySeason,
  scopeKind,
} from "../../../../shared/src/phenology.ts";
import { type Db, lit } from "../../db/duck.ts";
import type { FeatureContext, PublishedResults } from "../feature.ts";
import { windowOf } from "./build.ts";

type Row = {
  taxon_id: string;
  scope_code: string;
  status: "ok" | "limited";
  arrive_week: number | null;
  arrive_doy: number | null;
  arrive_sd_days: number | null;
  peak_week: number;
  depart_week: number | null;
  depart_doy: number | null;
  depart_sd_days: number | null;
  second_arrive_week: number | null;
  second_peak_week: number | null;
  second_depart_week: number | null;
  peak_freq: number;
  years_used: number;
  confidence: PhenologyRegion["confidence"];
  flags: PhenologyFlag[] | null;
};

const n = (x: number | null): number | null => (x === null ? null : Number(x));

const second = (r: Row): PhenologySeason | null =>
  r.second_arrive_week === null
    ? null
    : {
        arriveWeek: Number(r.second_arrive_week),
        peakWeek: Number(r.second_peak_week),
        departWeek: Number(r.second_depart_week),
      };

async function readRows(db: Db, releaseId: string, where: string): Promise<Row[]> {
  return db.rows<Row>(`
    SELECT p.*, (SELECT list(f.flag ORDER BY f.flag) FROM phenology_flag f
                 WHERE f.release_id = p.release_id AND f.taxon_id = p.taxon_id
                   AND f.scope_code = p.scope_code) AS flags
    FROM phenology p WHERE p.release_id = ${lit(releaseId)} AND ${where}
    ORDER BY p.taxon_id, p.scope_code`);
}

export function toRegion(r: Row): PhenologyRegion {
  return {
    scope: r.scope_code,
    kind: scopeKind(r.scope_code),
    status: r.status,
    arriveWeek: n(r.arrive_week),
    arriveDoy: n(r.arrive_doy),
    arriveSdDays: n(r.arrive_sd_days),
    peakWeek: Number(r.peak_week),
    departWeek: n(r.depart_week),
    departDoy: n(r.depart_doy),
    departSdDays: n(r.depart_sd_days),
    second: second(r),
    peakFreq: Math.round(Number(r.peak_freq) * 10000) / 10000,
    yearsUsed: Number(r.years_used),
    confidence: r.confidence,
    flags: [...(r.flags ?? [])],
  };
}

/** taxon id → PhenologyResult, for species with ok or limited status. */
export async function publishPhenology(ctx: FeatureContext): Promise<PublishedResults> {
  const years = await windowOf(ctx.db, ctx.releaseId);
  const out = new Map<string, PhenologyResult>();
  const rows = await readRows(ctx.db, ctx.releaseId, "TRUE");
  for (const r of rows) {
    let res = out.get(r.taxon_id);
    if (!res) {
      res = { years, regions: [], districts: 0 };
      out.set(r.taxon_id, res);
    }
    if (scopeKind(r.scope_code) === "district") res.districts++;
    else res.regions.push(toRegion(r));
  }
  return out;
}

/**
 * District code → its migrants with a season (district rows that aren't all_year), for the
 * Arriving / Leaving filter: the site tests a week with arrivingLeaving (shared).
 */
export async function publishPhenologyDistricts(
  ctx: FeatureContext,
): Promise<Map<string, PhenologyDistrictEntry[]>> {
  const out = new Map<string, PhenologyDistrictEntry[]>();
  const rows = await readRows(ctx.db, ctx.releaseId, "p.arrive_week IS NOT NULL");
  for (const r of rows) {
    if (scopeKind(r.scope_code) !== "district") continue;
    let list = out.get(r.scope_code);
    if (!list) {
      list = [];
      out.set(r.scope_code, list);
    }
    list.push({
      taxonId: r.taxon_id,
      arriveWeek: Number(r.arrive_week),
      departWeek: Number(r.depart_week),
      second: second(r),
      confidence: r.confidence,
    });
  }
  return out;
}
