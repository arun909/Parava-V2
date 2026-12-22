/**
 * L2 of the eBird data plan (docs/Parava — eBird data plan.md): the one heavy step every
 * feature reads instead of the 85M raw rows.
 *
 *   bun run cube:build                          the latest loaded ebird-ebd release
 *   bun run cube:build ebird-ebd-relOct-2026
 *
 * Fills, for one release (its old rows replaced in one transaction, so a rerun gives the same
 * result):
 *   effort_cube      outings per district, 25 km cell, year and week48: rate-usable and all
 *   detect_cube      outings reporting each species on the same key, with the largest count,
 *                    breeding evidence and first and last date
 *   species_profile  one row per active species on the India checklist, recorded or not:
 *                    data tier, SoIB movement, years and states recorded
 * and logs each build in feature_run ('cube', 'species_profile'). Then runs check.ts.
 *
 * An outing is one group_key: copies of a shared checklist count once. Only records eBird's
 * reviewers accepted count. Sensitive species (content/ebird/sensitive.json) are masked here, by
 * the same rule as "Where and when" (hiddenSql), so no feature can leak them. Features working
 * out a share for one must also leave the hidden places and dates out of its effort.
 *
 * Raw eBird records never leave the database; only these counts feed published results.
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  EBD_NOT_BREEDING_CODES,
  EBD_TIERS,
  type SensitiveEntry,
  type SensitiveRule,
} from "@parava/shared";
import { Db, lit } from "../db/duck.ts";
import { week48Sql } from "../db/load/common.ts";
import { dbFile, defaultPaths, type Paths } from "../db/paths.ts";
import { hiddenSql } from "../wherewhen/compute.ts";
import { cubeChecks, failed, printReport } from "./check.ts";
import { CUBE_RULES, CUBE_VERSION, MEMORY_LIMIT, PROFILE_RULES, PROFILE_VERSION } from "./rules.ts";

type Log = (s: string) => void;
const secs = (t0: number) => `${Math.round((performance.now() - t0) / 1000)} s`;

/** Sensitive species rules by taxon id. */
export type SensitiveByTaxon = Map<string, SensitiveRule[]>;

const repo = new URL("../../..", import.meta.url).pathname;

export function readSensitive(
  file = join(repo, "content", "ebird", "sensitive.json"),
): SensitiveEntry[] {
  return (JSON.parse(readFileSync(file, "utf8")) as { species: SensitiveEntry[] }).species;
}

/**
 * SQL: true when eBird hides this row's species at its outing (alias q: state, md 'MM-DD';
 * `taxon` the species column). The per-species rule is Where and when's hiddenSql.
 */
export function maskSql(sensitive: SensitiveByTaxon, taxon: string): string {
  if (!sensitive.size) return "FALSE";
  const whens = [...sensitive]
    .filter(([, rules]) => rules.length)
    .map(([id, rules]) => `WHEN ${lit(id)} THEN (${hiddenSql(rules)})`);
  return whens.length ? `(CASE ${taxon} ${whens.join(" ")} ELSE FALSE END)` : "FALSE";
}

/**
 * Active species from the attached base (alias `base`) as temp table cube_taxa: taxon_id,
 * ebd_name (eBird 2025 name), movement (SoIB migratory status from SoIB's current release:
 * species_india_status holds one release per source and only SoIB's has it), ebird_code.
 */
export async function stageTaxa(db: Db): Promise<number> {
  await db.run(`
    CREATE OR REPLACE TEMP TABLE cube_taxa AS
    SELECT t.taxon_id, n.sci_name AS ebd_name, s.migratory_status AS movement,
           x.external_id AS ebird_code
    FROM base.taxon t
    LEFT JOIN base.taxon_name n ON n.taxon_id = t.taxon_id AND n.authority = 'ebird-2025'
    LEFT JOIN base.taxon_xref x ON x.taxon_id = t.taxon_id AND x.system = 'ebird'
    LEFT JOIN base.species_india_status s ON s.taxon_id = t.taxon_id
      AND s.release_id = (SELECT release_id FROM base.current_release
                          WHERE source_id = ${lit(PROFILE_RULES.movementSource)})
    WHERE t.state = 'active' AND t.rank = 'species'`);
  const dup = await db.count(
    "SELECT count(*) FROM (SELECT taxon_id FROM cube_taxa GROUP BY 1 HAVING count(*) > 1)",
  );
  if (dup) throw new Error(`${dup} active species have more than one eBird name or code in base`);
  return db.count("SELECT count(*) FROM cube_taxa");
}

/** Map sensitive.json (by eBird code) to taxon ids through cube_taxa; unknown codes fail. */
export async function sensitiveByTaxon(
  db: Db,
  entries: SensitiveEntry[],
): Promise<SensitiveByTaxon> {
  const codes = new Map(
    (
      await db.rows<{ taxon_id: string; ebird_code: string }>(
        "SELECT taxon_id, ebird_code FROM cube_taxa WHERE ebird_code IS NOT NULL",
      )
    ).map((r) => [r.ebird_code, r.taxon_id]),
  );
  const unknown = entries.filter((e) => !codes.has(e.code)).map((e) => e.code);
  if (unknown.length)
    throw new Error(`content/ebird/sensitive.json: not on the checklist: ${unknown.join(", ")}`);
  return new Map(entries.map((e) => [codes.get(e.code) as string, e.rules]));
}

/**
 * One row per outing (group_key) as temp table cube_outing. When copies of a shared outing
 * differ in place or date, the copy with the lowest list_id gives them (eBird's first copy;
 * any fixed choice keeps a rerun identical). An outing is rate-usable if any copy is, as in
 * Where and when, where the bird counts if any rate-usable copy reports it.
 * Returns the outings and those left out of the cube for lacking a cell, district or date.
 */
export async function stageOutings(
  db: Db,
  releaseId: string,
): Promise<{ outings: number; leftOut: number }> {
  await db.run(`
    CREATE OR REPLACE TEMP TABLE cube_outing AS
    SELECT g, p.scope_code, p.state, p.cell25, p.obs_date,
           CAST(year(p.obs_date) AS SMALLINT) AS year,
           CAST(${week48Sql("p.obs_date")} AS SMALLINT) AS week48,
           strftime(p.obs_date, '%m-%d') AS md, rate_ok
    FROM (SELECT group_key AS g,
                 arg_min({'scope_code': scope_code, 'state': state_code, 'cell25': cell25,
                          'obs_date': obs_date}, list_id) AS p,
                 coalesce(bool_or(rate_ok), FALSE) AS rate_ok
          FROM ebd_checklist WHERE release_id = ${lit(releaseId)}
          GROUP BY group_key)`);
  const r = (
    await db.rows<{ outings: number; left_out: number }>(`
      SELECT count(*)::INTEGER AS outings,
             count(*) FILTER (cell25 IS NULL OR scope_code IS NULL OR obs_date IS NULL)::INTEGER AS left_out
      FROM cube_outing`)
  )[0];
  await db.run(
    "DELETE FROM cube_outing WHERE cell25 IS NULL OR scope_code IS NULL OR obs_date IS NULL",
  );
  return { outings: r?.outings ?? 0, leftOut: r?.left_out ?? 0 };
}

/** effort_cube for the release from cube_outing. Returns the rows written. */
export async function buildEffort(db: Db, releaseId: string): Promise<number> {
  await db.run(`
    INSERT INTO effort_cube (release_id, scope_code, cell25, year, week48, n_rate, n_all)
    SELECT ${lit(releaseId)}, scope_code, cell25, year, week48,
           count(*) FILTER (rate_ok)::INTEGER, count(*)::INTEGER
    FROM cube_outing GROUP BY scope_code, cell25, year, week48
    ORDER BY scope_code, cell25, year, week48`);
  return db.count(`SELECT count(*) FROM effort_cube WHERE release_id = ${lit(releaseId)}`);
}

/**
 * detect_cube for the release from cube_outing and the approved observations. A species is on
 * an outing if any copy reports it; its count on the outing is the largest copy's (copies are
 * the same birds), NULL when every copy says only 'X'. Sorted by species, so a feature reading
 * one species touches few blocks. Returns the rows written.
 */
export async function buildDetect(
  db: Db,
  releaseId: string,
  sensitive: SensitiveByTaxon,
): Promise<number> {
  const rel = lit(releaseId);
  const notBreeding = EBD_NOT_BREEDING_CODES.map(lit).join(", ");
  await db.run(`
    CREATE OR REPLACE TEMP TABLE cube_hit AS
    SELECT c.group_key AS g, o.taxon_id, max(o.how_many) AS max_count,
           bool_or(o.breeding_code IS NOT NULL AND o.breeding_code NOT IN (${notBreeding})) AS bred
    FROM ebd_observation o
    JOIN ebd_checklist c ON c.list_id = o.list_id AND c.release_id = ${rel}
    WHERE o.release_id = ${rel} AND o.approved
    GROUP BY c.group_key, o.taxon_id`);
  await db.run(`
    INSERT INTO detect_cube (release_id, scope_code, cell25, year, week48, taxon_id,
      hits_rate, hits_all, max_count, n_breeding, first_date, last_date)
    SELECT ${rel}, q.scope_code, q.cell25, q.year, q.week48, h.taxon_id,
           count(*) FILTER (q.rate_ok)::INTEGER, count(*)::INTEGER, max(h.max_count),
           count(*) FILTER (h.bred)::INTEGER, min(q.obs_date), max(q.obs_date)
    FROM cube_hit h JOIN cube_outing q USING (g)
    WHERE NOT ${maskSql(sensitive, "h.taxon_id")}
    GROUP BY h.taxon_id, q.scope_code, q.cell25, q.year, q.week48
    ORDER BY h.taxon_id, q.year, q.week48, q.scope_code, q.cell25`);
  await db.run("DROP TABLE cube_hit");
  return db.count(`SELECT count(*) FROM detect_cube WHERE release_id = ${rel}`);
}

/**
 * species_profile for the release: one row per species in cube_taxa. Records are approved
 * species-on-checklist rows since the first era, masked like the cube; the tier comes from
 * EBD_TIERS (shared/src/ebd.ts). A species with no record has no ebd_name and tier 'none'.
 */
export async function buildProfile(
  db: Db,
  releaseId: string,
  sensitive: SensitiveByTaxon,
): Promise<number> {
  const rel = lit(releaseId);
  await db.run(`
    INSERT INTO species_profile (release_id, taxon_id, ebd_name, data_tier, movement, n_records,
      first_year, last_year, n_states)
    SELECT ${rel}, t.taxon_id, CASE WHEN r.n > 0 THEN t.ebd_name END,
           ${tierSql("coalesce(r.n, 0)")}, t.movement, coalesce(r.n, 0), r.fy, r.ly, coalesce(r.ns, 0)
    FROM cube_taxa t
    LEFT JOIN (
      SELECT q.taxon_id, count(*) AS n, min(q.year) AS fy, max(q.year) AS ly,
             count(DISTINCT q.state) AS ns
      FROM (SELECT o.taxon_id, c.year, c.state_code AS state, strftime(c.obs_date, '%m-%d') AS md
            FROM ebd_observation o
            JOIN ebd_checklist c ON c.list_id = o.list_id AND c.release_id = ${rel}
            WHERE o.release_id = ${rel} AND o.approved AND c.year >= ${PROFILE_RULES.fromYear}) q
      WHERE NOT ${maskSql(sensitive, "q.taxon_id")}
      GROUP BY q.taxon_id) r USING (taxon_id)
    ORDER BY t.taxon_id`);
  return db.count(`SELECT count(*) FROM species_profile WHERE release_id = ${rel}`);
}

/** SQL: the data tier of a record count, from EBD_TIERS (the same as ebdTier). */
export function tierSql(n: string): string {
  return `(CASE ${EBD_TIERS.map((t) => `WHEN ${n} >= ${t.min} THEN ${lit(t.tier)}`).join(" ")} ELSE 'none' END)`;
}

const sha = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 16);

/** Fingerprints of the inputs: the release's source_load row, the rules and versions. */
export async function fingerprints(
  db: Db,
  releaseId: string,
  sensitive: SensitiveByTaxon,
): Promise<{ cube: string; profile: string }> {
  const load = await db.rows(
    `SELECT release_id, source_id, file_name, file_sha256, CAST(loaded_at AS TEXT) AS loaded_at
     FROM source_load WHERE release_id = ${lit(releaseId)}`,
  );
  const masks = [...sensitive].sort(([a], [b]) => (a < b ? -1 : 1));
  const taxa = await db.value(
    `SELECT md5(string_agg(taxon_id || '|' || coalesce(ebd_name, '') || '|' || coalesce(movement, ''), ',' ORDER BY taxon_id)) FROM cube_taxa`,
  );
  return {
    cube: sha(JSON.stringify({ load, version: CUBE_VERSION, rules: CUBE_RULES, masks })),
    profile: sha(
      JSON.stringify({ load, version: PROFILE_VERSION, rules: PROFILE_RULES, masks, taxa }),
    ),
  };
}

export interface CubeOptions {
  sensitive: SensitiveByTaxon;
  log?: Log;
}

export interface CubeResult {
  outings: number;
  leftOut: number;
  effortRows: number;
  detectRows: number;
  profileRows: number;
}

/**
 * Build the cube and the profile for one release, replacing its old rows, and log both in
 * feature_run. Needs cube_taxa staged (stageTaxa, or a fixture).
 *
 * The old rows are deleted and committed first, then the new ones written in a second
 * transaction: DuckDB re-inserting primary keys deleted in the same transaction made a rebuild
 * 6x slower (662 s against 100 s on relOct-2026). If the second step fails the release's cube is
 * left empty and feature_run says 'failed'; rerun cube:build.
 */
export async function buildCube(db: Db, releaseId: string, o: CubeOptions): Promise<CubeResult> {
  const log = o.log ?? (() => {});
  const rel = lit(releaseId);
  const fp = await fingerprints(db, releaseId, o.sensitive);
  const started = String(await db.value("SELECT CAST(current_timestamp::TIMESTAMP AS TEXT)"));
  const runs = [
    { feature: "cube", version: CUBE_VERSION, fp: fp.cube },
    { feature: "species_profile", version: PROFILE_VERSION, fp: fp.profile },
  ];
  for (const r of runs) {
    await db.run(`
      INSERT INTO feature_run (feature, version, release_id, input_fingerprint, started_at, status)
      VALUES (${lit(r.feature)}, ${lit(r.version)}, ${rel}, ${lit(r.fp)}, TIMESTAMP ${lit(started)}, 'running')`);
  }
  const finish = async (feature: string, status: string, nRows: number | null) =>
    db.run(`
      UPDATE feature_run SET status = ${lit(status)}, n_rows = ${nRows ?? "NULL"},
        finished_at = current_timestamp::TIMESTAMP
      WHERE feature = ${lit(feature)} AND release_id = ${rel} AND started_at = TIMESTAMP ${lit(started)}`);

  let result: CubeResult;
  try {
    await db.run("BEGIN TRANSACTION");
    for (const t of ["detect_cube", "effort_cube", "species_profile"])
      await db.run(`DELETE FROM ${t} WHERE release_id = ${rel}`);
    await db.run("COMMIT");
  } catch (e) {
    await db.run("ROLLBACK");
    for (const r of runs) await finish(r.feature, "failed", null);
    throw e;
  }
  await db.run("BEGIN TRANSACTION");
  try {
    let t0 = performance.now();
    const { outings, leftOut } = await stageOutings(db, releaseId);
    log(
      `  outings: ${outings}; ${leftOut} left out for lacking a cell, district or date [${secs(t0)}]`,
    );
    t0 = performance.now();
    const effortRows = await buildEffort(db, releaseId);
    log(`  effort_cube: ${effortRows} rows [${secs(t0)}]`);
    t0 = performance.now();
    const detectRows = await buildDetect(db, releaseId, o.sensitive);
    log(`  detect_cube: ${detectRows} rows [${secs(t0)}]`);
    t0 = performance.now();
    const profileRows = await buildProfile(db, releaseId, o.sensitive);
    log(`  species_profile: ${profileRows} rows [${secs(t0)}]`);
    await db.run("DROP TABLE cube_outing");
    await db.run("COMMIT");
    result = { outings, leftOut, effortRows, detectRows, profileRows };
  } catch (e) {
    await db.run("ROLLBACK");
    for (const r of runs) await finish(r.feature, "failed", null);
    throw e;
  }
  await finish("cube", "ok", result.effortRows + result.detectRows);
  await finish("species_profile", "ok", result.profileRows);
  return result;
}

/** Open the derived database for a heavy step: memory cap, spill folder, base attached. */
export async function openDerived(p: Paths, opts: { readOnly?: boolean } = {}): Promise<Db> {
  const db = await Db.open(dbFile(p, "derived"), opts);
  const tmp = join(p.dataDir, "tmp", "duckdb");
  mkdirSync(tmp, { recursive: true });
  await db.run(`SET memory_limit = ${lit(MEMORY_LIMIT)}`);
  await db.run(`SET temp_directory = ${lit(tmp)}`);
  await db.run(`ATTACH ${lit(dbFile(p, "base"))} AS base (READ_ONLY)`);
  return db;
}

/** The release asked for, or the latest ebird-ebd load. */
export async function pickRelease(db: Db, asked: string | undefined): Promise<string> {
  const loads = await db.rows<{ release_id: string }>(
    "SELECT release_id FROM source_load WHERE source_id = 'ebird-ebd' ORDER BY loaded_at DESC",
  );
  const releaseId = asked ?? loads[0]?.release_id;
  if (!releaseId || !loads.some((l) => l.release_id === releaseId))
    throw new Error(
      asked
        ? `${asked} is not a loaded ebird-ebd release (loaded: ${loads.map((l) => l.release_id).join(", ") || "none"})`
        : "No eBird Basic Dataset is loaded: run bun run db:load ebird-ebd <release> first.",
    );
  return releaseId;
}

if (import.meta.main) {
  const p = defaultPaths();
  const db = await openDerived(p);
  try {
    const releaseId = await pickRelease(db, process.argv[2]);
    const t0 = performance.now();
    const nTaxa = await stageTaxa(db);
    const sensitive = await sensitiveByTaxon(db, readSensitive());
    console.log(`cube:build ${releaseId}: ${nTaxa} active species, ${sensitive.size} sensitive`);
    const r = await buildCube(db, releaseId, { sensitive, log: console.log });
    console.log(`built in ${secs(t0)}; checking`);
    const report = await cubeChecks(db, releaseId, sensitive);
    printReport(report);
    const size = await db.rows<{ table_name: string; estimated_size: number }>(
      `SELECT table_name, estimated_size::BIGINT AS estimated_size FROM duckdb_tables()
       WHERE database_name = current_database()
         AND table_name IN ('effort_cube', 'detect_cube', 'species_profile')`,
    );
    for (const s of size)
      console.log(`  ${s.table_name}: ~${s.estimated_size} rows in all releases`);
    console.log(
      `done: ${r.effortRows} effort, ${r.detectRows} detect, ${r.profileRows} profile rows [${secs(t0)}]`,
    );
    if (failed(report).length) process.exitCode = 1;
  } finally {
    db.close();
  }
}
