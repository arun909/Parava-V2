/**
 * District calendar from the cube (docs/Parava — eBird data plan.md, "Features"): reads only
 * effort_cube, detect_cube and species_profile, writes district_month, district_month_summary
 * and a feature_status row for every active species. Thresholds: DM_RULES in
 * shared/src/district_month.ts.
 *
 * For every district and month of the normal window (the last 10 full years, pooled):
 *  - the month counts when it has DM_RULES.minMonthLists rate-usable outings; 'ok' from
 *    okMonthLists, 'limited' below
 *  - a species is on the district's calendar when minSpeciesHits outings in its counted months,
 *    in minSpeciesYears different years, report it; it then has a row for every counted month it
 *    is recorded in, with the share of outings reporting it
 *  - its best months are those whose share is at least bestShareOfPeak of its peak, among months
 *    with bestMinHits outings reporting it
 *  - resident or visitor: from its national movement, or when that is mixed, from the months
 *    its share stays near its peak (dmLocalStatus)
 *
 * Sensitive species: the cube already leaves out the records eBird hides, so a calendar must
 * not show eBird's mask as a hole. A species hidden in all of India all year is
 * 'not_applicable'. One hidden in all of India for part of the year loses the months its rules
 * touch (the published shares say null there) and is 'limited' at best. One hidden in some
 * states (at any time of year) is left out of every district in those states.
 *
 * Feature status per species: 'ok' when it is on any district calendar in a month that is 'ok',
 * 'limited' when only in limited months, 'too_few' when on no calendar.
 */
import type { SensitiveRule } from "@parava/shared";
import { type DmMovementClass, dmMovementClass } from "../../../../shared/src/district_month.ts";
import { stateOfScopeSql } from "../../cube/rules.ts";
import { type Db, lit } from "../../db/duck.ts";
import { DISTRICT_MONTH_RULES, isDistrictSql, monthOfWeekSql, windowOf } from "./rules.ts";

export const FEATURE = "district_month";
export const TABLES = ["district_month", "district_month_summary"];

const schemaFile = new URL("./schema.sql", import.meta.url).pathname;

/**
 * Apply schema.sql when the database doesn't have it yet (no district_month.local_status).
 * The integration step turns schema.sql into a numbered migration; this then does nothing.
 */
export async function applySchema(db: Db): Promise<boolean> {
  const has = await db.count(`
    SELECT count(*) FROM information_schema.columns
    WHERE table_name = 'district_month' AND column_name = 'local_status'`);
  if (has) return false;
  const sql = await Bun.file(schemaFile).text();
  await db.run(sql);
  return true;
}

/** The release's last full year: the latest with outings in the last week of December. */
export async function lastFullYear(db: Db, releaseId: string): Promise<number> {
  const y = await db.value(
    `SELECT max(year) FROM effort_cube WHERE release_id = ${lit(releaseId)} AND week48 = 48`,
  );
  if (y === null || y === undefined)
    throw new Error(`${releaseId} has no full year in effort_cube: build the cube first`);
  return Number(y);
}

export interface DmBuildResult {
  years: [number, number];
  rows: number;
  summaryRows: number;
  districts: number;
  status: Record<string, number>;
}

export interface Hidden {
  /** Hidden in all of India all year. */
  everywhere: string[];
  /** [taxon, month 1-12]: hidden in all of India for at least part of the month. */
  months: [string, number][];
  /** [taxon, state code]: hidden in the state for at least part of the year. */
  byState: [string, string][];
}

const pad = (n: number) => String(n).padStart(2, "0");

/** The months 1-12 a date window ('MM-DD' to 'MM-DD', across the new year when from > to) touches. */
export function monthsTouched(from: string, to: string): number[] {
  const spans: [string, string][] =
    from <= to
      ? [[from, to]]
      : [
          [from, "12-31"],
          ["01-01", to],
        ];
  const out: number[] = [];
  for (let m = 1; m <= 12; m++)
    if (spans.some(([f, t]) => f <= `${pad(m)}-31` && t >= `${pad(m)}-01`)) out.push(m);
  return out;
}

/** Sort eBird's sensitive species rules into what the calendar leaves out. */
export function hiddenStates(sensitive: Map<string, SensitiveRule[]>): Hidden {
  const h: Hidden = { everywhere: [], months: [], byState: [] };
  for (const [taxon, rules] of sensitive) {
    if (rules.some((r) => r.states === "all" && (!r.from || !r.to))) {
      h.everywhere.push(taxon);
      continue;
    }
    const months = new Set<number>();
    const states = new Set<string>();
    for (const r of rules) {
      if (r.states === "all")
        for (const m of monthsTouched(r.from ?? "", r.to ?? "")) months.add(m);
      else for (const st of r.states) states.add(st);
    }
    for (const m of [...months].sort((a, b) => a - b)) h.months.push([taxon, m]);
    for (const st of states) h.byState.push([taxon, st]);
  }
  return h;
}

/** Taxon id → the months eBird hides it in all of India (for the published shares). */
export function hiddenMonthsByTaxon(
  sensitive: Map<string, SensitiveRule[]>,
): Map<string, number[]> {
  const out = new Map<string, number[]>();
  for (const [t, m] of hiddenStates(sensitive).months) out.set(t, [...(out.get(t) ?? []), m]);
  return out;
}

const values = (rows: string[][], cols: string): string =>
  rows.length
    ? `SELECT * FROM (VALUES ${rows.map((r) => `(${r.map(lit).join(", ")})`).join(", ")}) t(${cols})`
    : `SELECT * FROM (VALUES (NULL::TEXT, NULL::TEXT)) t(${cols}) WHERE FALSE`;

/**
 * Replace the release's district calendar and its feature_status rows, in one transaction.
 * `sensitive` maps taxon id to eBird's rules (cube.ts sensitiveOf).
 */
export async function buildDistrictMonth(
  db: Db,
  releaseId: string,
  sensitive: Map<string, SensitiveRule[]>,
  version: string,
  log: (s: string) => void = () => {},
): Promise<DmBuildResult> {
  const R = DISTRICT_MONTH_RULES;
  const rel = lit(releaseId);
  const ver = lit(version);
  const years = windowOf(await lastFullYear(db, releaseId));
  const [y0, y1] = years;
  const span = `${y0}–${y1}`;
  log(`    window ${span}`);

  const hidden = hiddenStates(sensitive);
  await db.run(
    `CREATE OR REPLACE TEMP TABLE dm_hidden AS ${values(hidden.byState, "taxon_id, state")}`,
  );
  await db.run(
    `CREATE OR REPLACE TEMP TABLE dm_hidden_all AS ${values(
      hidden.everywhere.map((t) => [t, ""]),
      "taxon_id, unused",
    )}`,
  );
  await db.run(
    `CREATE OR REPLACE TEMP TABLE dm_hidden_month AS SELECT taxon_id, CAST(month AS SMALLINT) AS month FROM (${values(
      hidden.months.map(([t, m]) => [t, String(m)]),
      "taxon_id, month",
    )})`,
  );
  const movements = await db.rows<{ movement: string | null }>(
    `SELECT DISTINCT movement FROM species_profile WHERE release_id = ${rel}`,
  );
  const cls: [string, DmMovementClass][] = movements.map((m) => [
    m.movement ?? "",
    dmMovementClass(m.movement),
  ]);
  await db.run(`
    CREATE OR REPLACE TEMP TABLE dm_class AS
    SELECT p.taxon_id, p.movement, c.cls
    FROM species_profile p JOIN (${values(cls, "movement, cls")}) c
      ON c.movement = coalesce(p.movement, '')
    WHERE p.release_id = ${rel}`);

  // Counted district-months
  await db.run(`
    CREATE OR REPLACE TEMP TABLE dm_effort AS
    SELECT scope_code, CAST(${monthOfWeekSql("week48")} AS SMALLINT) AS month,
           sum(n_rate)::INTEGER AS n_lists
    FROM effort_cube
    WHERE release_id = ${rel} AND year BETWEEN ${y0} AND ${y1} AND ${isDistrictSql("scope_code")}
    GROUP BY ALL HAVING sum(n_rate) >= ${R.minMonthLists}`);

  // Outings reporting each species by district, month and year, in counted months only
  await db.run(`
    CREATE OR REPLACE TEMP TABLE dm_y AS
    SELECT d.scope_code, d.taxon_id, CAST(${monthOfWeekSql("d.week48")} AS SMALLINT) AS month,
           d.year, sum(d.hits_rate)::INTEGER AS hits
    FROM detect_cube d
    WHERE d.release_id = ${rel} AND d.year BETWEEN ${y0} AND ${y1} AND d.hits_rate > 0
      AND ${isDistrictSql("d.scope_code")}
      AND d.taxon_id IN (SELECT taxon_id FROM species_profile WHERE release_id = ${rel})
      AND d.taxon_id NOT IN (SELECT taxon_id FROM dm_hidden_all)
      AND NOT EXISTS (SELECT 1 FROM dm_hidden h
                      WHERE h.taxon_id = d.taxon_id AND h.state = ${stateOfScopeSql("d.scope_code")})
    GROUP BY ALL`);
  await db.run(
    `DELETE FROM dm_y WHERE EXISTS (SELECT 1 FROM dm_hidden_month h
                                    WHERE h.taxon_id = dm_y.taxon_id AND h.month = dm_y.month)`,
  );
  await db.run(`
    CREATE OR REPLACE TEMP TABLE dm_yc AS
    SELECT y.*, e.n_lists FROM dm_y y JOIN dm_effort e USING (scope_code, month)`);

  // On the calendar: enough outings in enough years
  await db.run(`
    CREATE OR REPLACE TEMP TABLE dm_on AS
    SELECT scope_code, taxon_id FROM dm_yc GROUP BY ALL
    HAVING sum(hits) >= ${R.minSpeciesHits} AND count(DISTINCT year) >= ${R.minSpeciesYears}`);
  await db.run(`
    CREATE OR REPLACE TEMP TABLE dm_cal AS
    SELECT scope_code, taxon_id, month, any_value(n_lists) AS n_lists, sum(hits)::INTEGER AS n_hits
    FROM dm_yc SEMI JOIN dm_on USING (scope_code, taxon_id)
    GROUP BY ALL`);

  await db.run("BEGIN TRANSACTION");
  try {
    for (const t of TABLES) await db.run(`DELETE FROM ${t} WHERE release_id = ${rel}`);
    await db.run(
      `DELETE FROM feature_status WHERE release_id = ${rel} AND feature = ${lit(FEATURE)}`,
    );

    await db.run(`
      INSERT INTO district_month (release_id, scope_code, taxon_id, month, n_lists, n_hits, freq,
        best_month, model_version, status, local_status)
      WITH peak AS (
        SELECT scope_code, taxon_id,
               max(n_hits / n_lists) FILTER (WHERE n_hits >= ${R.bestMinHits}) AS peak,
               max(n_hits / n_lists) AS top
        FROM dm_cal GROUP BY ALL),
      near AS (
        SELECT c.scope_code, c.taxon_id,
               count(*) FILTER (c.n_hits / c.n_lists >= ${R.residentShareOfPeak} * coalesce(p.peak, p.top)) AS months
        FROM dm_cal c JOIN peak p USING (scope_code, taxon_id) GROUP BY ALL),
      counted AS (SELECT scope_code, count(*) AS n FROM dm_effort GROUP BY ALL)
      SELECT ${rel}, c.scope_code, c.taxon_id, c.month, c.n_lists, c.n_hits, c.n_hits / c.n_lists,
             coalesce(c.n_hits >= ${R.bestMinHits}
                      AND c.n_hits / c.n_lists >= ${R.bestShareOfPeak} * p.peak, FALSE),
             ${ver},
             CASE WHEN c.n_lists >= ${R.okMonthLists} THEN 'ok' ELSE 'limited' END,
             CASE
               WHEN m.cls <> 'mixed' THEN m.cls
               WHEN k.n >= ${R.residentMinMonths}
                 THEN CASE WHEN nr.months / k.n >= ${R.residentMonthShare} THEN 'resident' ELSE 'visitor' END
               WHEN m.movement LIKE 'resident%' THEN 'resident'
               ELSE 'visitor'
             END
      FROM dm_cal c
      JOIN peak p USING (scope_code, taxon_id)
      JOIN near nr USING (scope_code, taxon_id)
      JOIN counted k USING (scope_code)
      JOIN dm_class m USING (taxon_id)
      ORDER BY c.scope_code, c.taxon_id, c.month`);

    await db.run(`
      INSERT INTO district_month_summary (release_id, scope_code, month, n_lists, n_species,
        n_resident, n_visitor, visitor_share, model_version, status)
      SELECT ${rel}, e.scope_code, e.month, e.n_lists,
             count(r.taxon_id)::INTEGER,
             count(r.taxon_id) FILTER (r.local_status = 'resident')::INTEGER,
             count(r.taxon_id) FILTER (r.local_status = 'visitor')::INTEGER,
             CASE WHEN count(r.taxon_id) > 0
                  THEN count(r.taxon_id) FILTER (r.local_status = 'visitor') / count(r.taxon_id) END,
             ${ver},
             CASE WHEN e.n_lists >= ${R.okMonthLists} THEN 'ok' ELSE 'limited' END
      FROM dm_effort e
      LEFT JOIN district_month r
        ON r.release_id = ${rel} AND r.scope_code = e.scope_code AND r.month = e.month
      WHERE e.scope_code IN (SELECT scope_code FROM dm_on)
      GROUP BY e.scope_code, e.month, e.n_lists
      ORDER BY e.scope_code, e.month`);

    await db.run(`
      INSERT INTO feature_status (release_id, feature, taxon_id, status, reason, model_version)
      WITH r AS (
        SELECT taxon_id, count(DISTINCT scope_code) AS n_d,
               count(*) FILTER (status = 'ok') AS n_ok
        FROM district_month WHERE release_id = ${rel} GROUP BY ALL),
      w AS (SELECT taxon_id, sum(hits) AS hits FROM dm_y GROUP BY ALL),
      hm AS (SELECT taxon_id, string_agg(left(monthname(make_date(2000, month, 1)), 3), ', ' ORDER BY month) AS months
             FROM dm_hidden_month GROUP BY ALL)
      SELECT ${rel}, ${lit(FEATURE)}, p.taxon_id,
             CASE
               WHEN p.taxon_id IN (SELECT taxon_id FROM dm_hidden_all) THEN 'not_applicable'
               WHEN r.n_ok > 0 AND hm.months IS NULL THEN 'ok'
               WHEN r.n_d > 0 THEN 'limited'
               ELSE 'too_few'
             END,
             CASE
               WHEN p.taxon_id IN (SELECT taxon_id FROM dm_hidden_all)
                 THEN 'hidden in all of India by eBird''s sensitive species rules'
               WHEN r.n_d > 0 AND hm.months IS NOT NULL
                 THEN 'eBird hides it in all of India in ' || hm.months || '; those months are left out'
               WHEN r.n_ok > 0 THEN NULL
               WHEN r.n_d > 0 THEN 'on ' || r.n_d || ' district calendar' || CASE WHEN r.n_d > 1 THEN 's' ELSE '' END
                 || ', only in months with fewer than ${R.okMonthLists} outings'
               WHEN p.data_tier = 'none' THEN 'no eBird records since 2000'
               WHEN coalesce(w.hits, 0) = 0 THEN 'no complete checklists from a district report it in ${span}'
               ELSE w.hits || ' complete checklist' || CASE WHEN w.hits > 1 THEN 's' ELSE '' END
                 || ' in ${span}; no district has ${R.minSpeciesHits} in ${R.minSpeciesYears} different years'
             END,
             ${ver}
      FROM species_profile p LEFT JOIN r USING (taxon_id) LEFT JOIN w USING (taxon_id)
        LEFT JOIN hm USING (taxon_id)
      WHERE p.release_id = ${rel}`);
    await db.run("COMMIT");
  } catch (e) {
    await db.run("ROLLBACK");
    throw e;
  }
  for (const t of [
    "dm_hidden",
    "dm_hidden_all",
    "dm_hidden_month",
    "dm_class",
    "dm_effort",
    "dm_y",
    "dm_yc",
    "dm_on",
    "dm_cal",
  ])
    await db.run(`DROP TABLE IF EXISTS ${t}`);

  const [c] = await db.rows<{ rows: number; summary: number; districts: number }>(`
    SELECT (SELECT count(*) FROM district_month WHERE release_id = ${rel})::INTEGER AS rows,
           (SELECT count(*) FROM district_month_summary WHERE release_id = ${rel})::INTEGER AS summary,
           (SELECT count(DISTINCT scope_code) FROM district_month_summary
             WHERE release_id = ${rel})::INTEGER AS districts`);
  const status = Object.fromEntries(
    (
      await db.rows<{ status: string; n: number }>(`
        SELECT status, count(*)::INTEGER AS n FROM feature_status
        WHERE release_id = ${rel} AND feature = ${lit(FEATURE)} GROUP BY ALL ORDER BY 1`)
    ).map((r) => [r.status, r.n]),
  );
  return {
    years,
    rows: c?.rows ?? 0,
    summaryRows: c?.summary ?? 0,
    districts: c?.districts ?? 0,
    status,
  };
}
