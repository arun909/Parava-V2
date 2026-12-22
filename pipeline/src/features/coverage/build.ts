/**
 * Coverage gaps (docs/Parava — eBird data plan.md, "Features"): rate-usable outings, years with
 * data, 25 km cells reached and a gap rank for every district and state in every season of the
 * window. Reads only effort_cube; writes the release's coverage rows.
 *
 * Places are those the cube has ever had an outing in, so a district birded only before the
 * window, or never in a season, still gets a row with zeros (the biggest gaps). Outings with a
 * state but no district count in the state's rows only.
 *
 * Not a per-species feature: no feature_status rows (see register.ts).
 */

import { stateOfScopeSql } from "../../cube/rules.ts";
import { type Db, lit } from "../../db/duck.ts";
import { COVERAGE_RULES, COVERAGE_VERSION, type CoverageRules } from "./rules.ts";

/** SQL: a district scope code ('IN-KL-TV'), as opposed to a state's ('IN-KL'). */
export const isDistrictSql = (scope: string): string =>
  `regexp_full_match(${scope}, '[A-Z]+-[A-Z0-9]+-[A-Z0-9]+')`;

/** SQL: the month (1-12) of a week48 (four weeks a month, shared/src/week.ts). */
export const monthOfWeekSql = (w: string): string => `((${w} - 1) // 4 + 1)`;

/**
 * The window: the last `windowYears` full years in the release's cube. A year is full when it
 * has outings in week 48 (22-31 December); a release that ends earlier in the year leaves that
 * year out. Returns null when the cube has no full year.
 */
export async function coverageWindow(
  db: Db,
  releaseId: string,
  rules: CoverageRules = COVERAGE_RULES,
): Promise<[number, number] | null> {
  const [r] = await db.rows<{ first: number | null; last: number | null }>(`
    SELECT min(year)::INTEGER AS first,
           max(year) FILTER (has_end)::INTEGER AS last
    FROM (SELECT year, bool_or(week48 = 48) AS has_end FROM effort_cube
          WHERE release_id = ${lit(releaseId)} GROUP BY year)`);
  if (r?.last == null || r.first == null) return null;
  return [Math.max(r.first, r.last - rules.windowYears + 1), r.last];
}

/** Replace the release's coverage rows; returns the rows written. */
export async function buildCoverage(
  db: Db,
  releaseId: string,
  rules: CoverageRules = COVERAGE_RULES,
  version: string = COVERAGE_VERSION,
): Promise<number> {
  const rel = lit(releaseId);
  const win = await coverageWindow(db, releaseId, rules);
  if (!win) throw new Error(`${releaseId}: effort_cube has no full year to build coverage from`);
  const [from, to] = win;
  const years = to - from + 1;
  const seasons = rules.seasons
    .flatMap((s) => s.months.map((m) => `(${lit(s.season)}, ${m})`))
    .join(", ");

  await db.run("DROP TABLE IF EXISTS cov_season");
  await db.run(
    `CREATE TEMP TABLE cov_season AS SELECT * FROM (VALUES ${seasons}) t(season, month)`,
  );
  await db.run(`DELETE FROM coverage WHERE release_id = ${rel}`);
  await db.run(`
    INSERT INTO coverage (release_id, scope_code, season, level, year_from, year_to, n_years,
      n_rate, n_all, n_cells, n_cells_known, band, gap_rank, gap_rank_state, model_version, status)
    WITH e AS (
      SELECT scope_code AS scope, 'district' AS level, cell25, year, week48, n_rate, n_all
      FROM effort_cube WHERE release_id = ${rel} AND ${isDistrictSql("scope_code")}
      UNION ALL
      SELECT ${stateOfScopeSql("scope_code")}, 'state', cell25, year, week48, n_rate, n_all
      FROM effort_cube WHERE release_id = ${rel}
    ),
    places AS (SELECT scope, level, count(DISTINCT cell25) AS n_cells_known FROM e GROUP BY ALL),
    w AS (
      SELECT e.*, s.season FROM e JOIN cov_season s ON s.month = ${monthOfWeekSql("e.week48")}
      WHERE e.year BETWEEN ${from} AND ${to}
    ),
    agg AS (
      SELECT scope, level, season, sum(n_rate) AS n_rate, sum(n_all) AS n_all,
             count(DISTINCT cell25) FILTER (n_rate > 0) AS n_cells
      FROM w GROUP BY ALL
    ),
    yr AS (
      SELECT scope, level, season, count(*) AS n_years FROM (
        SELECT scope, level, season, year FROM w GROUP BY ALL
        HAVING sum(n_rate) >= ${rules.yearMinOutings}
      ) GROUP BY ALL
    ),
    grid AS (
      SELECT p.scope, p.level, p.n_cells_known, s.season, s.n_months
      FROM places p CROSS JOIN (SELECT season, count(*) AS n_months FROM cov_season GROUP BY 1) s
    ),
    r AS (
      SELECT g.scope, g.level, g.season, g.n_cells_known,
             coalesce(a.n_rate, 0) AS n_rate, coalesce(a.n_all, 0) AS n_all,
             coalesce(a.n_cells, 0) AS n_cells, coalesce(y.n_years, 0) AS n_years,
             coalesce(a.n_rate, 0) / g.n_cells_known AS per_cell,
             coalesce(a.n_rate, 0) / (g.n_months * ${years}) AS per_month
      FROM grid g
      LEFT JOIN agg a USING (scope, level, season)
      LEFT JOIN yr y USING (scope, level, season)
    )
    SELECT ${rel}, scope, season, level, ${from}, ${to}, n_years, n_rate, n_all, n_cells,
           n_cells_known,
           CASE WHEN per_month <= 0 THEN 'none'
                WHEN per_month < ${rules.bands.fair} THEN 'thin'
                WHEN per_month < ${rules.bands.good} THEN 'fair'
                ELSE 'good' END,
           rank() OVER (PARTITION BY level, season ORDER BY per_cell, n_rate),
           CASE WHEN level = 'district' THEN rank() OVER (
             PARTITION BY level, season, ${stateOfScopeSql("scope")} ORDER BY per_cell, n_rate) END,
           ${lit(version)},
           CASE WHEN n_years >= ${rules.minYears} THEN 'ok' ELSE 'limited' END
    FROM r`);
  await db.run("DROP TABLE cov_season");
  return db.count(`SELECT count(*) FROM coverage WHERE release_id = ${rel}`);
}
