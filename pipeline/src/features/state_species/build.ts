/**
 * State status: for every active species, how it occurs in each state where it has a record
 * since 2000 (regular, irregular, vagrant, historical, uncertain), read from effort_cube,
 * detect_cube and species_profile only. The words come from classifyState
 * (shared/src/state_species.ts), the one place the thresholds are applied.
 *
 *   state_species   one row per species and state with a record: the word and what it was read
 *                   from; status 'ok', or 'limited' when the word rests on thin coverage
 *   feature_status  one row per active species: ok (some state judged firmly), limited (only
 *                   thinly watched states), too_few (no record with a place since 2000),
 *                   not_applicable (a sensitive species whose records the cube withholds)
 *
 * Outings are the cube's: shared copies once, sensitive species already masked. A state is the
 * scope code's first two parts ('IN-KL-TV' → 'IN-KL').
 */

import { classifyState, type StateStats } from "../../../../shared/src/state_species.ts";
import { stateOfScopeSql } from "../../cube/rules.ts";
import { type Db, lit } from "../../db/duck.ts";
import { sensitiveOf } from "../cube.ts";
import type { FeatureContext } from "../feature.ts";
import { RULES, type Rules, recentWindow, STATE_SPECIES_FEATURE } from "./rules.ts";

/** One species in one state, as read from the cube. */
export interface StateRow extends StateStats {
  taxonId: string;
  state: string;
  nRecords: number;
  /** Outings in the state since fromYear, the records' denominator. */
  nLists: number;
  firstYear: number;
}

/** The release's recent window, from the effort cube's newest year and week. */
export async function releaseWindow(
  db: Db,
  releaseId: string,
  r: Rules = RULES,
): Promise<{ from: number; to: number }> {
  const [m] = await db.rows<{ y: number | null; w: number | null }>(`
    SELECT max(year) AS y, max(week48) FILTER (year = (SELECT max(year) FROM effort_cube
             WHERE release_id = ${lit(releaseId)})) AS w
    FROM effort_cube WHERE release_id = ${lit(releaseId)}`);
  if (!m || m.y === null || m.w === null) throw new Error(`${releaseId} has no effort_cube rows`);
  return recentWindow(Number(m.y), Number(m.w), r);
}

/** Per species and state: the numbers the words are read from. */
export async function readStats(
  db: Db,
  releaseId: string,
  win: { from: number; to: number },
  r: Rules = RULES,
): Promise<StateRow[]> {
  const rel = lit(releaseId);
  const inWin = (y: string) => `${y} BETWEEN ${win.from} AND ${win.to}`;
  const rows = await db.rows<{
    taxon_id: string;
    state: string;
    n_records: number | string;
    n_lists: number | string;
    first_year: number;
    last_year: number;
    years_total: number | string;
    years_recorded: number | string;
    years_watched: number | string;
    rec_unwatched: number | string;
    freq: number | null;
  }>(`
    WITH se AS (
      SELECT ${stateOfScopeSql("scope_code")} AS state, year,
             sum(n_all)::BIGINT AS n_all, sum(n_rate)::BIGINT AS n_rate
      FROM effort_cube WHERE release_id = ${rel} AND year >= ${r.fromYear}
      GROUP BY ALL),
    sw AS (
      SELECT state, sum(n_all)::BIGINT AS n_lists,
             count(*) FILTER (${inWin("year")} AND n_all >= ${r.minYearOutings}) AS years_watched,
             sum(n_rate) FILTER (${inWin("year")}) AS n_rate_w
      FROM se GROUP BY state),
    sy AS (
      SELECT d.taxon_id, ${stateOfScopeSql("d.scope_code")} AS state, d.year,
             sum(d.hits_all)::BIGINT AS h_all, sum(d.hits_rate)::BIGINT AS h_rate
      FROM detect_cube d
      WHERE d.release_id = ${rel} AND d.year >= ${r.fromYear}
        AND d.taxon_id IN (SELECT taxon_id FROM species_profile WHERE release_id = ${rel})
      GROUP BY ALL)
    SELECT sy.taxon_id, sy.state, sum(sy.h_all) AS n_records, any_value(sw.n_lists) AS n_lists,
           min(sy.year) AS first_year, max(sy.year) AS last_year, count(*) AS years_total,
           count(*) FILTER (${inWin("sy.year")}) AS years_recorded,
           any_value(sw.years_watched) AS years_watched,
           count(*) FILTER (${inWin("sy.year")} AND se.n_all < ${r.minYearOutings}) AS rec_unwatched,
           sum(sy.h_rate) FILTER (${inWin("sy.year")}) / nullif(any_value(sw.n_rate_w), 0) AS freq
    FROM sy JOIN se USING (state, year) JOIN sw USING (state)
    GROUP BY sy.taxon_id, sy.state
    ORDER BY sy.taxon_id, sy.state`);
  return rows.map((x) => {
    const yearsWatched = Number(x.years_watched);
    return {
      taxonId: x.taxon_id,
      state: x.state,
      nRecords: Number(x.n_records),
      nLists: Number(x.n_lists),
      firstYear: Number(x.first_year),
      lastYear: Number(x.last_year),
      yearsTotal: Number(x.years_total),
      yearsRecorded: Number(x.years_recorded),
      yearsWatched,
      yearsJudged: yearsWatched + Number(x.rec_unwatched),
      freq: x.freq === null ? null : Number(x.freq),
    };
  });
}

const num = (v: number | null): string => (v === null || !Number.isFinite(v) ? "NULL" : String(v));

/**
 * Replace the release's state_species rows and state_species statuses. Returns the
 * state_species rows written.
 */
export async function buildStateSpecies(
  db: Db,
  releaseId: string,
  version: string,
  o: {
    rules?: Rules;
    /** Sensitive species (content/ebird/sensitive.json): with no record left, not_applicable. */
    sensitive?: ReadonlySet<string>;
    log?: (s: string) => void;
  } = {},
): Promise<number> {
  const r = o.rules ?? RULES;
  const log = o.log ?? (() => {});
  const rel = lit(releaseId);
  const hidden = [...(o.sensitive ?? [])].map(lit).join(", ") || "NULL";
  const win = await releaseWindow(db, releaseId, r);
  const stats = await readStats(db, releaseId, win, r);
  log(`    window ${win.from}-${win.to}; ${stats.length} species-state pairs`);

  await db.run("BEGIN TRANSACTION");
  try {
    await db.run(`DELETE FROM state_species WHERE release_id = ${rel}`);
    await db.run(
      `DELETE FROM feature_status WHERE release_id = ${rel} AND feature = ${lit(STATE_SPECIES_FEATURE)}`,
    );
    const v = lit(version);
    for (let i = 0; i < stats.length; i += 2000) {
      const values = stats.slice(i, i + 2000).map((s) => {
        const w = classifyState(s, win.from, r);
        return `(${rel}, ${lit(s.taxonId)}, ${lit(s.state)}, ${lit(w.occurrence)}, ${s.nRecords},
          ${s.nLists}, ${s.firstYear}, ${s.lastYear}, ${v}, ${lit(w.limited ? "limited" : "ok")},
          ${win.from}, ${win.to}, ${s.yearsTotal}, ${s.yearsRecorded}, ${s.yearsJudged}, ${num(s.freq)})`;
      });
      await db.run(`
        INSERT INTO state_species (release_id, taxon_id, scope_code, occurrence, n_records,
          n_lists, first_year, last_year, model_version, status, year_from, year_to,
          years_total, years_recorded, years_judged, freq)
        VALUES ${values.join(",\n")}`);
    }
    // A status for every active species, rows or not
    await db.run(`
      INSERT INTO feature_status (release_id, feature, taxon_id, status, reason, model_version)
      SELECT ${rel}, ${lit(STATE_SPECIES_FEATURE)}, p.taxon_id,
             CASE WHEN s.n_ok > 0 THEN 'ok' WHEN s.n > 0 THEN 'limited'
                  WHEN p.n_records = 0 AND p.taxon_id IN (${hidden}) THEN 'not_applicable'
                  ELSE 'too_few' END,
             CASE WHEN s.n_ok > 0 THEN NULL
                  WHEN s.n > 0 THEN s.n || ' state' || CASE WHEN s.n = 1 THEN '' ELSE 's' END
                    || ' with records, all too thinly watched to judge'
                  WHEN p.n_records = 0 AND p.taxon_id IN (${hidden})
                    THEN 'sensitive species: its eBird records are withheld'
                  WHEN p.n_records = 0 THEN 'no eBird records since ' || ${r.fromYear}
                  ELSE 'no records with a place and date since ' || ${r.fromYear} END,
             ${v}
      FROM species_profile p
      LEFT JOIN (SELECT taxon_id, count(*) AS n, count(*) FILTER (status = 'ok') AS n_ok
                 FROM state_species WHERE release_id = ${rel} GROUP BY taxon_id) s USING (taxon_id)
      WHERE p.release_id = ${rel}`);
    await db.run("COMMIT");
  } catch (e) {
    await db.run("ROLLBACK");
    throw e;
  }
  return db.count(`SELECT count(*) FROM state_species WHERE release_id = ${rel}`);
}

export const build = async (ctx: FeatureContext, version: string): Promise<number> =>
  buildStateSpecies(ctx.db, ctx.releaseId, version, {
    sensitive: new Set((await sensitiveOf(ctx)).keys()),
    log: ctx.log,
  });
