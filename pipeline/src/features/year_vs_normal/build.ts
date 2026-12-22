/**
 * Build "this year vs normal" for a release from the cube (effort_cube, detect_cube) and
 * species_profile. See shared/src/year_vs_normal.ts for what it shows and the thresholds.
 *
 *   1. The current year is the latest year in effort_cube; the normal window the 10 years
 *      before it. The current year is never part of normal.
 *   2. Rate-usable outings and those reporting each tier A species, per region (India, state),
 *      year and week48. A week with no report gives a share of 0.
 *   3. A region shows for a species when the normal years have enough reports there.
 *   4. Per region and week, the share in each normal year with enough outings, then its
 *      percentiles: the normal range. For India, a normal year's share weighs each state by
 *      its outings this year, so birding spreading to new states doesn't move it. This year's
 *      week is labelled against the range.
 *   5. A region with too few labelled weeks is dropped. Status: ok with India and at least one
 *      state, limited with India only, too_few otherwise and for every species below tier A.
 *
 * Writes year_vs_normal (ok and limited species only) and a feature_status row for every
 * species in species_profile, replacing the release's rows.
 */
import { EBD_ERAS, EBD_TIERS } from "@parava/shared";
import { lit } from "../../db/duck.ts";
import type { FeatureContext } from "../feature.ts";
import { RULES, YVN_FEATURE, YVN_INDIA, YVN_VERSION } from "./rules.ts";

/** SQL: the state of a scope code ('IN-KL-TV' gives 'IN-KL'); as in cube/rules.ts. */
const stateOf = (scope: string): string => `regexp_extract(${scope}, '^[A-Z]+-[A-Z0-9]+')`;

/** SQL: Wilson's interval bound for hits of n (side -1 low, +1 high), as wilson() in shared. */
export function wilsonSql(hits: string, n: string, z: number, side: -1 | 1): string {
  const z2 = z * z;
  const p = `(${hits}::DOUBLE / ${n})`;
  const bound = `((${p} + ${z2} / (2.0 * ${n})) ${side < 0 ? "-" : "+"} ${z} * sqrt(${p} * (1 - ${p}) / ${n} + ${z2} / (4.0 * ${n} * ${n}))) / (1 + ${z2} / ${n})`;
  return side < 0 ? `greatest(0.0, ${bound})` : `least(1.0, ${bound})`;
}

/** SQL: the week's label, as yvnLabel() in shared. */
export function labelSql(hits: string, n: string, lo: string, hi: string): string {
  const share = `(${hits}::DOUBLE / ${n})`;
  return `CASE
      WHEN ${wilsonSql(hits, n, RULES.z, -1)} > ${hi} AND ${hits} >= ${RULES.aboveMinHits}
           AND ${share} - ${hi} >= ${RULES.minDiff} THEN 'above'
      WHEN ${wilsonSql(hits, n, RULES.z, 1)} < ${lo} AND ${lo} - ${share} >= ${RULES.minDiff} THEN 'below'
      ELSE 'within' END`;
}

export interface YvnWindow {
  year: number;
  normalFrom: number;
  normalTo: number;
  throughWeek: number;
}

/** The current year (the latest in effort_cube), its last week, and the normal window. */
export async function yvnWindow(ctx: FeatureContext): Promise<YvnWindow | null> {
  const [r] = await ctx.db.rows<{ y: number | null; w: number | null }>(`
    SELECT max(year)::INTEGER AS y,
           max(week48) FILTER (WHERE year = (SELECT max(year) FROM effort_cube
                                             WHERE release_id = ${lit(ctx.releaseId)}))::INTEGER AS w
    FROM effort_cube WHERE release_id = ${lit(ctx.releaseId)}`);
  if (!r || r.y === null || r.w === null) return null;
  const y = Number(r.y);
  return {
    year: y,
    normalFrom: y - RULES.normalYears,
    normalTo: y - 1,
    throughWeek: Number(r.w),
  };
}

async function inTransaction<T>(ctx: FeatureContext, fn: () => Promise<T>): Promise<T> {
  await ctx.db.run("BEGIN TRANSACTION");
  try {
    const out = await fn();
    await ctx.db.run("COMMIT");
    return out;
  } catch (e) {
    await ctx.db.run("ROLLBACK");
    throw e;
  }
}

const fmt = (n: number) => n.toLocaleString("en-IN");
const fromYear = EBD_ERAS[0]?.from ?? 2000;
const tierMin = EBD_TIERS.find((t) => t.tier === RULES.tier)?.min ?? 0;

/** Build the release's rows; returns the year_vs_normal rows written. */
export async function buildYearVsNormal(ctx: FeatureContext): Promise<number> {
  const { db } = ctx;
  const rel = lit(ctx.releaseId);
  const ver = lit(YVN_VERSION);
  const feat = lit(YVN_FEATURE);
  const win = await yvnWindow(ctx);
  if (!win) throw new Error(`${ctx.releaseId} has no effort_cube rows: build the cube first`);
  const { year, normalFrom, normalTo } = win;
  const [qLo, qHi] = RULES.normalQuantiles;
  ctx.log(`    year ${year} to week ${win.throughWeek}; normal ${normalFrom}-${normalTo}`);

  // Outings per region, year and week; India is the grouping set without the state
  await db.run(`
    CREATE OR REPLACE TEMP TABLE yvn_eff AS
    SELECT CASE WHEN grouping(state) = 1 THEN ${lit(YVN_INDIA)} ELSE state END AS scope_code,
           year, week48, sum(n_rate)::INTEGER AS n
    FROM (SELECT ${stateOf("scope_code")} AS state, year, week48, n_rate FROM effort_cube
          WHERE release_id = ${rel} AND year BETWEEN ${normalFrom} AND ${year})
    GROUP BY GROUPING SETS ((state, year, week48), (year, week48))`);

  await db.run(`
    CREATE OR REPLACE TEMP TABLE yvn_taxa AS
    SELECT taxon_id FROM species_profile
    WHERE release_id = ${rel} AND data_tier = ${lit(RULES.tier)}`);

  await db.run(`
    CREATE OR REPLACE TEMP TABLE yvn_det AS
    SELECT taxon_id,
           CASE WHEN grouping(state) = 1 THEN ${lit(YVN_INDIA)} ELSE state END AS scope_code,
           year, week48, sum(hits_rate)::INTEGER AS hits
    FROM (SELECT d.taxon_id, ${stateOf("d.scope_code")} AS state, d.year, d.week48, d.hits_rate
          FROM detect_cube d SEMI JOIN yvn_taxa t ON t.taxon_id = d.taxon_id
          WHERE d.release_id = ${rel} AND d.year BETWEEN ${normalFrom} AND ${year}
            AND d.hits_rate > 0)
    GROUP BY GROUPING SETS ((taxon_id, state, year, week48), (taxon_id, year, week48))`);

  // Regions where the species is regular enough in the normal years
  await db.run(`
    CREATE OR REPLACE TEMP TABLE yvn_region AS
    SELECT taxon_id, scope_code FROM yvn_det WHERE year <= ${normalTo}
    GROUP BY ALL HAVING sum(hits) >= ${RULES.minRegionHits}`);

  // Each year's share in each week with enough outings; no report is a share of 0
  await db.run(`
    CREATE OR REPLACE TEMP TABLE yvn_share AS
    SELECT r.taxon_id, r.scope_code, e.year, e.week48, e.n, coalesce(d.hits, 0) AS hits,
           coalesce(d.hits, 0)::DOUBLE / e.n AS share
    FROM yvn_region r
    JOIN yvn_eff e ON e.scope_code = r.scope_code AND e.n >= ${RULES.minLists}
    LEFT JOIN yvn_det d ON d.taxon_id = r.taxon_id AND d.scope_code = r.scope_code
      AND d.year = e.year AND d.week48 = e.week48`);

  // India in the normal years, weighing each state by its outings this year (see shared):
  // states counted that year and week, then the years whose counted states cover enough
  const IN = lit(YVN_INDIA);
  await db.run(`
    CREATE OR REPLACE TEMP TABLE yvn_cov AS
    SELECT y.scope_code AS state, y.year, y.week48, y.n AS n_y, c.n AS n_cur
    FROM yvn_eff y JOIN yvn_eff c
      ON c.scope_code = y.scope_code AND c.week48 = y.week48 AND c.year = ${year}
    WHERE y.scope_code <> ${IN} AND y.year <= ${normalTo} AND y.n >= ${RULES.minStateLists}`);
  await db.run(`
    CREATE OR REPLACE TEMP TABLE yvn_iyear AS
    SELECT v.year, v.week48, i.n AS n_cur
    FROM yvn_cov v JOIN yvn_eff i ON i.scope_code = ${IN} AND i.year = ${year} AND i.week48 = v.week48
    GROUP BY v.year, v.week48, i.n
    HAVING sum(v.n_cur) >= ${RULES.minCoverage} * i.n AND sum(v.n_y) >= ${RULES.minLists}`);
  await db.run(`
    CREATE OR REPLACE TEMP TABLE yvn_ishare AS
    WITH counted AS (
      SELECT d.taxon_id, v.year, v.week48, sum(v.n_cur * d.hits::DOUBLE / v.n_y) AS part
      FROM yvn_cov v JOIN yvn_det d
        ON d.scope_code = v.state AND d.year = v.year AND d.week48 = v.week48
      GROUP BY ALL),
    uncounted AS (
      SELECT d.taxon_id, iy.year, d.week48, sum(d.hits)::DOUBLE AS part
      FROM yvn_det d JOIN yvn_iyear iy ON iy.week48 = d.week48
      WHERE d.year = ${year} AND d.scope_code <> ${IN} AND NOT EXISTS (
        SELECT 1 FROM yvn_cov v
        WHERE v.state = d.scope_code AND v.year = iy.year AND v.week48 = d.week48)
      GROUP BY ALL)
    SELECT r.taxon_id, iy.year, iy.week48,
           (coalesce(c.part, 0) + coalesce(u.part, 0)) / iy.n_cur AS share
    FROM yvn_region r JOIN yvn_iyear iy ON r.scope_code = ${IN}
    LEFT JOIN counted c ON c.taxon_id = r.taxon_id AND c.year = iy.year AND c.week48 = iy.week48
    LEFT JOIN uncounted u
      ON u.taxon_id = r.taxon_id AND u.year = iy.year AND u.week48 = iy.week48`);
  await db.run(`DELETE FROM yvn_share WHERE scope_code = ${IN} AND year <= ${normalTo}`);
  await db.run(`
    INSERT INTO yvn_share (taxon_id, scope_code, year, week48, n, hits, share)
    SELECT taxon_id, ${IN}, year, week48, NULL, NULL, share FROM yvn_ishare`);

  // Normal range per week, from normal years only; then this year's weeks against it
  await db.run(`
    CREATE OR REPLACE TEMP TABLE yvn_week AS
    WITH normal AS (
      SELECT taxon_id, scope_code, week48, count(*)::INTEGER AS n_years,
             quantile_cont(share, ${qLo}) AS lo, median(share) AS mid,
             quantile_cont(share, ${qHi}) AS hi
      FROM yvn_share WHERE year BETWEEN ${normalFrom} AND ${normalTo}
      GROUP BY ALL HAVING count(*) >= ${RULES.minNormalYears})
    SELECT c.taxon_id, c.scope_code, c.week48, c.n, c.hits, c.share,
           nm.lo, nm.mid, nm.hi, nm.n_years,
           ${labelSql("c.hits", "c.n", "nm.lo", "nm.hi")} AS label
    FROM yvn_share c JOIN normal nm USING (taxon_id, scope_code, week48)
    WHERE c.year = ${year}`);

  // Regions with enough labelled weeks; the species' status from them
  await db.run(`
    CREATE OR REPLACE TEMP TABLE yvn_kept AS
    SELECT taxon_id, scope_code FROM yvn_week GROUP BY ALL HAVING count(*) >= ${RULES.minWeeks}`);
  await db.run(`
    CREATE OR REPLACE TEMP TABLE yvn_status AS
    WITH k AS (
      SELECT taxon_id, bool_or(scope_code = ${lit(YVN_INDIA)}) AS india,
             count(*) FILTER (WHERE scope_code <> ${lit(YVN_INDIA)})::INTEGER AS states
      FROM yvn_kept GROUP BY ALL),
    reg AS (SELECT taxon_id, count(*) FILTER (WHERE scope_code = ${lit(YVN_INDIA)}) AS india
            FROM yvn_region GROUP BY ALL),
    ind AS (SELECT taxon_id, sum(hits)::INTEGER AS hits FROM yvn_det
            WHERE scope_code = ${lit(YVN_INDIA)} AND year BETWEEN ${normalFrom} AND ${normalTo}
            GROUP BY ALL),
    wk AS (SELECT taxon_id, count(*)::INTEGER AS weeks FROM yvn_week
           WHERE scope_code = ${lit(YVN_INDIA)} GROUP BY ALL)
    SELECT p.taxon_id,
      CASE
        WHEN p.data_tier <> ${lit(RULES.tier)} THEN 'too_few'
        WHEN coalesce(k.india, FALSE) AND k.states > 0 THEN 'ok'
        WHEN coalesce(k.india, FALSE) THEN 'limited'
        ELSE 'too_few' END AS status,
      CASE
        WHEN p.data_tier = 'none' THEN 'no eBird records since ${fromYear}'
        WHEN p.data_tier <> ${lit(RULES.tier)} THEN
          'tier ' || p.data_tier || ': ' || p.n_records || ' records; needs tier ${RULES.tier} (${fmt(tierMin)}+)'
        WHEN coalesce(k.india, FALSE) AND k.states > 0 THEN NULL
        WHEN coalesce(k.india, FALSE) THEN 'no state has enough outings reporting it'
        WHEN coalesce(reg.india, 0) = 0 THEN
          coalesce(ind.hits, 0) || ' rate-usable outings reporting it in ${normalFrom}-${normalTo} < ${RULES.minRegionHits}'
        ELSE coalesce(wk.weeks, 0) || ' weeks of ${year} with a normal range < ${RULES.minWeeks}'
      END AS reason
    FROM species_profile p
    LEFT JOIN k USING (taxon_id) LEFT JOIN reg USING (taxon_id)
    LEFT JOIN ind USING (taxon_id) LEFT JOIN wk USING (taxon_id)
    WHERE p.release_id = ${rel}`);

  const rows = await inTransaction(ctx, async () => {
    await db.run(`DELETE FROM year_vs_normal WHERE release_id = ${rel}`);
    await db.run(`DELETE FROM feature_status WHERE release_id = ${rel} AND feature = ${feat}`);
    await db.run(`
      INSERT INTO feature_status (release_id, feature, taxon_id, status, reason, model_version)
      SELECT ${rel}, ${feat}, taxon_id, status, reason, ${ver} FROM yvn_status`);
    await db.run(`
      INSERT INTO year_vs_normal (release_id, taxon_id, scope_code, year, week48, n_lists, n_hits,
        freq, normal_lo, normal_mid, normal_hi, model_version, status, label, n_years)
      SELECT ${rel}, w.taxon_id, w.scope_code, ${year}, w.week48, w.n, w.hits, w.share,
             w.lo, w.mid, w.hi, ${ver}, s.status, w.label, w.n_years
      FROM yvn_week w
      SEMI JOIN yvn_kept k ON k.taxon_id = w.taxon_id AND k.scope_code = w.scope_code
      JOIN yvn_status s ON s.taxon_id = w.taxon_id AND s.status IN ('ok', 'limited')`);
    return db.count(`SELECT count(*) FROM year_vs_normal WHERE release_id = ${rel}`);
  });
  for (const t of [
    "yvn_eff",
    "yvn_taxa",
    "yvn_det",
    "yvn_region",
    "yvn_share",
    "yvn_cov",
    "yvn_iyear",
    "yvn_ishare",
    "yvn_week",
    "yvn_kept",
    "yvn_status",
  ])
    await db.run(`DROP TABLE IF EXISTS ${t}`);
  ctx.log(`    year_vs_normal: ${fmt(rows)} rows`);
  return rows;
}
