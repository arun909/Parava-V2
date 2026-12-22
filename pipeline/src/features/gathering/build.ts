/**
 * Gatherings (docs/Parava — eBird data plan.md, "Features"): for every flocking species with
 * numeric counts, from the L2 cube only (detect_cube, effort_cube, species_profile):
 *
 *   max_count  the largest counts, at most one per district and year, with where and when
 *   place      districts where big flocks turn up year after year, and their usual week
 *   week       the weeks big flocks are most often reported, per 1,000 outings that week
 *   hotspot    25 km cells where sightings bunch into a short window: passage stops
 *
 * Writes the release's rows of gathering (ok and limited species only) and a feature_status row
 * for every species in species_profile:
 *   too_few         no records, or fewer than rules.minCounted counted place-weeks
 *   not_applicable  counts, but too few flocks to call it a flocking species
 *   limited         a flocking species whose big flocks haven't recurred in any district
 *   ok              at least one place where big flocks recur
 *
 * detect_cube has already collapsed shared copies (one outing, its largest copy's count) and
 * masked sensitive species, and holds no observer or checklist ids, so nothing here can leak
 * either. Raw eBird records are never read or written.
 */
import { type Db, lit } from "../../db/duck.ts";
import { GATHERING_RULES, GATHERING_VERSION, type GatheringRules } from "./rules.ts";

export const FEATURE_NAME = "gathering";

export interface GatheringOptions {
  rules?: GatheringRules;
  version?: string;
  /** Species whose records eBird hides everywhere (sensitive.json): their too_few says so. */
  hidden?: ReadonlySet<string>;
  log?: (s: string) => void;
}

export interface GatheringBuild {
  rows: number;
  status: Record<string, number>;
}

const secs = (t0: number) => `${Math.round((performance.now() - t0) / 100) / 10} s`;

/** Replace the release's gathering and feature_status('gathering') rows. */
export async function buildGathering(
  db: Db,
  releaseId: string,
  o: GatheringOptions = {},
): Promise<GatheringBuild> {
  const r = o.rules ?? GATHERING_RULES;
  const h = r.hotspot;
  const ver = lit(o.version ?? GATHERING_VERSION);
  const log = o.log ?? (() => {});
  const rel = lit(releaseId);
  const from = Number(r.fromYear);
  const hidden = [...(o.hidden ?? [])].map(lit);
  const isHidden = hidden.length ? `s.taxon_id IN (${hidden.join(", ")})` : "FALSE";
  const flocking = `n_counted >= ${r.minCounted} AND n_flock >= ${r.minFlockRows}
    AND n_flock >= ${r.minFlockShare} * n_counted`;
  const skip = h.skipMovement.map(lit).join(", ") || "NULL";
  let t0 = performance.now();

  // Per species: counted place-weeks, flocks, largest count and the big-flock bar
  await db.run(`
    CREATE OR REPLACE TEMP TABLE g_species AS
    SELECT p.taxon_id, p.data_tier, p.n_records, p.movement,
           count(d.max_count)::INTEGER AS n_counted,
           max(d.max_count) AS top,
           count(*) FILTER (d.max_count >= ${r.flockSize})::INTEGER AS n_flock,
           greatest(${r.flockSize}, coalesce(quantile_disc(d.max_count, ${r.bigQuantile}), 0))::INTEGER AS big
    FROM species_profile p
    LEFT JOIN detect_cube d ON d.release_id = ${rel} AND d.taxon_id = p.taxon_id
      AND d.max_count IS NOT NULL AND d.year >= ${from}
    WHERE p.release_id = ${rel}
    GROUP BY p.taxon_id, p.data_tier, p.n_records, p.movement`);
  await db.run(`
    CREATE OR REPLACE TEMP TABLE g_flock AS
    SELECT taxon_id, big, movement FROM g_species
    WHERE ${flocking}`);
  log(`    species: ${await db.count("SELECT count(*) FROM g_flock")} flocking [${secs(t0)}]`);
  t0 = performance.now();

  // Largest counts: the biggest per district and year, its cell and week (earliest on a tie)
  await db.run(`
    CREATE OR REPLACE TEMP TABLE g_max AS
    SELECT * FROM (
      SELECT *, row_number() OVER (PARTITION BY taxon_id
                                   ORDER BY how_many DESC, year DESC, scope_code) AS rank
      FROM (
        SELECT d.taxon_id, d.scope_code, d.year, max(d.max_count) AS how_many,
               first(d.cell25 ORDER BY d.max_count DESC, d.week48, d.cell25) AS cell25,
               first(d.week48 ORDER BY d.max_count DESC, d.week48, d.cell25) AS week48
        FROM detect_cube d JOIN g_flock f ON f.taxon_id = d.taxon_id
        WHERE d.release_id = ${rel} AND d.max_count IS NOT NULL AND d.year >= ${from}
        GROUP BY d.taxon_id, d.scope_code, d.year))
    WHERE rank <= ${r.maxRanks}`);

  // Big flocks: place-weeks at or above the species' bar
  await db.run(`
    CREATE OR REPLACE TEMP TABLE g_big AS
    SELECT d.taxon_id, d.scope_code, d.cell25, d.year, d.week48, d.max_count, f.big
    FROM detect_cube d JOIN g_flock f ON f.taxon_id = d.taxon_id AND d.max_count >= f.big
    WHERE d.release_id = ${rel} AND d.year >= ${from}`);
  await db.run(`
    CREATE OR REPLACE TEMP TABLE g_place AS
    WITH wk AS (
      SELECT taxon_id, scope_code, week48, count(*) AS n FROM g_big GROUP BY ALL),
    usual AS (
      SELECT taxon_id, scope_code, first(week48 ORDER BY n DESC, week48) AS week48
      FROM wk GROUP BY ALL),
    p AS (
      SELECT taxon_id, scope_code, any_value(big) AS big,
             count(DISTINCT year)::INTEGER AS n_years, count(*)::INTEGER AS n_hits,
             max(max_count) AS how_many, max(year) AS year,
             first(cell25 ORDER BY max_count DESC, year DESC, week48, cell25) AS cell25
      FROM g_big GROUP BY ALL HAVING count(DISTINCT year) >= ${r.placeMinYears})
    SELECT * FROM (
      SELECT p.*, u.week48,
             row_number() OVER (PARTITION BY p.taxon_id
                                ORDER BY p.n_years DESC, p.how_many DESC, p.scope_code) AS rank
      FROM p JOIN usual u USING (taxon_id, scope_code))
    WHERE rank <= ${r.placeRanks}`);
  await db.run(`
    CREATE OR REPLACE TEMP TABLE g_effw AS
    SELECT week48, sum(n_all)::BIGINT AS n FROM effort_cube
    WHERE release_id = ${rel} AND year >= ${from} GROUP BY week48`);
  await db.run(`
    CREATE OR REPLACE TEMP TABLE g_week AS
    SELECT * FROM (
      SELECT *, row_number() OVER (PARTITION BY taxon_id ORDER BY share DESC, week48) AS rank
      FROM (
        SELECT b.taxon_id, b.week48, any_value(b.big) AS big,
               count(DISTINCT b.year)::INTEGER AS n_years, count(*)::INTEGER AS n_hits,
               max(b.max_count) AS how_many, 1000.0 * count(*) / any_value(e.n) AS share
        FROM g_big b JOIN g_effw e USING (week48)
        GROUP BY b.taxon_id, b.week48
        HAVING count(DISTINCT b.year) >= ${r.weekMinYears}))
    WHERE rank <= ${r.weekRanks}`);
  log(`    largest counts, places and weeks [${secs(t0)}]`);
  t0 = performance.now();

  // Hotspots: per cell, the window of h.weeks weeks (wrapping the year) with the most sightings
  await db.run(`
    CREATE OR REPLACE TEMP TABLE g_cw AS
    SELECT d.taxon_id, d.cell25, d.week48, sum(d.hits_all)::INTEGER AS hits, max(d.max_count) AS mc
    FROM detect_cube d JOIN g_flock f ON f.taxon_id = d.taxon_id
      AND coalesce(f.movement, '') NOT IN (${skip})
    WHERE d.release_id = ${rel} AND d.year >= ${from}
    GROUP BY ALL`);
  await db.run(`
    CREATE OR REPLACE TEMP TABLE g_cell AS
    SELECT taxon_id, cell25, sum(hits)::INTEGER AS total FROM g_cw
    GROUP BY ALL HAVING sum(hits) >= ${h.minCellHits}`);
  await db.run(`
    CREATE OR REPLACE TEMP TABLE g_ew AS
    SELECT cell25, week48, sum(n_all)::BIGINT AS n FROM effort_cube
    WHERE release_id = ${rel} AND year >= ${from}
      AND cell25 IN (SELECT DISTINCT cell25 FROM g_cell)
    GROUP BY ALL`);
  const start = `((week48 - 1 - k + 48) % 48) + 1`;
  await db.run(`
    CREATE OR REPLACE TEMP TABLE g_cand AS
    WITH win AS (
      SELECT c.taxon_id, c.cell25, ${start} AS start, sum(c.hits) AS hits, max(c.mc) AS mc
      FROM g_cw c JOIN g_cell USING (taxon_id, cell25), range(${h.weeks}) t(k)
      GROUP BY ALL),
    best AS (
      SELECT taxon_id, cell25, first(start ORDER BY hits DESC, start) AS start,
             max(hits)::INTEGER AS hits, first(mc ORDER BY hits DESC, start) AS how_many
      FROM win GROUP BY ALL),
    ewin AS (
      SELECT cell25, ${start} AS start, sum(n) AS n FROM g_ew, range(${h.weeks}) t(k) GROUP BY ALL),
    etot AS (SELECT cell25, sum(n) AS n FROM g_ew GROUP BY ALL)
    SELECT b.taxon_id, b.cell25, b.start, b.hits, b.how_many,
           b.hits / c.total AS share,
           (b.hits / c.total) / (w.n / t.n) AS lift
    FROM best b
    JOIN g_cell c USING (taxon_id, cell25)
    JOIN ewin w ON w.cell25 = b.cell25 AND w.start = b.start
    JOIN etot t ON t.cell25 = b.cell25
    WHERE b.hits >= ${h.minHits} AND b.how_many >= ${h.minCount} AND b.hits / c.total >= ${h.minShare}
      AND (b.hits / c.total) / (w.n / t.n) >= ${h.minLift}`);
  // Years with sightings in the window, and the district holding most of them
  await db.run(`
    CREATE OR REPLACE TEMP TABLE g_hot AS
    WITH inwin AS (
      SELECT d.taxon_id, d.cell25, d.scope_code, d.year, d.hits_all
      FROM detect_cube d JOIN g_cand c ON c.taxon_id = d.taxon_id AND c.cell25 = d.cell25
        AND (d.week48 - c.start + 48) % 48 < ${h.weeks}
      WHERE d.release_id = ${rel} AND d.year >= ${from}),
    yrs AS (
      SELECT taxon_id, cell25, count(DISTINCT year)::INTEGER AS n_years FROM inwin GROUP BY ALL),
    sc AS (
      SELECT taxon_id, cell25, scope_code, sum(hits_all) AS n FROM inwin GROUP BY ALL),
    top AS (
      SELECT taxon_id, cell25, first(scope_code ORDER BY n DESC, scope_code) AS scope_code
      FROM sc GROUP BY ALL)
    SELECT * FROM (
      SELECT c.*, y.n_years, t.scope_code,
             ((c.start - 1 + ${h.weeks} - 1) % 48) + 1 AS week48_to,
             row_number() OVER (PARTITION BY c.taxon_id
                                ORDER BY c.how_many DESC NULLS LAST, c.hits DESC, c.cell25) AS rank
      FROM g_cand c JOIN yrs y USING (taxon_id, cell25) JOIN top t USING (taxon_id, cell25)
      WHERE y.n_years >= ${h.minYears})
    WHERE rank <= ${h.ranks}`);
  log(`    hotspots [${secs(t0)}]`);

  // A status for every species in the profile
  const placeMin = Number(r.placeMinYears);
  await db.run(`
    CREATE OR REPLACE TEMP TABLE g_status AS
    SELECT s.taxon_id,
      CASE WHEN s.n_records = 0 OR s.data_tier = 'none' OR s.n_counted < ${r.minCounted} THEN 'too_few'
           WHEN NOT (${flocking}) THEN 'not_applicable'
           WHEN s.taxon_id IN (SELECT taxon_id FROM g_place) THEN 'ok'
           ELSE 'limited' END AS status,
      CASE WHEN (s.n_records = 0 OR s.data_tier = 'none') AND ${isHidden}
             THEN 'records hidden: eBird sensitive species'
           WHEN s.n_records = 0 OR s.data_tier = 'none' THEN 'no eBird records since ${from}'
           WHEN s.n_counted = 0 THEN 'no numeric counts, only ''X'''
           WHEN s.n_counted < ${r.minCounted}
             THEN s.n_counted || ' place-weeks with a count < ${r.minCounted}'
           WHEN NOT (${flocking})
             THEN 'not a flocking species: largest count ' || s.top || '; ' || s.n_flock
                  || ' of ' || s.n_counted || ' counted place-weeks with ${r.flockSize}+ birds'
           WHEN s.taxon_id IN (SELECT taxon_id FROM g_place) THEN NULL
           ELSE 'big flocks (' || s.big || '+ birds) have not recurred in a district in ${placeMin}+ years'
      END AS reason
    FROM g_species s`);

  await db.run("BEGIN TRANSACTION");
  try {
    await db.run(`DELETE FROM gathering WHERE release_id = ${rel}`);
    await db.run(
      `DELETE FROM feature_status WHERE release_id = ${rel} AND feature = ${lit(FEATURE_NAME)}`,
    );
    await db.run(`
      INSERT INTO feature_status (release_id, feature, taxon_id, status, reason, model_version)
      SELECT ${rel}, ${lit(FEATURE_NAME)}, taxon_id, status, reason, ${ver} FROM g_status`);
    const cols = `release_id, taxon_id, kind, rank, how_many, scope_code, cell25, year, week48,
      week48_to, n_years, n_hits, share, lift, big_flock, model_version, status`;
    const st = `(SELECT status FROM g_status s WHERE s.taxon_id = x.taxon_id)`;
    await db.run(`
      INSERT INTO gathering (${cols})
      SELECT ${rel}, taxon_id, 'max_count', rank, how_many, scope_code, cell25, year, week48,
             NULL, NULL, NULL, NULL, NULL, NULL, ${ver}, ${st}
      FROM g_max x
      UNION ALL
      SELECT ${rel}, taxon_id, 'place', rank, how_many, scope_code, cell25, year, week48,
             NULL, n_years, n_hits, NULL, NULL, big, ${ver}, ${st}
      FROM g_place x
      UNION ALL
      SELECT ${rel}, taxon_id, 'week', rank, how_many, NULL, NULL, NULL, week48,
             NULL, n_years, n_hits, share, NULL, big, ${ver}, ${st}
      FROM g_week x
      UNION ALL
      SELECT ${rel}, taxon_id, 'hotspot', rank, how_many, scope_code, cell25, NULL, start,
             week48_to, n_years, hits, share, lift, NULL, ${ver}, ${st}
      FROM g_hot x`);
    await db.run("COMMIT");
  } catch (e) {
    await db.run("ROLLBACK");
    throw e;
  }
  for (const t of [
    "g_species",
    "g_flock",
    "g_max",
    "g_big",
    "g_place",
    "g_effw",
    "g_week",
    "g_cw",
    "g_cell",
    "g_ew",
    "g_cand",
    "g_hot",
    "g_status",
  ])
    await db.run(`DROP TABLE IF EXISTS ${t}`);

  const rows = await db.count(`SELECT count(*) FROM gathering WHERE release_id = ${rel}`);
  const status = Object.fromEntries(
    (
      await db.rows<{ status: string; n: number }>(`
        SELECT status, count(*)::INTEGER AS n FROM feature_status
        WHERE release_id = ${rel} AND feature = ${lit(FEATURE_NAME)} GROUP BY status`)
    ).map((x) => [x.status, Number(x.n)]),
  );
  return { rows, status };
}
