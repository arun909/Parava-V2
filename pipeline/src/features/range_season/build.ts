/**
 * Build "Two homes" (range_season) for one release from the L2 cube and species_profile only:
 *
 *   range_season           share by 25 km cell and season (winter Dec-Feb, summer May-Aug)
 *   range_season_district  the same by district
 *   range_season_species   per species: each season across India, the overlap of the two
 *                          ranges and whether they are distinct
 *   feature_status         a status for every active species (feature 'range_season')
 *
 * Years: the last RANGE_SEASON_RULES.years full years in the cube (2016-2025 for relOct-2026).
 * The share is hits_rate / n_rate summed over those years and the season's weeks. Breeding
 * evidence is n_breeding (outings of any kind with a breeding code). Result tables keep places
 * where a rate-usable outing reported the species or one gave breeding evidence, for species
 * whose status is ok or limited. Rules and the decision are in rules.ts.
 */

import { seasonWeeks } from "../../../../shared/src/range_season.ts";
import { cellLatSql } from "../../cube/rules.ts";
import { type Db, lit } from "../../db/duck.ts";
import type { FeatureContext } from "../feature.ts";
import {
  type Decision,
  decide,
  FEATURE_NAME,
  RANGE_SEASON_RULES,
  RANGE_SEASON_VERSION,
  type Rules,
  type SpeciesStats,
} from "./rules.ts";

export const RESULT_TABLES = ["range_season", "range_season_district", "range_season_species"];

/** The last `n` full years in the release's effort cube (a full year has week 48). */
export async function yearWindow(
  db: Db,
  releaseId: string,
  n: number = RANGE_SEASON_RULES.years,
): Promise<[number, number]> {
  const to = Number(
    await db.value(`
      SELECT max(year) FROM effort_cube WHERE release_id = ${lit(releaseId)} AND week48 = 48`),
  );
  if (!Number.isFinite(to) || to <= 0)
    throw new Error(`${releaseId} has no full year in effort_cube: build the cube first`);
  return [to - n + 1, to];
}

const seasonSql = (week: string): string =>
  `CASE WHEN ${week} IN (${seasonWeeks("winter").join(", ")}) THEN 'winter'
        WHEN ${week} IN (${seasonWeeks("summer").join(", ")}) THEN 'summer' END`;

/**
 * Temp tables for the release and years; half is year % 2, for the split-half noise floor:
 *   rs_eff  (scope_code, cell25, season, half, n_lists)                      rate-usable outings
 *   rs_det  (taxon_id, scope_code, cell25, season, half, n_hits, n_breeding) where either > 0
 * and the same summed by cell (rs_cell_eff, rs_cell_det) and by district (rs_dist_*).
 */
export async function stage(db: Db, releaseId: string, years: [number, number]): Promise<void> {
  const where = `release_id = ${lit(releaseId)} AND year BETWEEN ${years[0]} AND ${years[1]}
                 AND ${seasonSql("week48")} IS NOT NULL`;
  await db.run(`
    CREATE OR REPLACE TEMP TABLE rs_eff AS
    SELECT scope_code, cell25, ${seasonSql("week48")} AS season, (year % 2)::TINYINT AS half,
           sum(n_rate)::INTEGER AS n_lists
    FROM effort_cube WHERE ${where} GROUP BY ALL`);
  await db.run(`
    CREATE OR REPLACE TEMP TABLE rs_det AS
    SELECT taxon_id, scope_code, cell25, ${seasonSql("week48")} AS season,
           (year % 2)::TINYINT AS half,
           sum(hits_rate)::INTEGER AS n_hits, sum(n_breeding)::INTEGER AS n_breeding
    FROM detect_cube WHERE ${where} GROUP BY ALL
    HAVING sum(hits_rate) > 0 OR sum(n_breeding) > 0`);
  for (const [name, unit] of [
    ["cell", "cell25"],
    ["dist", "scope_code"],
  ] as const) {
    await db.run(`
      CREATE OR REPLACE TEMP TABLE rs_${name}_eff AS
      SELECT ${unit}, season, half, sum(n_lists)::INTEGER AS n_lists FROM rs_eff GROUP BY ALL`);
    await db.run(`
      CREATE OR REPLACE TEMP TABLE rs_${name}_det AS
      SELECT taxon_id, ${unit}, season, half, sum(n_hits)::INTEGER AS n_hits,
             sum(n_breeding)::INTEGER AS n_breeding
      FROM rs_det GROUP BY ALL`);
  }
}

/** SQL: Schoener's D between two share columns, each scaled by its total (t_<col>). */
const dSql = (a: string, b: string): string =>
  `CASE WHEN max(t_${a}) > 0 AND max(t_${b}) > 0
        THEN greatest(0, least(1, 1 - 0.5 * sum(abs(${a} / t_${a} - ${b} / t_${b})))) END`;

/**
 * SQL: per species, over the places with at least `minHalf` rate-usable outings in each season
 * of each half (odd and even years): the overlap of the two seasons on all years, and the
 * split-half overlaps that set its noise floor: winter odd vs even, summer odd vs even (within),
 * and winter of one half vs summer of the other (between, same sample size as within).
 */
function overlapSql(
  unit: string,
  eff: string,
  det: string,
  minHalf: number,
  lat: string | null,
): string {
  const f = (season: string, half: number) =>
    `sum(n_lists) FILTER (WHERE season = '${season}' AND half = ${half})`;
  const h = (season: string, half: number) =>
    `coalesce(sum(n_hits) FILTER (WHERE season = '${season}' AND half = ${half}), 0)`;
  const cols = ["w", "s", "w0", "w1", "s0", "s1"];
  return `
    WITH u AS (
      SELECT ${unit} AS unit, ${f("winter", 0)} AS nw0, ${f("winter", 1)} AS nw1,
             ${f("summer", 0)} AS ns0, ${f("summer", 1)} AS ns1
      FROM ${eff} GROUP BY ALL
      HAVING least(nw0, nw1, ns0, ns1) >= ${minHalf}),
    p AS (
      SELECT taxon_id, ${unit} AS unit, ${h("winter", 0)} AS hw0, ${h("winter", 1)} AS hw1,
             ${h("summer", 0)} AS hs0, ${h("summer", 1)} AS hs1
      FROM ${det} GROUP BY ALL HAVING hw0 + hw1 + hs0 + hs1 > 0),
    j AS (
      SELECT p.taxon_id,
             (hw0 + hw1) / (nw0 + nw1) AS w, (hs0 + hs1) / (ns0 + ns1) AS s,
             hw0 / nw0 AS w0, hw1 / nw1 AS w1, hs0 / ns0 AS s0, hs1 / ns1 AS s1,
             ${lat ? lat.replaceAll("$unit", "u.unit") : "NULL::DOUBLE"} AS lat
      FROM p JOIN u USING (unit)),
    t AS (
      SELECT *, ${cols.map((c) => `sum(${c}) OVER (PARTITION BY taxon_id) AS t_${c}`).join(", ")}
      FROM j)
    SELECT taxon_id, count(*)::INTEGER AS units,
           ${dSql("w", "s")} AS overlap,
           (${dSql("w0", "w1")} + ${dSql("s0", "s1")}) / 2 AS within,
           (${dSql("w0", "s1")} + ${dSql("w1", "s0")}) / 2 AS between,
           sum(w * lat) / nullif(max(t_w), 0) AS lat_w,
           sum(s * lat) / nullif(max(t_s), 0) AS lat_s
    FROM t GROUP BY taxon_id`;
}

/** What the decision reads and range_season_species stores, per active species. */
export interface SpeciesRow extends SpeciesStats {
  taxonId: string;
  winterLists: number;
  summerLists: number;
  latW: number | null;
  latS: number | null;
}

type StatsRow = {
  taxon_id: string;
  movement: string | null;
  w_hits: number;
  w_breeding: number;
  w_cells: number;
  s_hits: number;
  s_breeding: number;
  s_cells: number;
  c_units: number;
  c_overlap: number | null;
  c_within: number | null;
  c_between: number | null;
  lat_w: number | null;
  lat_s: number | null;
  d_units: number;
  d_overlap: number | null;
  d_within: number | null;
  d_between: number | null;
};

/** Every active species' figures, from the staged tables (zeros for species with none). */
export async function speciesStats(db: Db, releaseId: string, r: Rules): Promise<SpeciesRow[]> {
  const lists = await db.rows<{ season: string; n: number }>(
    "SELECT season, sum(n_lists)::BIGINT AS n FROM rs_cell_eff GROUP BY season",
  );
  const nLists = (s: string) => Number(lists.find((x) => x.season === s)?.n ?? 0);
  const wl = nLists("winter");
  const sl = nLists("summer");
  const rows = await db.rows<StatsRow>(`
    WITH tot AS (
      SELECT taxon_id,
        coalesce(sum(n_hits) FILTER (WHERE season = 'winter'), 0)::INTEGER AS w_hits,
        coalesce(sum(n_breeding) FILTER (WHERE season = 'winter'), 0)::INTEGER AS w_breeding,
        count(DISTINCT cell25) FILTER (WHERE season = 'winter')::INTEGER AS w_cells,
        coalesce(sum(n_hits) FILTER (WHERE season = 'summer'), 0)::INTEGER AS s_hits,
        coalesce(sum(n_breeding) FILTER (WHERE season = 'summer'), 0)::INTEGER AS s_breeding,
        count(DISTINCT cell25) FILTER (WHERE season = 'summer')::INTEGER AS s_cells
      FROM rs_cell_det GROUP BY taxon_id),
    c AS (${overlapSql("cell25", "rs_cell_eff", "rs_cell_det", r.minCellListsPerHalf, cellLatSql("$unit"))}),
    d AS (${overlapSql("scope_code", "rs_dist_eff", "rs_dist_det", r.minDistrictListsPerHalf, null)})
    SELECT p.taxon_id, p.movement,
      coalesce(tot.w_hits, 0) AS w_hits, coalesce(tot.w_breeding, 0) AS w_breeding,
      coalesce(tot.w_cells, 0) AS w_cells,
      coalesce(tot.s_hits, 0) AS s_hits, coalesce(tot.s_breeding, 0) AS s_breeding,
      coalesce(tot.s_cells, 0) AS s_cells,
      coalesce(c.units, 0) AS c_units, c.overlap AS c_overlap, c.within AS c_within,
      c.between AS c_between, c.lat_w, c.lat_s,
      coalesce(d.units, 0) AS d_units, d.overlap AS d_overlap, d.within AS d_within,
      d.between AS d_between
    FROM species_profile p
    LEFT JOIN tot USING (taxon_id) LEFT JOIN c USING (taxon_id) LEFT JOIN d USING (taxon_id)
    WHERE p.release_id = ${lit(releaseId)}
    ORDER BY p.taxon_id`);
  const num = (x: unknown) => (x === null || x === undefined ? null : Number(x));
  return rows.map((x) => ({
    taxonId: x.taxon_id,
    movement: x.movement,
    winterLists: wl,
    summerLists: sl,
    winter: {
      hits: Number(x.w_hits),
      freq: wl ? Number(x.w_hits) / wl : 0,
      breeding: Number(x.w_breeding),
      cells: Number(x.w_cells),
    },
    summer: {
      hits: Number(x.s_hits),
      freq: sl ? Number(x.s_hits) / sl : 0,
      breeding: Number(x.s_breeding),
      cells: Number(x.s_cells),
    },
    cell: {
      overlap: num(x.c_overlap),
      within: num(x.c_within),
      between: num(x.c_between),
      units: Number(x.c_units),
    },
    district: {
      overlap: num(x.d_overlap),
      within: num(x.d_within),
      between: num(x.d_between),
      units: Number(x.d_units),
    },
    latW: num(x.lat_w),
    latS: num(x.lat_s),
  }));
}

const sqlNum = (x: number | null | undefined): string =>
  x === null || x === undefined || !Number.isFinite(x) ? "NULL" : String(x);
const sqlText = (x: string | null | undefined): string => (x == null ? "NULL" : lit(x));

/** Insert rows in batches of VALUES. */
async function insertValues(db: Db, head: string, values: string[]): Promise<void> {
  for (let i = 0; i < values.length; i += 500)
    await db.run(`${head} VALUES ${values.slice(i, i + 500).join(",\n")}`);
}

export interface BuildResult {
  rows: number;
  years: [number, number];
  statuses: Record<string, number>;
  decisions: Map<string, Decision>;
}

/** Replace the release's rows in the result tables and its feature_status rows. */
export async function buildRangeSeason(
  db: Db,
  releaseId: string,
  o: { rules?: Rules; log?: (s: string) => void } = {},
): Promise<BuildResult> {
  const r = o.rules ?? RANGE_SEASON_RULES;
  const log = o.log ?? (() => {});
  const rel = lit(releaseId);
  const ver = lit(RANGE_SEASON_VERSION);
  const years = await yearWindow(db, releaseId, r.years);
  await stage(db, releaseId, years);
  const stats = await speciesStats(db, releaseId, r);
  log(`    range_season ${years[0]}-${years[1]}: ${stats.length} species`);

  const decisions = new Map<string, Decision>();
  const statuses: Record<string, number> = {};
  for (const s of stats) {
    const d = decide(s, r);
    decisions.set(s.taxonId, d);
    statuses[d.status] = (statuses[d.status] ?? 0) + 1;
  }

  await db.run("BEGIN TRANSACTION");
  try {
    for (const t of RESULT_TABLES) await db.run(`DELETE FROM ${t} WHERE release_id = ${rel}`);
    await db.run(
      `DELETE FROM feature_status WHERE release_id = ${rel} AND feature = ${lit(FEATURE_NAME)}`,
    );
    await insertValues(
      db,
      "INSERT INTO feature_status (release_id, feature, taxon_id, status, reason, model_version)",
      stats.map((s) => {
        const d = decisions.get(s.taxonId) as Decision;
        return `(${rel}, ${lit(FEATURE_NAME)}, ${lit(s.taxonId)}, ${lit(d.status)}, ${sqlText(d.reason)}, ${ver})`;
      }),
    );
    const withResult = stats.filter((s) => {
      const st = decisions.get(s.taxonId)?.status;
      return st === "ok" || st === "limited";
    });
    await insertValues(
      db,
      `INSERT INTO range_season_species (release_id, taxon_id, year_from, year_to, level, overlap,
         overlap_raw, within, is_distinct, n_units, flag, w_lists, w_hits, w_freq, w_breeding, w_cells, w_lat,
         s_lists, s_hits, s_freq, s_breeding, s_cells, s_lat, model_version, status)`,
      withResult.map((s) => {
        const d = decisions.get(s.taxonId) as Decision;
        const o = d.level === "district" ? s.district : s.cell;
        const units = o.units;
        return `(${rel}, ${lit(s.taxonId)}, ${years[0]}, ${years[1]}, ${sqlText(d.level)},
          ${sqlNum(d.overlap)}, ${sqlNum(o.overlap)}, ${sqlNum(o.within)}, ${d.distinct ? "TRUE" : "FALSE"}, ${units}, ${sqlText(d.flags[0])},
          ${s.winterLists}, ${s.winter.hits}, ${sqlNum(s.winter.freq)}, ${s.winter.breeding},
          ${s.winter.cells}, ${sqlNum(s.latW)},
          ${s.summerLists}, ${s.summer.hits}, ${sqlNum(s.summer.freq)}, ${s.summer.breeding},
          ${s.summer.cells}, ${sqlNum(s.latS)}, ${ver}, ${lit(d.status)})`;
      }),
    );
    // The places, for species with a result; their status is the species'
    await db.run(`
      INSERT INTO range_season (release_id, taxon_id, cell25, season, n_lists, n_hits, freq,
        n_breeding, model_version, status)
      WITH d AS (SELECT taxon_id, cell25, season, sum(n_hits) AS n_hits,
                        sum(n_breeding) AS n_breeding FROM rs_cell_det GROUP BY ALL),
           e AS (SELECT cell25, season, sum(n_lists) AS n_lists FROM rs_cell_eff GROUP BY ALL)
      SELECT ${rel}, d.taxon_id, d.cell25, d.season, coalesce(e.n_lists, 0), d.n_hits,
             CASE WHEN e.n_lists > 0 THEN d.n_hits / e.n_lists END, d.n_breeding, ${ver}, s.status
      FROM d
      JOIN range_season_species s ON s.release_id = ${rel} AND s.taxon_id = d.taxon_id
      LEFT JOIN e ON e.cell25 = d.cell25 AND e.season = d.season`);
    await db.run(`
      INSERT INTO range_season_district (release_id, taxon_id, scope_code, season, n_lists, n_hits,
        freq, n_breeding, model_version, status)
      WITH d AS (SELECT taxon_id, scope_code, season, sum(n_hits) AS n_hits,
                        sum(n_breeding) AS n_breeding FROM rs_dist_det GROUP BY ALL),
           e AS (SELECT scope_code, season, sum(n_lists) AS n_lists FROM rs_dist_eff GROUP BY ALL)
      SELECT ${rel}, d.taxon_id, d.scope_code, d.season, coalesce(e.n_lists, 0), d.n_hits,
             CASE WHEN e.n_lists > 0 THEN d.n_hits / e.n_lists END, d.n_breeding, ${ver}, s.status
      FROM d
      JOIN range_season_species s ON s.release_id = ${rel} AND s.taxon_id = d.taxon_id
      LEFT JOIN e ON e.scope_code = d.scope_code AND e.season = d.season`);
    await db.run("COMMIT");
  } catch (e) {
    await db.run("ROLLBACK");
    throw e;
  }
  for (const t of ["rs_eff", "rs_det", "rs_cell_eff", "rs_cell_det", "rs_dist_eff", "rs_dist_det"])
    await db.run(`DROP TABLE IF EXISTS ${t}`);

  let rows = 0;
  for (const t of RESULT_TABLES)
    rows += await db.count(`SELECT count(*) FROM ${t} WHERE release_id = ${rel}`);
  return { rows, years, statuses, decisions };
}

/** The registry's build: rows written across the result tables. */
export async function build(ctx: FeatureContext): Promise<number> {
  const r = await buildRangeSeason(ctx.db, ctx.releaseId, { log: ctx.log });
  ctx.log(
    `    range_season: ${Object.entries(r.statuses)
      .map(([k, v]) => `${k} ${v}`)
      .join(", ")}`,
  );
  return r.rows;
}
