/**
 * eBird Basic Dataset (EBD) for India: the observation file and, when the download has it, the
 * sampling event file, tab-separated, as downloaded from ebird.org/data/download (unzip or
 * untar them first). Loads the derived database:
 *   ebd_checklist    one row per checklist, with effort, completeness, group id and the
 *                    columns features filter on: group_key, era, rate_ok
 *   ebd_observation  one row per species per checklist (subspecies rolled up to species),
 *                    with breeding code and review flag
 *   ebd_unmatched    names that aren't a species on the India checklist (spuh, hybrids,
 *                    escapes, unconfirmed species), counted for review
 *
 *   bun run db:load ebird-ebd ebird-ebd-<relMon-YYYY>
 *
 * Without a sampling event file the checklists are read from the observation file, where every
 * row carries its checklist's columns. Complete checklists that reported no species have no
 * observation row, so they are missing in that mode; source_load.notes says which mode ran.
 *
 * Names are matched to our species on eBird's taxon concept id (Avibase) first, then on the
 * eBird 2025 scientific name, so a genus rename in a later eBird taxonomy still matches.
 *
 * Raw eBird records are never published (eBird terms); only derived results are.
 */
import { mkdirSync } from "node:fs";
import { basename, join } from "node:path";
import { Db, ident, lit } from "../duck.ts";
import { listFiles, type ReleaseEntry } from "../manifest.ts";
import { dbFile, type Paths } from "../paths.ts";
import { cell25Sql, eraSql, LoadError, rateOkSql, week48Sql } from "./common.ts";
import type { StepLog } from "./india-checklist.ts";

/** Each needed column and the names eBird has used for it across releases. */
const SAMPLING_COLUMNS: Record<string, string[]> = {
  list: ["SAMPLING EVENT IDENTIFIER"],
  group: ["GROUP IDENTIFIER"],
  observer: ["OBSERVER ID"],
  date: ["OBSERVATION DATE"],
  time: ["TIME OBSERVATIONS STARTED"],
  state: ["STATE CODE"],
  county: ["COUNTY CODE"],
  lat: ["LATITUDE"],
  lon: ["LONGITUDE"],
  locality: ["LOCALITY ID"],
  localityType: ["LOCALITY TYPE"],
  protocol: ["PROTOCOL TYPE", "OBSERVATION TYPE", "PROTOCOL NAME"],
  duration: ["DURATION MINUTES"],
  distance: ["EFFORT DISTANCE KM"],
  observers: ["NUMBER OBSERVERS"],
  complete: ["ALL SPECIES REPORTED"],
};
const OBSERVATION_COLUMNS: Record<string, string[]> = {
  list: ["SAMPLING EVENT IDENTIFIER"],
  category: ["CATEGORY"],
  sci: ["SCIENTIFIC NAME"],
  count: ["OBSERVATION COUNT"],
  approved: ["APPROVED"],
};
const OPTIONAL_OBSERVATION_COLUMNS: Record<string, string[]> = {
  concept: ["TAXON CONCEPT ID"],
  exotic: ["EXOTIC CODE"],
  breeding: ["BREEDING CODE", "BREEDING BIRD ATLAS CODE"],
  breedingCategory: ["BREEDING CATEGORY", "BREEDING BIRD ATLAS CATEGORY"],
  reviewed: ["REVIEWED"],
};

/** Categories that stand for one species: the species itself or a named form of it. */
const SPECIES_LEVEL = "('species', 'issf', 'form', 'intergrade')";

/**
 * DuckDB limits for a load: the India file is 32 GB, so keep well inside a 30 GB machine and
 * spill to disk (13 GB here keeps the whole process near 15 GB). PARAVA_DUCKDB_MEMORY overrides it.
 */
const MEMORY_LIMIT = process.env.PARAVA_DUCKDB_MEMORY ?? "13GB";

export type EbdMode = "sampling" | "observations-only";

const readTsv = (file: string) =>
  `read_csv(${lit(file)}, delim = '\t', header = true, quote = '', escape = '', all_varchar = true, null_padding = true)`;

function pick(
  file: string,
  have: string[],
  want: Record<string, string[]>,
  optional = false,
): Record<string, string> {
  const out: Record<string, string> = {};
  const missing: string[] = [];
  for (const [key, names] of Object.entries(want)) {
    const found = names.find((n) => have.includes(n));
    if (found) out[key] = ident(found);
    else if (!optional) missing.push(names.join(" / "));
  }
  if (missing.length) {
    throw new LoadError(`${basename(file)} is missing columns: ${missing.join(", ")}`);
  }
  return out;
}

/** The release's files: exactly one observation file, and at most one sampling event file. */
export function ebdFiles(dir: string): {
  oFile: string;
  sFile: string | undefined;
  mode: EbdMode;
} {
  const txt = listFiles(dir).filter(
    (f) => /\.txt(\.gz)?$/.test(f) && basename(f).startsWith("ebd_"),
  );
  const sampling = txt.filter((f) => basename(f).includes("sampling"));
  const observations = txt.filter((f) => !basename(f).includes("sampling"));
  if (sampling.length > 1 || observations.length !== 1) {
    throw new LoadError(
      `${dir} should hold one ebd_....txt observation file and at most one ebd_..._sampling_....txt file; found ${txt.map((f) => basename(f)).join(", ") || "none"}`,
    );
  }
  const [oFile, sFile] = [observations[0] as string, sampling[0]];
  return { oFile, sFile, mode: sFile ? "sampling" : "observations-only" };
}

const secs = (t0: number) => `${Math.round((performance.now() - t0) / 1000)} s`;

export async function loadEbd(p: Paths, dir: string, r: ReleaseEntry, log: StepLog): Promise<void> {
  const { oFile, sFile, mode } = ebdFiles(dir);
  const rel = lit(r.release_id);

  const db = await Db.open(dbFile(p, "derived"));
  try {
    const tmp = join(p.dataDir, "tmp", "duckdb");
    mkdirSync(tmp, { recursive: true });
    await db.run(`SET memory_limit = ${lit(MEMORY_LIMIT)}`);
    await db.run(`SET temp_directory = ${lit(tmp)}`);
    await db.run("SET preserve_insertion_order = false");
    await db.run(`ATTACH ${lit(dbFile(p, "base"))} AS base (READ_ONLY)`);
    const header = async (f: string) =>
      (await db.rows<{ column_name: string }>(`DESCRIBE SELECT * FROM ${readTsv(f)}`)).map(
        (c) => c.column_name,
      );
    const oh = await header(oFile);
    const s = sFile
      ? pick(sFile, await header(sFile), SAMPLING_COLUMNS)
      : pick(oFile, oh, SAMPLING_COLUMNS);
    const o = {
      ...pick(oFile, oh, OBSERVATION_COLUMNS),
      ...pick(oFile, oh, OPTIONAL_OBSERVATION_COLUMNS, true),
    };
    const t = (expr: string | undefined) => (expr ? `NULLIF(trim(${expr}), '')` : "NULL");
    log(
      mode === "sampling"
        ? `  mode: sampling event file ${basename(sFile as string)}`
        : "  mode: observations only (no sampling event file); checklists with no species are missing",
    );

    await db.run("BEGIN TRANSACTION");
    try {
      for (const table of ["ebd_observation", "ebd_checklist", "ebd_unmatched"]) {
        await db.run(`DELETE FROM ${table} WHERE release_id = ${rel}`);
      }

      // ---- checklists
      const t0 = performance.now();
      const checklistCols = {
        list_id: t(s.list),
        group_id: t(s.group),
        observer_id: t(s.observer),
        obs_date: `TRY_CAST(${t(s.date)} AS DATE)`,
        time_started: t(s.time),
        state_code: t(s.state),
        county_code: t(s.county),
        lat: `TRY_CAST(${t(s.lat)} AS DOUBLE)`,
        lon: `TRY_CAST(${t(s.lon)} AS DOUBLE)`,
        locality_id: t(s.locality),
        locality_type: t(s.localityType),
        protocol: t(s.protocol),
        duration_min: `CAST(TRY_CAST(${t(s.duration)} AS DOUBLE) AS INTEGER)`,
        distance_km: `TRY_CAST(${t(s.distance)} AS DOUBLE)`,
        n_observers: `CAST(TRY_CAST(${t(s.observers)} AS DOUBLE) AS SMALLINT)`,
        complete: `${t(s.complete)} = '1'`,
      };
      const select = Object.entries(checklistCols)
        .map(([name, expr]) => `${expr} AS ${name}`)
        .join(", ");
      if (mode === "sampling") {
        await db.run(
          `CREATE OR REPLACE TEMP TABLE s_raw AS SELECT ${select} FROM ${readTsv(sFile as string)}`,
        );
        const sDup = await db.count(
          "SELECT count(*) FROM (SELECT list_id FROM s_raw GROUP BY 1 HAVING count(*) > 1)",
        );
        if (sDup)
          throw new LoadError(`${sDup} checklist ids appear twice in ${basename(sFile as string)}`);
      } else {
        // Every observation row repeats its checklist's columns: keep one per checklist
        const rest = Object.keys(checklistCols).filter((c) => c !== "list_id");
        await db.run(`
          CREATE OR REPLACE TEMP TABLE s_raw AS
          SELECT list_id, ${rest.map((c) => `any_value(${c}) AS ${c}`).join(", ")}
          FROM (SELECT ${select} FROM ${readTsv(oFile)})
          GROUP BY list_id`);
      }
      const states = "(SELECT scope_code FROM base.scope WHERE kind = 'state')";
      const skip = (
        await db.rows<{ total: number; no_id: number; no_date: number; no_state: number }>(`
          SELECT count(*)::INTEGER AS total,
                 count(*) FILTER (list_id IS NULL)::INTEGER AS no_id,
                 count(*) FILTER (list_id IS NOT NULL AND obs_date IS NULL)::INTEGER AS no_date,
                 count(*) FILTER (list_id IS NOT NULL AND obs_date IS NOT NULL
                   AND NOT coalesce(state_code IN ${states}, FALSE))::INTEGER AS no_state
          FROM s_raw`)
      )[0] ?? { total: 0, no_id: 0, no_date: 0, no_state: 0 };
      await db.run(`
        INSERT INTO ebd_checklist (list_id, group_id, observer_id, obs_date, year, week48,
          time_started, state_code, scope_code, lat, lon, cell25, locality_id, locality_type,
          protocol, duration_min, distance_km, n_observers, complete, release_id,
          group_key, era, rate_ok)
        SELECT list_id, group_id, observer_id, obs_date, CAST(year(obs_date) AS SMALLINT),
               CAST(${week48Sql("obs_date")} AS SMALLINT), time_started, state_code,
               CASE WHEN county_code IN (SELECT scope_code FROM base.scope) THEN county_code ELSE state_code END,
               lat, lon, ${cell25Sql("lat", "lon")}, locality_id, locality_type, protocol,
               duration_min, distance_km, n_observers, coalesce(complete, FALSE), ${rel},
               coalesce(group_id, list_id), ${eraSql("year(obs_date)")}, ${rateOkSql()}
        FROM s_raw
        WHERE list_id IS NOT NULL AND obs_date IS NOT NULL AND state_code IN ${states}`);
      await db.run("DROP TABLE s_raw");
      const nSkipped = skip.no_id + skip.no_date + skip.no_state;
      log(
        `  checklists: ${skip.total - nSkipped} loaded of ${skip.total}; skipped ${skip.no_id} with no id, ${skip.no_date} with no date, ${skip.no_state} in no known state [${secs(t0)}]`,
      );

      // ---- names, matched to our species
      const t1 = performance.now();
      const match = await matchNames(db, oFile, o, t);
      for (const line of match.log) log(line);

      // ---- observations, rolled up to one row per species per checklist
      const t2 = performance.now();
      const key = (a: string) =>
        `coalesce(${a}.category, '') = coalesce(m.category, '') AND coalesce(${a}.sci_name, '') = coalesce(m.sci_name, '') AND coalesce(${a}.concept, '') = coalesce(m.concept, '')`;
      await db.run(`
        CREATE OR REPLACE TEMP TABLE o_agg AS
        SELECT r.list_id, m.taxon_id, count(*) AS n_rows,
               CASE WHEN bool_or(r.how_many = 'X' OR TRY_CAST(r.how_many AS BIGINT) IS NULL) THEN NULL
                    ELSE CAST(sum(TRY_CAST(r.how_many AS BIGINT)) AS INTEGER) END AS how_many,
               coalesce(bool_or(r.approved), FALSE) AS approved,
               bool_or(r.reviewed) AS reviewed,
               arg_max(r.breeding_code, coalesce(r.breeding_category, ''))
                 FILTER (WHERE r.breeding_code IS NOT NULL) AS breeding_code
        FROM (SELECT ${t(o.list)} AS list_id, ${t(o.category)} AS category, ${t(o.sci)} AS sci_name,
                     ${t(o.concept)} AS concept, ${t(o.count)} AS how_many,
                     ${t(o.approved)} = '1' AS approved, ${t(o.reviewed)} = '1' AS reviewed,
                     ${t(o.breeding)} AS breeding_code, ${t(o.breedingCategory)} AS breeding_category
              FROM ${readTsv(oFile)}) r
        JOIN o_map m ON ${key("r")}
        WHERE m.taxon_id IS NOT NULL
        GROUP BY r.list_id, m.taxon_id`);
      const lists = `(SELECT list_id FROM ebd_checklist WHERE release_id = ${rel})`;
      await db.run(`
        INSERT INTO ebd_observation (list_id, taxon_id, how_many, approved, release_id,
          breeding_code, reviewed)
        SELECT list_id, taxon_id, how_many, approved, ${rel}, breeding_code, reviewed
        FROM o_agg WHERE list_id IN ${lists}`);
      const oOrphan = await db.count(
        `SELECT coalesce(sum(n_rows), 0) FROM o_agg WHERE list_id NOT IN ${lists}`,
      );
      await db.run("DROP TABLE o_agg");
      await db.run(`
        INSERT INTO ebd_unmatched
        SELECT ${rel}, coalesce(n.sci_name, ''), coalesce(n.category, ''), coalesce(n.exotic, ''), sum(n.n)
        FROM o_names n JOIN o_map m ON ${key("n")}
        WHERE m.taxon_id IS NULL GROUP BY 2, 3, 4`);
      const oLoaded = await db.count(
        `SELECT count(*) FROM ebd_observation WHERE release_id = ${rel}`,
      );
      log(
        `  observations: ${match.total} rows -> ${oLoaded} species-on-checklist rows; ${match.unmatchedRows} not a checklist species, ${oOrphan} on unknown checklists [${secs(t2)}; names ${secs(t1)}]`,
      );
      const topUnmatched = await db.rows<{ sci_name: string; category: string; n: number }>(`
        SELECT sci_name, category, n_rows::INTEGER AS n FROM ebd_unmatched
        WHERE release_id = ${rel} AND category IN ${SPECIES_LEVEL} ORDER BY n_rows DESC LIMIT 8`);
      for (const u of topUnmatched)
        log(`    not on the India checklist: ${u.sci_name} (${u.n} rows)`);

      const modeNote =
        mode === "sampling"
          ? "Checklists from the sampling event file."
          : "Observations only: no sampling event file, so ebd_checklist was built from the observation file's checklists; complete checklists that reported no species are missing.";
      const notes = [modeNote, match.note, r.notes].filter(Boolean).join(" ");
      const files = sFile ? `${basename(oFile)}, ${basename(sFile)}` : basename(oFile);
      await db.run(`
        INSERT OR REPLACE INTO source_load (release_id, source_id, file_name, file_sha256, loaded_at, notes)
        VALUES (${rel}, ${lit(r.source_id)}, ${lit(files)},
                ${r.sha256 ? lit(r.sha256) : "NULL"}, current_timestamp::TIMESTAMP, ${lit(notes)})`);
      await db.run("COMMIT");
    } catch (e) {
      await db.run("ROLLBACK");
      throw e;
    }
  } finally {
    db.close();
  }
}

/**
 * Temp tables o_names (every name in the file, with its row count) and o_map (each name to our
 * taxon, or NULL). A species row matches on its taxon concept id (Avibase), then on the eBird
 * 2025 name; a subspecies or form row takes the taxon its species name matched, then the eBird
 * 2025 name. Concept ids of subspecies are the subspecies' own, so they aren't used.
 */
async function matchNames(
  db: Db,
  oFile: string,
  o: Record<string, string>,
  t: (expr: string | undefined) => string,
): Promise<{ total: number; unmatchedRows: number; note: string; log: string[] }> {
  await db.run(`
    CREATE OR REPLACE TEMP TABLE o_names AS
    SELECT ${t(o.category)} AS category, ${t(o.sci)} AS sci_name, ${t(o.concept)} AS concept,
           ${t(o.exotic)} AS exotic, count(*) AS n
    FROM ${readTsv(oFile)} GROUP BY ALL`);
  await db.run(`
    CREATE OR REPLACE TEMP TABLE o_map AS
    SELECT o.category, o.sci_name, o.concept, sum(o.n) AS n,
           x.taxon_id AS by_concept, nm.taxon_id AS by_name,
           coalesce(x.taxon_id, nm.taxon_id) AS taxon_id
    FROM o_names o
    LEFT JOIN base.taxon_xref x ON o.category = 'species' AND x.system = 'avibase'
      AND lower(x.external_id) = lower(o.concept)
    LEFT JOIN base.taxon_name nm ON o.category IN ${SPECIES_LEVEL} AND nm.authority = 'ebird-2025'
      AND nm.sci_name = o.sci_name
    GROUP BY ALL`);
  const dup = await db.count(`
    SELECT count(*) FROM (SELECT 1 FROM o_map
      GROUP BY coalesce(category, ''), coalesce(sci_name, ''), coalesce(concept, '') HAVING count(*) > 1)`);
  if (dup)
    throw new LoadError(
      `${dup} EBD names match more than one species; check base.taxon_xref and taxon_name`,
    );
  // A subspecies or form under a renamed species: take the taxon its species row matched
  await db.run(`
    UPDATE o_map SET taxon_id = sp.taxon_id
    FROM (SELECT sci_name, min(taxon_id) AS taxon_id FROM o_map
          WHERE category = 'species' AND taxon_id IS NOT NULL GROUP BY 1) sp
    WHERE o_map.category IN ${SPECIES_LEVEL} AND o_map.category <> 'species'
      AND o_map.sci_name = sp.sci_name`);

  const s = (
    await db.rows<{
      names: number;
      by_name: number;
      matched: number;
      by_concept: number;
      name_only: number;
      disagree: number;
    }>(`
      SELECT count(*)::INTEGER AS names,
             count(by_name)::INTEGER AS by_name,
             count(taxon_id)::INTEGER AS matched,
             count(*) FILTER (by_concept IS NOT NULL AND by_name IS NULL)::INTEGER AS by_concept,
             count(*) FILTER (by_concept IS NULL AND by_name IS NOT NULL)::INTEGER AS name_only,
             count(*) FILTER (by_concept <> by_name)::INTEGER AS disagree
      FROM o_map WHERE category = 'species'`)
  )[0];
  const rows = (
    await db.rows<{ total: number; unmatched: number }>(`
      SELECT sum(n)::BIGINT AS total, coalesce(sum(n) FILTER (taxon_id IS NULL), 0)::BIGINT AS unmatched
      FROM o_map`)
  )[0];
  if (!s || !rows) throw new LoadError("no names read from the observation file");
  const summary = `Species names: ${s.names}; ${s.by_name} match by eBird 2025 name alone, ${s.matched} with concept ids first (${s.by_concept} by concept id only, ${s.name_only} by name only); ${s.names - s.matched} unmatched.`;
  const log = [`  ${summary}`];
  if (s.disagree)
    log.push(
      `  warning: ${s.disagree} names match one species by concept id and another by name; the concept id wins`,
    );
  return { total: Number(rows.total), unmatchedRows: Number(rows.unmatched), note: summary, log };
}
