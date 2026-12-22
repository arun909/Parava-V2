/**
 * L4 for arrival shift: the species bundles' part (ArrivalShiftResult: India, states and
 * latitude bands, each with its trend and year-by-year arrival weeks). Shapes are in
 * shared/src/arrival_shift.ts. There is no district part: districts get no trend. Only
 * derived weeks and trends, never eBird records; the weekly shares in region_year_week stay
 * in L3.
 */
import {
  type ArrivalShiftRegion,
  type ArrivalShiftResult,
  shiftDirection,
} from "../../../../shared/src/arrival_shift.ts";
import { scopeKind } from "../../../../shared/src/phenology.ts";
import { lit } from "../../db/duck.ts";
import type { FeatureContext, PublishedResults } from "../feature.ts";

type Row = {
  taxon_id: string;
  scope_code: string;
  season: "main" | "second";
  status: "ok" | "limited";
  arrive_week: number;
  year_from: number;
  year_to: number;
  n_years: number;
  days_per_decade: number;
  days_per_decade_lo: number;
  days_per_decade_hi: number;
  years: { year: number; week: number; offset: number }[];
};

/** taxon id → ArrivalShiftResult, for species with ok or limited status. */
export async function publishArrivalShift(ctx: FeatureContext): Promise<PublishedResults> {
  const rel = lit(ctx.releaseId);
  const rows = await ctx.db.rows<Row>(`
    SELECT a.*, (SELECT list({'year': y.year, 'week': y.arrive_week, 'offset': y.offset_days} ORDER BY y.year)
                 FROM arrival_shift_year y WHERE y.release_id = a.release_id
                   AND y.taxon_id = a.taxon_id AND y.scope_code = a.scope_code
                   AND y.season = a.season) AS years
    FROM arrival_shift a WHERE a.release_id = ${rel} ORDER BY a.taxon_id, a.scope_code, a.season`);
  const out = new Map<string, ArrivalShiftResult>();
  for (const r of rows) {
    const region: ArrivalShiftRegion = {
      scope: r.scope_code,
      kind: scopeKind(r.scope_code) as ArrivalShiftRegion["kind"],
      season: r.season,
      status: r.status,
      arriveWeek: Number(r.arrive_week),
      yearFrom: Number(r.year_from),
      yearTo: Number(r.year_to),
      nYears: Number(r.n_years),
      daysPerDecade: Number(r.days_per_decade),
      daysPerDecadeLo: Number(r.days_per_decade_lo),
      daysPerDecadeHi: Number(r.days_per_decade_hi),
      direction: shiftDirection(
        Number(r.days_per_decade),
        Number(r.days_per_decade_lo),
        Number(r.days_per_decade_hi),
      ),
      years: (r.years ?? []).map((y) => ({
        year: Number(y.year),
        week: Number(y.week),
        offsetDays: Number(y.offset),
      })),
    };
    const res = out.get(r.taxon_id);
    if (!res) out.set(r.taxon_id, { years: [region.yearFrom, region.yearTo], regions: [region] });
    else {
      res.years = [Math.min(res.years[0], region.yearFrom), Math.max(res.years[1], region.yearTo)];
      res.regions.push(region);
    }
  }
  return out;
}
