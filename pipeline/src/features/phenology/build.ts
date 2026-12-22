/**
 * Arrival and departure (docs/Parava — eBird data plan.md, "Features"): phenology and
 * phenology_flag for one release, from effort_cube, detect_cube and species_profile only.
 *
 * Who gets a result: species whose SoIB movement makes them a winter, summer, passage or
 * within-India migrant (migrantKind, shared/src/migrant.ts). Residents, local and altitudinal
 * movers and 'uncertain' species are not_applicable.
 *
 * Regions: India ('IN'), each state, each 3-degree latitude band ('lat-27-30', from the 25 km
 * cell's centre) and each district. The window is the last 10 full years in the release. The
 * curve logic is compute.ts. A species is
 *   ok              at least one district passes with its year-to-year spread measured
 *   limited         only states, bands or India pass (or districts without the spread)
 *   too_few         no region passes the minimums
 *   not_applicable  not a migrant
 * and every active species gets a feature_status row. The tables hold only ok and limited rows.
 *
 * Sensitive species: the cube masks their records where eBird hides them. A state named in
 * one of their rules is left out of their curves altogether, hits and outings, so a masked
 * state can't pull a share down or fake a departure.
 */
import { migrantKind, type SensitiveRule } from "@parava/shared";
import { bandScope, NATIONAL_SCOPE, scopeKind } from "../../../../shared/src/phenology.ts";
import { cellLatSql, stateOfScopeSql } from "../../cube/rules.ts";
import { type Db, lit } from "../../db/duck.ts";
import { sensitiveOf } from "../cube.ts";
import type { FeatureContext } from "../feature.ts";
import {
  emptyCounts,
  type RegionCounts,
  type RegionResult,
  regionPhenology,
  type WeekCounts,
} from "./compute.ts";
import { PHENOLOGY_RULES, PHENOLOGY_VERSION, type PhenologyRules } from "./rules.ts";

const FEATURE = "phenology";

/** Effort or hits per region, year and week48: region → year → 48 numbers. */
type Series = Map<string, Map<number, number[]>>;

function add(s: Series, region: string, year: number, week: number, n: number): void {
  let ys = s.get(region);
  if (!ys) {
    ys = new Map();
    s.set(region, ys);
  }
  let ws = ys.get(year);
  if (!ws) {
    ws = new Array(48).fill(0);
    ys.set(year, ws);
  }
  ws[week - 1] = (ws[week - 1] ?? 0) + n;
}

/** The window: the last windowYears full years (a year is full if it has week 48 outings). */
export async function windowOf(
  db: Db,
  releaseId: string,
  rules: PhenologyRules = PHENOLOGY_RULES,
): Promise<[number, number]> {
  const last = Number(
    await db.value(
      `SELECT max(year) FROM effort_cube WHERE release_id = ${lit(releaseId)} AND week48 = 48`,
    ),
  );
  if (!Number.isFinite(last) || last <= 0)
    throw new Error(`${releaseId} has no full year in effort_cube`);
  return [last - rules.windowYears + 1, last];
}

/** Rate-usable outings, by place: districts, and state x band (the rest is summed from them). */
interface Effort {
  district: Series;
  /** 'IN-KL|lat-09-12' */
  stateBand: Series;
}

/** One row per effort_cube district (or state-only scope), band, year and week in the window. */
async function readEffort(db: Db, releaseId: string, w: [number, number]): Promise<Effort> {
  const rows = await db.rows<{
    scope_code: string;
    state: string;
    lat: number;
    year: number;
    week48: number;
    n: number;
  }>(`
    SELECT scope_code, ${stateOfScopeSql("scope_code")} AS state,
           floor(${cellLatSql("cell25")} / ${PHENOLOGY_RULES.bandDeg}) * ${PHENOLOGY_RULES.bandDeg} + 0.5 AS lat,
           year, week48, sum(n_rate)::INTEGER AS n
    FROM effort_cube
    WHERE release_id = ${lit(releaseId)} AND year BETWEEN ${w[0]} AND ${w[1]} AND n_rate > 0
    GROUP BY ALL`);
  const e: Effort = { district: new Map(), stateBand: new Map() };
  for (const r of rows) {
    const y = Number(r.year);
    const wk = Number(r.week48);
    const n = Number(r.n);
    if (r.scope_code !== r.state) add(e.district, r.scope_code, y, wk, n);
    add(e.stateBand, `${r.state}|${bandScope(Number(r.lat))}`, y, wk, n);
  }
  return e;
}

/** States, bands and India summed from state x band, leaving out `hidden` states. */
function coarse(stateBand: Series, hidden: Set<string>): Series {
  const out: Series = new Map();
  for (const [key, ys] of stateBand) {
    const [state, band] = key.split("|") as [string, string];
    if (hidden.has(state)) continue;
    for (const [y, ws] of ys)
      for (let i = 0; i < 48; i++) {
        const n = ws[i] ?? 0;
        if (!n) continue;
        add(out, state, y, i + 1, n);
        add(out, band, y, i + 1, n);
        add(out, NATIONAL_SCOPE, y, i + 1, n);
      }
  }
  return out;
}

/** States a sensitive species' rules hide it in ('all' hides every state). */
export function hiddenStates(rules: SensitiveRule[] | undefined, allStates: string[]): Set<string> {
  const out = new Set<string>();
  for (const r of rules ?? []) {
    if (r.states === "all") return new Set(allStates);
    for (const s of r.states) out.add(s);
  }
  return out;
}

/** Hits for one species by region (districts, states, bands, India), leaving out `hidden`. */
async function readHits(
  db: Db,
  releaseId: string,
  taxonId: string,
  w: [number, number],
  hidden: Set<string>,
): Promise<Series> {
  const rows = await db.rows<{
    scope_code: string;
    state: string;
    lat: number;
    year: number;
    week48: number;
    n: number;
  }>(`
    SELECT scope_code, ${stateOfScopeSql("scope_code")} AS state,
           floor(${cellLatSql("cell25")} / ${PHENOLOGY_RULES.bandDeg}) * ${PHENOLOGY_RULES.bandDeg} + 0.5 AS lat,
           year, week48, sum(hits_rate)::INTEGER AS n
    FROM detect_cube
    WHERE release_id = ${lit(releaseId)} AND taxon_id = ${lit(taxonId)}
      AND year BETWEEN ${w[0]} AND ${w[1]} AND hits_rate > 0
    GROUP BY ALL`);
  const s: Series = new Map();
  for (const r of rows) {
    if (hidden.has(r.state)) continue;
    const y = Number(r.year);
    const wk = Number(r.week48);
    const n = Number(r.n);
    if (r.scope_code !== r.state) add(s, r.scope_code, y, wk, n);
    add(s, r.state, y, wk, n);
    add(s, bandScope(Number(r.lat)), y, wk, n);
    add(s, NATIONAL_SCOPE, y, wk, n);
  }
  return s;
}

/** Counts for one region: the window's years, with the region's outings and the species' hits. */
export function regionCounts(
  scope: string,
  effort: Map<number, number[]> | undefined,
  hits: Map<number, number[]>,
  w: [number, number],
): RegionCounts {
  const years = new Map<number, WeekCounts>();
  for (let y = w[0]; y <= w[1]; y++) {
    const c = emptyCounts();
    c.lists = [...(effort?.get(y) ?? c.lists)];
    c.hits = [...(hits.get(y) ?? c.hits)];
    years.set(y, c);
  }
  return { scope, years };
}

export interface SpeciesOutcome {
  status: "ok" | "limited" | "too_few" | "not_applicable";
  reason: string | null;
  regions: RegionResult[];
}

/** A species' status from its region results (districts are scopes with two dashes). */
export function speciesStatus(
  regions: RegionResult[],
  firstFailure: string | null,
): Omit<SpeciesOutcome, "regions"> {
  const isDistrict = (s: string) => scopeKind(s) === "district";
  if (regions.some((r) => isDistrict(r.scope) && r.status === "ok"))
    return { status: "ok", reason: null };
  if (regions.length) {
    const d = regions.filter((r) => isDistrict(r.scope)).length;
    return {
      status: "limited",
      reason: d
        ? `districts lack ${PHENOLOGY_RULES.minYearsOk} years with their own estimate; state or band level`
        : "no district met the minimums; state or band level only",
    };
  }
  return {
    status: "too_few",
    reason: `no region met the minimums${firstFailure ? ` (India: ${firstFailure})` : ""}`,
  };
}

type ProfileRow = {
  taxon_id: string;
  data_tier: string;
  movement: string | null;
};

const num = (x: number | null): string => (x === null || !Number.isFinite(x) ? "NULL" : String(x));

/** Build the release's phenology rows and statuses; returns the phenology rows written. */
export async function buildPhenology(ctx: FeatureContext): Promise<number> {
  const { db, releaseId, log } = ctx;
  const rules = PHENOLOGY_RULES;
  const rel = lit(releaseId);
  const w = await windowOf(db, releaseId, rules);
  const sensitive = await sensitiveOf(ctx);
  const profile = await db.rows<ProfileRow>(
    `SELECT taxon_id, data_tier, movement FROM species_profile WHERE release_id = ${rel} ORDER BY taxon_id`,
  );
  const t0 = performance.now();
  const effort = await readEffort(db, releaseId, w);
  const allStates = [
    ...new Set([...effort.stateBand.keys()].map((k) => k.split("|")[0] as string)),
  ];
  const coarseAll = coarse(effort.stateBand, new Set());
  log(
    `    window ${w[0]}-${w[1]}; effort for ${effort.district.size} districts [${Math.round(performance.now() - t0)} ms]`,
  );

  const outcomes = new Map<string, SpeciesOutcome>();
  const kinds = new Set<string>(rules.kinds);
  let done = 0;
  for (const p of profile) {
    const kind = migrantKind(p.movement)?.kind;
    if (!kind || !kinds.has(kind)) {
      outcomes.set(p.taxon_id, {
        status: "not_applicable",
        reason: p.movement ? `not a migrant (SoIB: ${p.movement})` : "no SoIB migratory status",
        regions: [],
      });
      continue;
    }
    if (p.data_tier === "none") {
      outcomes.set(p.taxon_id, {
        status: "too_few",
        reason: "no eBird records since 2000",
        regions: [],
      });
      continue;
    }
    const hidden = hiddenStates(sensitive.get(p.taxon_id), allStates);
    if (hidden.size && hidden.size >= allStates.length) {
      outcomes.set(p.taxon_id, {
        status: "too_few",
        reason: "eBird hides its records in India (sensitive species)",
        regions: [],
      });
      continue;
    }
    const coarseEff = hidden.size ? coarse(effort.stateBand, hidden) : coarseAll;
    const hits = await readHits(db, releaseId, p.taxon_id, w, hidden);
    const regions: RegionResult[] = [];
    let indiaFailure: string | null = hits.size ? null : "no outings with it in the window";
    for (const [scope, ys] of hits) {
      const eff = coarseEff.get(scope) ?? effort.district.get(scope);
      const r = regionPhenology(regionCounts(scope, eff, ys, w), w, rules);
      if ("reason" in r) {
        if (scope === NATIONAL_SCOPE) indiaFailure = r.reason;
      } else regions.push(r);
    }
    regions.sort((a, b) => a.scope.localeCompare(b.scope));
    outcomes.set(p.taxon_id, { ...speciesStatus(regions, indiaFailure), regions });
    if (++done % 100 === 0)
      log(`    ${done} migrants [${Math.round((performance.now() - t0) / 1000)} s]`);
  }
  return writeOutcomes(db, releaseId, outcomes);
}

/** Replace the release's phenology, phenology_flag and feature_status rows in one transaction. */
export async function writeOutcomes(
  db: Db,
  releaseId: string,
  outcomes: Map<string, SpeciesOutcome>,
): Promise<number> {
  const rel = lit(releaseId);
  const v = lit(PHENOLOGY_VERSION);
  const status: string[] = [];
  const pheno: string[] = [];
  const flags: string[] = [];
  for (const [taxon, o] of outcomes) {
    const t = lit(taxon);
    status.push(
      `(${rel}, ${lit(FEATURE)}, ${t}, ${lit(o.status)}, ${o.reason === null ? "NULL" : lit(o.reason)}, ${v})`,
    );
    for (const r of o.regions) {
      const s = lit(r.scope);
      pheno.push(
        `(${rel}, ${t}, ${s}, ${num(r.arriveDoy)}, ${num(r.arriveSdDays)}, ${r.peakWeek}, ${num(r.departDoy)}, ` +
          `${num(r.departSdDays)}, ${r.yearsUsed}, ${lit(r.confidence)}, ${v}, ${lit(r.status)}, ` +
          `${num(r.arriveWeek)}, ${num(r.departWeek)}, ${num(r.second?.arriveWeek ?? null)}, ` +
          `${num(r.second?.peakWeek ?? null)}, ${num(r.second?.departWeek ?? null)}, ${r.peakFreq}, ${r.nLists}, ${r.nHits})`,
      );
      for (const f of r.flags) flags.push(`(${rel}, ${t}, ${s}, ${lit(f)}, ${v})`);
    }
  }
  const insert = async (head: string, values: string[]) => {
    for (let i = 0; i < values.length; i += 1000)
      await db.run(`${head} VALUES ${values.slice(i, i + 1000).join(", ")}`);
  };
  await db.run("BEGIN TRANSACTION");
  try {
    await db.run(`DELETE FROM phenology_flag WHERE release_id = ${rel}`);
    await db.run(`DELETE FROM phenology WHERE release_id = ${rel}`);
    await db.run(
      `DELETE FROM feature_status WHERE release_id = ${rel} AND feature = ${lit(FEATURE)}`,
    );
    await insert(
      "INSERT INTO feature_status (release_id, feature, taxon_id, status, reason, model_version)",
      status,
    );
    await insert(
      `INSERT INTO phenology (release_id, taxon_id, scope_code, arrive_doy, arrive_sd_days, peak_week,
         depart_doy, depart_sd_days, years_used, confidence, model_version, status, arrive_week,
         depart_week, second_arrive_week, second_peak_week, second_depart_week, peak_freq, n_lists, n_hits)`,
      pheno,
    );
    await insert(
      "INSERT INTO phenology_flag (release_id, taxon_id, scope_code, flag, model_version)",
      flags,
    );
    await db.run("COMMIT");
  } catch (e) {
    await db.run("ROLLBACK");
    throw e;
  }
  return pheno.length;
}
