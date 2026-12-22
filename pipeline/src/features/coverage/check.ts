/**
 * Sanity checks on a release's coverage rows: every place has every season, the totals add up
 * to the cube's, values are in range, and well-birded districts come out as well birded.
 */
import { type Db, lit } from "../../db/duck.ts";
import type { FeatureCheck } from "../feature.ts";
import { isDistrictSql, monthOfWeekSql } from "./build.ts";
import { COVERAGE_RULES, COVERAGE_VERSION, type CoverageRules } from "./rules.ts";

/**
 * Districts every Indian birder knows as heavily birded. Each one the release has must be in
 * the 'good' band for the whole year and rank in the best-covered half; a fixture without them
 * passes.
 */
export const WELL_BIRDED: readonly string[] = [
  "IN-KA-BN", // Bengaluru Urban
  "IN-DL-ND", // New Delhi
  "IN-KL-ER", // Ernakulam
  "IN-MH-PU", // Pune
  "IN-TN-CH", // Chennai
];

export async function coverageChecks(
  db: Db,
  releaseId: string,
  rules: CoverageRules = COVERAGE_RULES,
  version: string = COVERAGE_VERSION,
): Promise<FeatureCheck[]> {
  const rel = lit(releaseId);
  const out: FeatureCheck[] = [];
  const add = (id: string, ok: boolean, detail: string) => out.push({ id, ok, detail });
  const n = (sql: string) => db.count(sql);
  const nSeasons = rules.seasons.length;

  const rows = await n(`SELECT count(*) FROM coverage WHERE release_id = ${rel}`);
  add("coverage.rows", rows > 0, `${rows} rows`);
  if (!rows) return out;

  const [win] = await db.rows<{ from: number; to: number; k: number }>(`
    SELECT min(year_from)::INTEGER AS "from", max(year_to)::INTEGER AS "to",
           count(DISTINCT (year_from, year_to))::INTEGER AS k
    FROM coverage WHERE release_id = ${rel}`);
  const from = Number(win?.from);
  const to = Number(win?.to);
  add(
    "coverage.window",
    win?.k === 1 && to - from + 1 >= 1 && to - from + 1 <= rules.windowYears,
    `${from}-${to}, ${win?.k} distinct windows`,
  );

  // Every place in the cube, at each level, has a row for every season
  const places = (
    await db.rows<{ cube_d: number; cube_s: number; cov_d: number; cov_s: number; short: number }>(`
      SELECT
        (SELECT count(DISTINCT scope_code) FROM effort_cube WHERE release_id = ${rel}
           AND ${isDistrictSql("scope_code")})::INTEGER AS cube_d,
        (SELECT count(DISTINCT regexp_extract(scope_code, '^[A-Z]+-[A-Z0-9]+'))
           FROM effort_cube WHERE release_id = ${rel})::INTEGER AS cube_s,
        (SELECT count(DISTINCT scope_code) FROM coverage WHERE release_id = ${rel}
           AND level = 'district')::INTEGER AS cov_d,
        (SELECT count(DISTINCT scope_code) FROM coverage WHERE release_id = ${rel}
           AND level = 'state')::INTEGER AS cov_s,
        (SELECT count(*) FROM (SELECT scope_code FROM coverage WHERE release_id = ${rel}
           GROUP BY scope_code HAVING count(DISTINCT season) <> ${nSeasons}))::INTEGER AS short`)
  )[0];
  add(
    "coverage.places",
    !!places &&
      places.cube_d === places.cov_d &&
      places.cube_s === places.cov_s &&
      places.short === 0,
    `${places?.cov_d} of ${places?.cube_d} districts, ${places?.cov_s} of ${places?.cube_s} states; ${places?.short} places missing a season`,
  );

  // The 'year' rows add up to the cube's window totals, at both levels
  const months = rules.seasons.find((s) => s.season === "year")?.months.length === 12;
  const tot = (
    await db.rows<{ cube_d: number; cube_s: number; cov_d: number; cov_s: number }>(`
      SELECT
        (SELECT coalesce(sum(n_rate), 0) FROM effort_cube WHERE release_id = ${rel}
           AND year BETWEEN ${from} AND ${to} AND ${isDistrictSql("scope_code")})::BIGINT AS cube_d,
        (SELECT coalesce(sum(n_rate), 0) FROM effort_cube WHERE release_id = ${rel}
           AND year BETWEEN ${from} AND ${to})::BIGINT AS cube_s,
        (SELECT coalesce(sum(n_rate), 0) FROM coverage WHERE release_id = ${rel}
           AND level = 'district' AND season = 'year')::BIGINT AS cov_d,
        (SELECT coalesce(sum(n_rate), 0) FROM coverage WHERE release_id = ${rel}
           AND level = 'state' AND season = 'year')::BIGINT AS cov_s`)
  )[0];
  add(
    "coverage.totals",
    months &&
      !!tot &&
      Number(tot.cube_d) === Number(tot.cov_d) &&
      Number(tot.cube_s) === Number(tot.cov_s),
    `rate-usable outings ${from}-${to}: districts ${tot?.cov_d} (cube ${tot?.cube_d}), states ${tot?.cov_s} (cube ${tot?.cube_s})`,
  );

  // Each season matches the cube's outings in its months (district level)
  const seasonVals = rules.seasons
    .flatMap((s) => s.months.map((m) => `(${lit(s.season)}, ${m})`))
    .join(", ");
  const off = await n(`
    WITH c AS (
      SELECT s.season, sum(e.n_rate) AS n_rate, sum(e.n_all) AS n_all
      FROM effort_cube e JOIN (VALUES ${seasonVals}) s(season, month)
        ON s.month = ${monthOfWeekSql("e.week48")}
      WHERE e.release_id = ${rel} AND e.year BETWEEN ${from} AND ${to}
        AND ${isDistrictSql("e.scope_code")}
      GROUP BY 1
    ), v AS (
      SELECT season, sum(n_rate) AS n_rate, sum(n_all) AS n_all FROM coverage
      WHERE release_id = ${rel} AND level = 'district' GROUP BY 1
    )
    SELECT count(*) FROM v LEFT JOIN c USING (season)
    WHERE v.n_rate <> coalesce(c.n_rate, 0) OR v.n_all <> coalesce(c.n_all, 0)`);
  add("coverage.season-totals", off === 0, `${off} seasons whose totals differ from the cube's`);

  const bad =
    (
      await db.rows<Record<string, number>>(`
      SELECT
        count(*) FILTER (n_rate < 0 OR n_all < n_rate)::INTEGER AS outings,
        count(*) FILTER (n_years < 0 OR n_years > ${to - from + 1}
          OR (n_rate = 0 AND n_years > 0))::INTEGER AS years,
        count(*) FILTER (n_cells < 0 OR n_cells > n_cells_known OR n_cells_known < 1
          OR (n_rate > 0) <> (n_cells > 0))::INTEGER AS cells,
        count(*) FILTER (level NOT IN ('district', 'state')
          OR (level = 'district') <> ${isDistrictSql("scope_code")})::INTEGER AS level,
        count(*) FILTER (band NOT IN ('none', 'thin', 'fair', 'good')
          OR (band = 'none') <> (n_rate = 0))::INTEGER AS band,
        count(*) FILTER (status NOT IN ('ok', 'limited')
          OR (status = 'ok') <> (n_years >= ${rules.minYears}))::INTEGER AS status,
        count(*) FILTER (model_version <> ${lit(version)})::INTEGER AS version
      FROM coverage WHERE release_id = ${rel}`)
    )[0] ?? {};
  for (const [k, v] of Object.entries(bad))
    add(`coverage.values.${k}`, Number(v) === 0, `${v} rows with impossible ${k} values`);

  const ranks = await n(`
    SELECT count(*) FROM (
      SELECT gap_rank, gap_rank_state, level,
             count(*) OVER (PARTITION BY level, season) AS n_level,
             count(*) OVER (PARTITION BY level, season, regexp_extract(scope_code, '^[A-Z]+-[A-Z0-9]+')) AS n_state
      FROM coverage WHERE release_id = ${rel})
    WHERE gap_rank IS NULL OR gap_rank < 1 OR gap_rank > n_level
       OR (level = 'district' AND (gap_rank_state IS NULL OR gap_rank_state < 1 OR gap_rank_state > n_state))
       OR (level = 'state' AND gap_rank_state IS NOT NULL)`);
  add("coverage.ranks", ranks === 0, `${ranks} rows with a rank out of range`);

  const known = await db.rows<{ scope_code: string; band: string; gap_rank: number; n: number }>(`
    SELECT scope_code, band, gap_rank,
           (SELECT count(*) FROM coverage WHERE release_id = ${rel} AND level = 'district'
              AND season = 'year')::INTEGER AS n
    FROM coverage WHERE release_id = ${rel} AND season = 'year'
      AND scope_code IN (${WELL_BIRDED.map(lit).join(", ")})`);
  const off2 = known.filter((k) => k.band !== "good" || Number(k.gap_rank) <= Number(k.n) / 2);
  add(
    "coverage.well-birded",
    off2.length === 0,
    known.length
      ? `${known.length - off2.length} of ${known.length} well-birded districts are 'good' and in the best-covered half${off2.length ? `; not: ${off2.map((k) => `${k.scope_code} (${k.band}, rank ${k.gap_rank})`).join(", ")}` : ""}`
      : "none of the well-birded districts are in this release",
  );
  return out;
}
