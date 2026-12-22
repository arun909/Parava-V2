/**
 * Coverage as published: one CoverageScopeResult per district and state, for the district
 * bundles (districts/<code>.json, docs/Parava — eBird data plan.md, "Published files"). Counts
 * of outings per place and season only, never a checklist.
 */
// Integration: import these from "@parava/shared" once shared/src/index.ts exports coverage.ts
import type {
  CoverageBand,
  CoverageScopeResult,
  CoverageSeason,
} from "../../../../shared/src/coverage.ts";
import { type Db, lit } from "../../db/duck.ts";

/** Scope code → its coverage, every district and state in the release. */
export async function publishCoverage(
  db: Db,
  releaseId: string,
): Promise<Map<string, CoverageScopeResult>> {
  const rows = await db.rows<{
    scope_code: string;
    level: "district" | "state";
    season: CoverageSeason;
    year_from: number;
    year_to: number;
    n_years: number;
    n_rate: number;
    n_all: number;
    n_cells: number;
    n_cells_known: number;
    band: CoverageBand;
    gap_rank: number;
    gap_rank_state: number | null;
    status: "ok" | "limited";
    n_level: number;
    n_state: number;
  }>(`
    SELECT scope_code, level, season, year_from, year_to, n_years, n_rate, n_all, n_cells,
           n_cells_known, band, gap_rank, gap_rank_state, status,
           count(*) OVER (PARTITION BY level, season)::INTEGER AS n_level,
           count(*) OVER (PARTITION BY level, season,
                          regexp_extract(scope_code, '^[A-Z]+-[A-Z0-9]+'))::INTEGER AS n_state
    FROM coverage WHERE release_id = ${lit(releaseId)} ORDER BY scope_code, season`);
  const out = new Map<string, CoverageScopeResult>();
  for (const r of rows) {
    let p = out.get(r.scope_code);
    if (!p) {
      p = {
        scope: r.scope_code,
        level: r.level,
        years: [Number(r.year_from), Number(r.year_to)],
        nRanked: Number(r.n_level),
        nRankedState: r.level === "district" ? Number(r.n_state) : null,
        seasons: {},
      };
      out.set(r.scope_code, p);
    }
    p.seasons[r.season] = {
      nRate: Number(r.n_rate),
      nAll: Number(r.n_all),
      nYears: Number(r.n_years),
      nCells: Number(r.n_cells),
      nCellsKnown: Number(r.n_cells_known),
      band: r.band,
      gapRank: Number(r.gap_rank),
      gapRankState: r.gap_rank_state === null ? null : Number(r.gap_rank_state),
      status: r.status,
    };
  }
  return out;
}
