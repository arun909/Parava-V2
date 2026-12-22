/**
 * Sanity checks on state_species and its statuses for one release. The runner adds the
 * completeness and ok-or-limited checks on top (runner.ts).
 */

import { STATE_OCCURRENCES, type StateOccurrence } from "../../../../shared/src/state_species.ts";
import { type Db, lit } from "../../db/duck.ts";
import type { FeatureCheck } from "../feature.ts";
import { RULES, type Rules, STATE_SPECIES_FEATURE } from "./rules.ts";

/**
 * What birders know, checked on the real release (skipped for fixtures: fewer than
 * GOLDEN_MIN_SPECIES species in the profile). By eBird code; state null means the species'
 * status rather than a state's word.
 */
export const GOLDEN: readonly {
  code: string;
  state: string | null;
  expect: readonly (StateOccurrence | "too_few" | "not_applicable")[];
  why: string;
}[] = [
  { code: "houcro1", state: "IN-KL", expect: ["regular"], why: "House Crow, common resident" },
  {
    code: "indpit1",
    state: "IN-KL",
    expect: ["regular"],
    why: "Indian Pitta winters in the south",
  },
  {
    code: "indpit1",
    state: "IN-MH",
    expect: ["regular"],
    why: "Indian Pitta breeds in central India",
  },
  { code: "piecuc1", state: "IN-DL", expect: ["regular"], why: "Pied Cuckoo, monsoon visitor" },
  { code: "amufal1", state: "IN-NL", expect: ["regular"], why: "Amur Falcon passage in Nagaland" },
  { code: "lesfla1", state: "IN-GJ", expect: ["regular"], why: "Lesser Flamingo breeds in Kutch" },
  { code: "forowl1", state: "IN-MH", expect: ["regular"], why: "Forest Owlet, Melghat" },
  {
    code: "indbus1",
    state: null,
    expect: ["not_applicable"],
    why: "Great Indian Bustard, sensitive: records withheld",
  },
  {
    code: "sibcra1",
    state: "IN-RJ",
    expect: ["historical"],
    why: "Siberian Crane, gone since 2002",
  },
  { code: "pihduc1", state: null, expect: ["too_few"], why: "Pink-headed Duck, no records" },
];
export const GOLDEN_MIN_SPECIES = 1000;

export async function checkStateSpecies(
  db: Db,
  releaseId: string,
  version: string,
  r: Rules = RULES,
): Promise<FeatureCheck[]> {
  const rel = lit(releaseId);
  const out: FeatureCheck[] = [];
  const add = (id: string, ok: boolean, detail: string) =>
    out.push({ id: `${STATE_SPECIES_FEATURE}.${id}`, ok, detail });

  const words = STATE_OCCURRENCES.map(lit).join(", ");
  const v =
    (
      await db.rows<Record<string, number | string>>(`
      SELECT count(*) AS n,
        count(*) FILTER (occurrence IS NULL OR occurrence NOT IN (${words})) AS word,
        count(*) FILTER (NOT regexp_full_match(scope_code, 'IN-[A-Z0-9]+')) AS state,
        count(*) FILTER (first_year IS NULL OR last_year IS NULL OR first_year > last_year
          OR first_year < ${r.fromYear} OR last_year > year_to + 1) AS years,
        count(*) FILTER (year_to - year_from + 1 <> ${r.windowYears}) AS win,
        count(*) FILTER (years_recorded > years_judged OR years_judged > ${r.windowYears}
          OR years_recorded > years_total OR years_total > last_year - first_year + 1) AS counts,
        count(*) FILTER (freq IS NOT NULL AND (isnan(freq) OR freq < 0 OR freq > 1)) AS freq,
        count(*) FILTER (n_records < 1 OR n_lists < n_records) AS recs,
        count(*) FILTER ((occurrence = 'uncertain' AND status <> 'limited')
          OR (status = 'limited' AND occurrence NOT IN ('uncertain', 'regular'))) AS limited,
        count(*) FILTER (model_version <> ${lit(version)}) AS stale,
        count(DISTINCT year_from) AS windows
      FROM state_species WHERE release_id = ${rel}`)
    )[0] ?? {};
  const n = (k: string) => Number(v[k] ?? 0);
  add("rows", n("n") > 0, `${n("n")} species-state rows`);
  add("word", n("word") === 0, `${n("word")} rows without a known word`);
  add("state-code", n("state") === 0, `${n("state")} rows whose scope isn't a state`);
  add("years", n("years") === 0, `${n("years")} rows with years out of order or range`);
  add(
    "window",
    n("win") === 0 && n("windows") <= 1,
    `${n("windows")} windows; ${n("win")} rows of the wrong length`,
  );
  add("year-counts", n("counts") === 0, `${n("counts")} rows with impossible year counts`);
  add("freq", n("freq") === 0, `${n("freq")} rows with a share outside 0-1 or NaN`);
  add("records", n("recs") === 0, `${n("recs")} rows with impossible record counts`);
  add("limited", n("limited") === 0, `${n("limited")} rows whose status doesn't fit the word`);
  add("version", n("stale") === 0, `${n("stale")} rows at another version`);

  // Statuses agree with the profile and the rows
  const s =
    (
      await db.rows<Record<string, number | string>>(`
      SELECT
        count(*) FILTER (p.data_tier = 'none' AND f.status IN ('ok', 'limited')) AS none_with_result,
        count(*) FILTER (p.data_tier <> 'none' AND f.status = 'too_few') AS records_without,
        count(*) FILTER (coalesce(x.n, 0) > p.n_states) AS more_states,
        count(*) FILTER (coalesce(x.n, 0) > p.n_states + 1) AS far_more_states,
        count(*) AS n_species,
        count(*) FILTER (f.status = 'ok' AND coalesce(x.n_ok, 0) = 0
          OR f.status = 'limited' AND (coalesce(x.n, 0) = 0 OR x.n_ok > 0)
          OR f.status IN ('too_few', 'not_applicable') AND coalesce(x.n, 0) > 0) AS disagree
      FROM species_profile p
      JOIN feature_status f ON f.release_id = p.release_id AND f.taxon_id = p.taxon_id
        AND f.feature = ${lit(STATE_SPECIES_FEATURE)}
      LEFT JOIN (SELECT taxon_id, count(*) AS n, count(*) FILTER (status = 'ok') AS n_ok
                 FROM state_species WHERE release_id = ${rel} GROUP BY taxon_id) x
        ON x.taxon_id = p.taxon_id
      WHERE p.release_id = ${rel}`)
    )[0] ?? {};
  const m = (k: string) => Number(s[k] ?? 0);
  add(
    "status.no-records",
    m("none_with_result") === 0,
    `${m("none_with_result")} species without records have a result`,
  );
  add(
    "status.records",
    m("records_without") === 0,
    `${m("records_without")} species with records have no state row`,
  );
  add("status.rows", m("disagree") === 0, `${m("disagree")} statuses that disagree with the rows`);
  // The cube puts a shared outing where its first copy is; a copy edited to another state can
  // add one state the profile (which counts every copy) doesn't have. Allow that for a few.
  add(
    "states-vs-profile",
    m("far_more_states") === 0 && m("more_states") <= Math.max(1, 0.01 * m("n_species")),
    `${m("more_states")} species in one more state than species_profile.n_states, ${m("far_more_states")} in more`,
  );

  // Golden species, on the real release only
  const species = await db.count(`SELECT count(*) FROM species_profile WHERE release_id = ${rel}`);
  const base = await db.count(
    "SELECT count(*) FROM duckdb_databases() WHERE database_name = 'base'",
  );
  if (species < GOLDEN_MIN_SPECIES || !base) {
    add("golden", true, `skipped: ${species} species${base ? "" : ", base not attached"}`);
    return out;
  }
  for (const g of GOLDEN) {
    const [got] = await db.rows<{ w: string | null }>(
      g.state
        ? `SELECT s.occurrence AS w FROM state_species s
           JOIN base.taxon_xref x ON x.taxon_id = s.taxon_id AND x.system = 'ebird'
           WHERE s.release_id = ${rel} AND x.external_id = ${lit(g.code)} AND s.scope_code = ${lit(g.state)}`
        : `SELECT f.status AS w FROM feature_status f
           JOIN base.taxon_xref x ON x.taxon_id = f.taxon_id AND x.system = 'ebird'
           WHERE f.release_id = ${rel} AND f.feature = ${lit(STATE_SPECIES_FEATURE)}
             AND x.external_id = ${lit(g.code)}`,
    );
    const w = got?.w ?? "no row";
    add(
      `golden.${g.code}${g.state ? `.${g.state}` : ""}`,
      (g.expect as readonly string[]).includes(w),
      `${g.why}: ${w} (expected ${g.expect.join(" or ")})`,
    );
  }
  return out;
}
