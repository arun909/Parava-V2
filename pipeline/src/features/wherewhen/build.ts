/**
 * "Where and when" on the cube (docs/Parava — eBird data plan.md, Phase 5). Reads only
 * effort_cube, detect_cube and species_profile, and fills for one release (old rows replaced):
 *
 *   region_week     per species, state (and 'IN' for all of India) and week48: rate-usable
 *                   outings, those reporting the species, the share and its 95% interval
 *   cell_week       the same per 25 km cell and week48
 *   feature_status  'wherewhen' for every active species (rules.ts says which status)
 *
 * The window is the last 10 full years (rules.ts). Both tables hold only weeks where the
 * species was reported, for species whose status is 'ok' or 'limited'; the denominators of the
 * other weeks are the effort, read from effort_cube at publish time.
 *
 * Which outings count is the cube's: rate-usable (RATE_RULE, ebd_checklist.rate_ok), copies of a
 * shared outing once, approved records only. Sensitive species are masked in detect_cube; here
 * their hidden places and weeks are also left out of their own denominators (hiddenRows), so
 * their shares stay honest. The mask is applied by week48; every rule in sensitive.json starts
 * and ends on a month boundary, so that is exactly the cube's day-level mask (check.ts holds
 * new rules to it).
 */
import { createHash } from "node:crypto";
import { type SensitiveRule, weeksInDates } from "@parava/shared";
import { stateOfScopeSql } from "../../cube/rules.ts";
import { type Db, lit } from "../../db/duck.ts";
import { WHEREWHEN_RULES, WHEREWHEN_VERSION, wilsonSql, windowYears } from "./rules.ts";

export const FEATURE = "wherewhen";

/** Sensitive species rules by taxon id (cube.ts's sensitiveOf). */
export type SensitiveByTaxon = Map<string, SensitiveRule[]>;

/** The release's window of full years, from the last week in its effort_cube. */
export async function releaseYears(db: Db, releaseId: string): Promise<[number, number]> {
  const [r] = await db.rows<{ y: number | null; w: number | null }>(`
    SELECT max(year)::INTEGER AS y,
           max(week48) FILTER (year = (SELECT max(year) FROM effort_cube
                                       WHERE release_id = ${lit(releaseId)}))::INTEGER AS w
    FROM effort_cube WHERE release_id = ${lit(releaseId)}`);
  if (!r || r.y === null || r.w === null) throw new Error(`${releaseId} has no effort_cube rows`);
  return windowYears(r.y, r.w);
}

/** One (taxon, state or '*' for all of India, week) where eBird hides the species. */
export type HiddenRow = [string, string, number];

/** The places and weeks each sensitive species is hidden, by week48. */
export function hiddenRows(sensitive: SensitiveByTaxon): HiddenRow[] {
  const out: HiddenRow[] = [];
  const all = Array.from({ length: 48 }, (_, i) => i + 1);
  for (const [taxon, rules] of sensitive)
    for (const r of rules) {
      const weeks = r.from && r.to ? weeksInDates(r) : all;
      const states = r.states === "all" ? ["*"] : r.states;
      for (const s of states) for (const w of weeks) out.push([taxon, s, w]);
    }
  return out;
}

/** Hidden in all of India all year: nothing can be shown. */
export const hiddenEverywhere = (rules: SensitiveRule[]): boolean =>
  rules.some((r) => r.states === "all" && !(r.from && r.to));

/**
 * Temp tables for one release and window: ww_eff (state, cell, week, n: rate-usable outings),
 * ww_hide (the hidden places and weeks) and ww_seff (each sensitive species' own effort, the
 * hidden rows left out).
 */
export async function stageEffort(
  db: Db,
  releaseId: string,
  years: [number, number],
  sensitive: SensitiveByTaxon,
): Promise<void> {
  await db.run(`
    CREATE OR REPLACE TEMP TABLE ww_eff AS
    SELECT ${stateOfScopeSql("scope_code")} AS state, cell25 AS cell, week48 AS week,
           sum(n_rate)::INTEGER AS n
    FROM effort_cube
    WHERE release_id = ${lit(releaseId)} AND year BETWEEN ${years[0]} AND ${years[1]} AND n_rate > 0
    GROUP BY ALL`);
  await db.run("CREATE OR REPLACE TEMP TABLE ww_hide (taxon_id TEXT, state TEXT, week SMALLINT)");
  const rows = hiddenRows(sensitive);
  for (let i = 0; i < rows.length; i += 500) {
    const chunk = rows.slice(i, i + 500);
    await db.run(
      `INSERT INTO ww_hide VALUES ${chunk.map(([t, s, w]) => `(${lit(t)}, ${lit(s)}, ${w})`).join(", ")}`,
    );
  }
  await db.run(`
    CREATE OR REPLACE TEMP TABLE ww_seff AS
    SELECT t.taxon_id, e.state, e.cell, e.week, e.n
    FROM (SELECT DISTINCT taxon_id FROM ww_hide) t CROSS JOIN ww_eff e
    WHERE NOT EXISTS (SELECT 1 FROM ww_hide h WHERE h.taxon_id = t.taxon_id AND h.week = e.week
                        AND (h.state = '*' OR h.state = e.state))`);
}

/**
 * The status of every species in species_profile, as temp table ww_status (taxon_id, total,
 * status, reason). Needs stageEffort first (ww_hide).
 */
export async function stageStatus(
  db: Db,
  releaseId: string,
  years: [number, number],
  sensitive: SensitiveByTaxon,
): Promise<void> {
  const rel = lit(releaseId);
  const everywhere = [...sensitive].filter(([, r]) => hiddenEverywhere(r)).map(([t]) => lit(t));
  const span = `${years[0]}–${years[1]}`;
  const ok = WHEREWHEN_RULES.okLists;
  await db.run(`
    CREATE OR REPLACE TEMP TABLE ww_status AS
    WITH tot AS (
      SELECT taxon_id, sum(hits_rate)::INTEGER AS total FROM detect_cube
      WHERE release_id = ${rel} AND year BETWEEN ${years[0]} AND ${years[1]} AND hits_rate > 0
      GROUP BY taxon_id)
    SELECT p.taxon_id, coalesce(t.total, 0) AS total,
      CASE WHEN p.taxon_id IN (${everywhere.join(", ") || "NULL"}) THEN 'not_applicable'
           WHEN coalesce(t.total, 0) >= ${ok} THEN 'ok'
           WHEN coalesce(t.total, 0) > 0 THEN 'limited'
           ELSE 'too_few' END AS status,
      CASE WHEN p.taxon_id IN (${everywhere.join(", ") || "NULL"})
             THEN 'eBird hides its records in all of India'
           WHEN coalesce(t.total, 0) >= ${ok} THEN NULL
           WHEN coalesce(t.total, 0) > 0
             THEN t.total || CASE WHEN t.total = 1 THEN ' complete checklist in ${span} reports'
                                  ELSE ' complete checklists in ${span} report' END
                  || ' it; ${ok} needed for a map'
           WHEN p.data_tier = 'none' THEN 'no eBird record since 2000'
           ELSE 'no complete checklist in ${span} reports it (' || p.n_records || ' records in all)'
      END AS reason
    FROM species_profile p LEFT JOIN tot t USING (taxon_id)
    WHERE p.release_id = ${rel}`);
}

/** SQL: the species' denominator, its own when it is sensitive. */
const den = (shared: string, own: string, taxon: string) =>
  `CASE WHEN ${taxon} IN (SELECT taxon_id FROM ww_hide) THEN ${own} ELSE ${shared} END`;

/** Fill cell_week and region_week from the staged tables; returns the rows written. */
export async function writeResults(
  db: Db,
  releaseId: string,
  years: [number, number],
  version = WHEREWHEN_VERSION,
): Promise<number> {
  const rel = lit(releaseId);
  const inYears = `d.release_id = ${rel} AND d.year BETWEEN ${years[0]} AND ${years[1]} AND d.hits_rate > 0`;
  const shown = "s.status IN ('ok', 'limited')";
  const [clo, chi] = wilsonSql("x.h", "x.n");
  await db.run(`
    INSERT INTO cell_week (release_id, taxon_id, cell25, week48, n_lists, n_hits, freq, freq_lo,
      freq_hi, model_version, status)
    SELECT ${rel}, x.taxon_id, x.cell, x.week, x.n, x.h, x.h::DOUBLE / x.n, ${clo}, ${chi},
           ${lit(version)}, x.status
    FROM (
      SELECT d.taxon_id, d.cell, d.week, d.h, s.status,
             ${den("e.n", "coalesce(se.n, 0)", "d.taxon_id")}::INTEGER AS n
      FROM (SELECT d.taxon_id, d.cell25 AS cell, d.week48 AS week, sum(d.hits_rate)::INTEGER AS h
            FROM detect_cube d WHERE ${inYears} GROUP BY ALL) d
      JOIN ww_status s ON s.taxon_id = d.taxon_id AND ${shown}
      LEFT JOIN (SELECT cell, week, sum(n) AS n FROM ww_eff GROUP BY ALL) e
        ON e.cell = d.cell AND e.week = d.week
      LEFT JOIN (SELECT taxon_id, cell, week, sum(n) AS n FROM ww_seff GROUP BY ALL) se
        ON se.taxon_id = d.taxon_id AND se.cell = d.cell AND se.week = d.week) x
    ORDER BY x.taxon_id, x.cell, x.week`);
  const india = lit(WHEREWHEN_RULES.indiaScope);
  await db.run(`
    INSERT INTO region_week (release_id, taxon_id, scope_code, week48, n_years, n_lists, n_hits,
      freq, freq_lo, freq_hi, model_version, status)
    SELECT ${rel}, x.taxon_id, x.scope, x.week, x.ny, x.n, x.h, x.h::DOUBLE / x.n, ${clo}, ${chi},
           ${lit(version)}, x.status
    FROM (
      SELECT d.taxon_id, d.scope, d.week, d.h, d.ny, s.status,
             ${den("e.n", "coalesce(se.n, 0)", "d.taxon_id")}::INTEGER AS n
      FROM (SELECT d.taxon_id, ${stateOfScopeSql("d.scope_code")} AS scope, d.week48 AS week,
                   sum(d.hits_rate)::INTEGER AS h, count(DISTINCT d.year)::SMALLINT AS ny
            FROM detect_cube d WHERE ${inYears} GROUP BY ALL
            UNION ALL
            SELECT d.taxon_id, ${india}, d.week48, sum(d.hits_rate)::INTEGER,
                   count(DISTINCT d.year)::SMALLINT
            FROM detect_cube d WHERE ${inYears} GROUP BY d.taxon_id, d.week48) d
      JOIN ww_status s ON s.taxon_id = d.taxon_id AND ${shown}
      LEFT JOIN (SELECT state AS scope, week, sum(n) AS n FROM ww_eff GROUP BY ALL
                 UNION ALL SELECT ${india}, week, sum(n) FROM ww_eff GROUP BY week) e
        ON e.scope = d.scope AND e.week = d.week
      LEFT JOIN (SELECT taxon_id, state AS scope, week, sum(n) AS n FROM ww_seff GROUP BY ALL
                 UNION ALL SELECT taxon_id, ${india}, week, sum(n) FROM ww_seff GROUP BY ALL) se
        ON se.taxon_id = d.taxon_id AND se.scope = d.scope AND se.week = d.week) x
    ORDER BY x.taxon_id, x.scope, x.week`);
  return db.count(`
    SELECT (SELECT count(*) FROM cell_week WHERE release_id = ${rel})
         + (SELECT count(*) FROM region_week WHERE release_id = ${rel})`);
}

async function inTransaction<T>(db: Db, fn: () => Promise<T>): Promise<T> {
  await db.run("BEGIN TRANSACTION");
  try {
    const r = await fn();
    await db.run("COMMIT");
    return r;
  } catch (e) {
    await db.run("ROLLBACK");
    throw e;
  }
}

export interface BuildResult {
  years: [number, number];
  rows: number;
  statuses: Record<string, number>;
}

/**
 * Build the release's region_week, cell_week and 'wherewhen' feature_status rows, replacing the
 * old ones. The old rows are deleted and committed first, then the new ones written in a second
 * transaction (DuckDB re-inserting deleted primary keys in one transaction is slow; see
 * cube/build.ts buildCube).
 */
export async function buildWherewhen(
  db: Db,
  releaseId: string,
  sensitive: SensitiveByTaxon,
  version = WHEREWHEN_VERSION,
): Promise<BuildResult> {
  const rel = lit(releaseId);
  const years = await releaseYears(db, releaseId);
  await inTransaction(db, async () => {
    await db.run(`DELETE FROM cell_week WHERE release_id = ${rel}`);
    await db.run(`DELETE FROM region_week WHERE release_id = ${rel}`);
    await db.run(
      `DELETE FROM feature_status WHERE release_id = ${rel} AND feature = ${lit(FEATURE)}`,
    );
  });
  return inTransaction(db, async () => {
    await stageEffort(db, releaseId, years, sensitive);
    await stageStatus(db, releaseId, years, sensitive);
    await db.run(`
      INSERT INTO feature_status (release_id, feature, taxon_id, status, reason, model_version)
      SELECT ${rel}, ${lit(FEATURE)}, taxon_id, status, reason, ${lit(version)} FROM ww_status
      ORDER BY taxon_id`);
    const rows = await writeResults(db, releaseId, years, version);
    const statuses = Object.fromEntries(
      (
        await db.rows<{ status: string; n: number }>(
          "SELECT status, count(*)::INTEGER AS n FROM ww_status GROUP BY status ORDER BY status",
        )
      ).map((r) => [r.status, r.n]),
    );
    for (const t of ["ww_eff", "ww_seff", "ww_status"]) await db.run(`DROP TABLE ${t}`);
    return { years, rows, statuses };
  });
}

/** What the build reads besides the cube and profile: the sensitive species' rules. */
export function sensitiveFingerprint(sensitive: SensitiveByTaxon): string {
  const s = [...sensitive].sort(([a], [b]) => (a < b ? -1 : 1));
  return createHash("sha256").update(JSON.stringify(s)).digest("hex").slice(0, 16);
}
