/**
 * year_vs_normal → each ok or limited species' part of its bundle (YvnResult in
 * shared/src/year_vs_normal.ts): India first, then states by code, each with its weeks this
 * year and how many were above, within and below normal. Only derived shares are written.
 */
import type {
  YvnLabel,
  YvnRegion,
  YvnResult,
  YvnWeek,
} from "../../../../shared/src/year_vs_normal.ts";
import { lit } from "../../db/duck.ts";
import type { FeatureContext, PublishedResults } from "../feature.ts";
import { yvnWindow } from "./build.ts";
import { YVN_INDIA } from "./rules.ts";

const r4 = (x: number) => Math.round(x * 10_000) / 10_000;

type Row = {
  taxon_id: string;
  scope_code: string;
  week48: number;
  n_lists: number;
  n_hits: number;
  freq: number;
  normal_lo: number;
  normal_mid: number;
  normal_hi: number;
  label: YvnLabel;
};

export async function publishYearVsNormal(ctx: FeatureContext): Promise<PublishedResults> {
  const out: PublishedResults = new Map();
  const win = await yvnWindow(ctx);
  if (!win) return out;
  const rows = await ctx.db.rows<Row>(`
    SELECT taxon_id, scope_code, week48, n_lists, n_hits, freq, normal_lo, normal_mid, normal_hi,
           label
    FROM year_vs_normal WHERE release_id = ${lit(ctx.releaseId)}
    ORDER BY taxon_id, scope_code <> ${lit(YVN_INDIA)}, scope_code, week48`);
  let region: YvnRegion | undefined;
  for (const r of rows) {
    let res = out.get(r.taxon_id) as YvnResult | undefined;
    if (!res) {
      res = {
        year: win.year,
        normalYears: [win.normalFrom, win.normalTo],
        throughWeek: win.throughWeek,
        regions: [],
      };
      out.set(r.taxon_id, res);
      region = undefined;
    }
    if (region?.scope !== r.scope_code) {
      region = { scope: r.scope_code, weeks: [], above: 0, within: 0, below: 0 };
      res.regions.push(region);
    }
    const week: YvnWeek = [
      Number(r.week48),
      Number(r.n_lists),
      Number(r.n_hits),
      r4(Number(r.freq)),
      r4(Number(r.normal_lo)),
      r4(Number(r.normal_mid)),
      r4(Number(r.normal_hi)),
      r.label,
    ];
    region.weeks.push(week);
    region[r.label]++;
  }
  return out;
}
