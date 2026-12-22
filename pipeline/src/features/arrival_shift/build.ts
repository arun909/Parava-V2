/**
 * Arrival shift (docs/Parava — eBird data plan.md, "Features"): region_year_week,
 * arrival_shift and arrival_shift_year for one release, from effort_cube, detect_cube,
 * species_profile and the phenology feature's rows.
 *
 * Who gets a result: species phenology gave a result (ok or limited) that are tier A or B.
 * The regions are phenology's state and latitude band rows that have a season
 * (an arrival week); each is measured again year by year over every year from firstYear,
 * with the same threshold, smoothing and framing as phenology (compute.ts). Years that fail
 * the minimum samples drop out, so the sparse early years leave by themselves. A species is
 *   ok              at least one region has a trend over enough years and a long enough span
 *   limited         only shorter trends
 *   too_few         tier C or none, phenology too_few, or no region with enough years
 *   not_applicable  phenology not_applicable (not a migrant), or present all year everywhere
 * and every active species gets a feature_status row. The tables hold only ok and limited rows.
 *
 * Sensitive species: as in phenology, a state named in one of their rules is left out of
 * their counts altogether, hits and outings.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bandScope, PHENOLOGY_BAND_DEG, scopeKind } from "../../../../shared/src/phenology.ts";
import { cellLatSql, stateOfScopeSql } from "../../cube/rules.ts";
import { type Db, lit } from "../../db/duck.ts";
import { sensitiveOf } from "../cube.ts";
import type { FeatureContext } from "../feature.ts";
import { hiddenStates, regionCounts } from "../phenology/build.ts";
import { type RegionShift, regionShift, type Season } from "./compute.ts";
import {
  ARRIVAL_SHIFT_RULES,
  ARRIVAL_SHIFT_VERSION,
  type ArrivalShiftRules,
  ARRIVAL_SHIFT_FEATURE as FEATURE,
} from "./rules.ts";

/** Counts per region, year and week48: region → year → 48 numbers. */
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

/**
 * The years: firstYear to the release's last year with data (so a winter frame starting in
 * the last full year can reach into the next January), and the last full year (one with
 * week 48 outings), the last year an arrival may be labelled with.
 */
export async function yearsOf(
  db: Db,
  releaseId: string,
  rules: ArrivalShiftRules = ARRIVAL_SHIFT_RULES,
): Promise<{ window: [number, number]; lastFull: number }> {
  const [r] = await db.rows<{ last: number | null; full: number | null }>(`
    SELECT max(year)::INTEGER AS last, max(year) FILTER (week48 = 48)::INTEGER AS full
    FROM effort_cube WHERE release_id = ${lit(releaseId)}`);
  const full = Number(r?.full);
  if (!Number.isFinite(full) || full <= 0)
    throw new Error(`${releaseId} has no full year in effort_cube`);
  return { window: [rules.firstYear, Number(r?.last)], lastFull: full };
}

const placeSql = `${stateOfScopeSql("scope_code")} AS state,
  floor(${cellLatSql("cell25")} / ${PHENOLOGY_BAND_DEG}) * ${PHENOLOGY_BAND_DEG} + 0.5 AS lat`;

type PlaceRow = { state: string; lat: number; year: number; week48: number; n: number };

/** Rate-usable outings by state x band ('IN-KL|lat-09-12'), year and week. */
async function readEffort(db: Db, releaseId: string, w: [number, number]): Promise<Series> {
  const rows = await db.rows<PlaceRow>(`
    SELECT ${placeSql}, year, week48, sum(n_rate)::INTEGER AS n FROM effort_cube
    WHERE release_id = ${lit(releaseId)} AND year BETWEEN ${w[0]} AND ${w[1]} AND n_rate > 0
    GROUP BY ALL`);
  const s: Series = new Map();
  for (const r of rows)
    add(s, `${r.state}|${bandScope(Number(r.lat))}`, Number(r.year), Number(r.week48), Number(r.n));
  return s;
}

/** States and bands summed from state x band, leaving out `hidden` states. */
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
      }
  }
  return out;
}

/** One species' hits by state and band, leaving out `hidden` states. */
async function readHits(
  db: Db,
  releaseId: string,
  taxonId: string,
  w: [number, number],
  hidden: Set<string>,
): Promise<Series> {
  const rows = await db.rows<PlaceRow>(`
    SELECT ${placeSql}, year, week48, sum(hits_rate)::INTEGER AS n FROM detect_cube
    WHERE release_id = ${lit(releaseId)} AND taxon_id = ${lit(taxonId)}
      AND year BETWEEN ${w[0]} AND ${w[1]} AND hits_rate > 0
    GROUP BY ALL`);
  const s: Series = new Map();
  for (const r of rows) {
    if (hidden.has(r.state)) continue;
    const y = Number(r.year);
    const wk = Number(r.week48);
    const n = Number(r.n);
    add(s, r.state, y, wk, n);
    add(s, bandScope(Number(r.lat)), y, wk, n);
  }
  return s;
}

export interface RegionOutcome extends RegionShift {
  scope: string;
  season: "main" | "second";
  arriveWeek: number;
  /** Raw calendar-year counts for the arrival years, for region_year_week. */
  weekly: Map<number, { lists: number[]; hits: number[] }>;
}

export interface SpeciesOutcome {
  status: "ok" | "limited" | "too_few" | "not_applicable";
  reason: string | null;
  regions: RegionOutcome[];
}

/** A species' status from its region results. */
export function speciesStatus(
  regions: RegionOutcome[],
  firstFailure: string | null,
): Omit<SpeciesOutcome, "regions"> {
  if (regions.some((r) => r.status === "ok")) return { status: "ok", reason: null };
  if (regions.length)
    return {
      status: "limited",
      reason: `no region has ${ARRIVAL_SHIFT_RULES.trend.minYearsOk} years with an arrival over ${ARRIVAL_SHIFT_RULES.trend.minSpanOk} years`,
    };
  return {
    status: "too_few",
    reason: `no region has ${ARRIVAL_SHIFT_RULES.trend.minYears} years with an arrival${firstFailure ? ` (${firstFailure})` : ""}`,
  };
}

type ProfileRow = {
  taxon_id: string;
  data_tier: string;
  pheno_status: string | null;
  pheno_reason: string | null;
};
type PhenoRow = {
  taxon_id: string;
  scope_code: string;
  arrive_week: number | null;
  peak_week: number;
  depart_week: number | null;
  second_arrive_week: number | null;
  second_peak_week: number | null;
  second_depart_week: number | null;
};

/** A phenology row's seasons: the main one, and the second when flagged two_peaks. */
export function seasonsOf(r: PhenoRow): { season: "main" | "second"; s: Season }[] {
  const out: { season: "main" | "second"; s: Season }[] = [];
  if (r.arrive_week !== null && r.depart_week !== null)
    out.push({
      season: "main",
      s: {
        arriveWeek: Number(r.arrive_week),
        peakWeek: Number(r.peak_week),
        departWeek: Number(r.depart_week),
      },
    });
  if (r.second_arrive_week !== null && r.second_depart_week !== null)
    out.push({
      season: "second",
      s: {
        arriveWeek: Number(r.second_arrive_week),
        peakWeek: Number(r.second_peak_week ?? r.second_arrive_week),
        departWeek: Number(r.second_depart_week),
      },
    });
  return out;
}

/** Build the release's arrival shift rows and statuses; returns the arrival_shift rows written. */
export async function buildArrivalShift(ctx: FeatureContext): Promise<number> {
  const { db, releaseId, log } = ctx;
  const rules = ARRIVAL_SHIFT_RULES;
  const rel = lit(releaseId);
  const { window: w, lastFull } = await yearsOf(db, releaseId, rules);
  const profile = await db.rows<ProfileRow>(`
    SELECT sp.taxon_id, sp.data_tier, s.status AS pheno_status, s.reason AS pheno_reason
    FROM species_profile sp LEFT JOIN feature_status s ON s.release_id = sp.release_id
      AND s.taxon_id = sp.taxon_id AND s.feature = 'phenology'
    WHERE sp.release_id = ${rel} ORDER BY sp.taxon_id`);
  if (!profile.some((p) => p.pheno_status !== null))
    throw new Error(`arrival_shift needs phenology built for ${releaseId}`);
  const phenoRows = new Map<string, PhenoRow[]>();
  for (const r of await db.rows<PhenoRow>(`
    SELECT taxon_id, scope_code, arrive_week, peak_week, depart_week, second_arrive_week,
           second_peak_week, second_depart_week FROM phenology
    WHERE release_id = ${rel} ORDER BY taxon_id, scope_code`)) {
    if (!(rules.scopeKinds as readonly string[]).includes(scopeKind(r.scope_code))) continue;
    const list = phenoRows.get(r.taxon_id) ?? [];
    list.push(r);
    phenoRows.set(r.taxon_id, list);
  }
  const sensitive = await sensitiveOf(ctx);
  const t0 = performance.now();
  const stateBand = await readEffort(db, releaseId, w);
  const allStates = [...new Set([...stateBand.keys()].map((k) => k.split("|")[0] as string))];
  const coarseAll = coarse(stateBand, new Set());
  log(`    years ${w[0]}-${lastFull} (data to ${w[1]}) [${Math.round(performance.now() - t0)} ms]`);

  const outcomes = new Map<string, SpeciesOutcome>();
  const tiers = new Set<string>(rules.tiers);
  let done = 0;
  for (const p of profile) {
    const set = (status: SpeciesOutcome["status"], reason: string) =>
      outcomes.set(p.taxon_id, { status, reason, regions: [] });
    if (p.pheno_status === "not_applicable") {
      set("not_applicable", p.pheno_reason ?? "not a migrant");
      continue;
    }
    if (!tiers.has(p.data_tier)) {
      set(
        "too_few",
        p.data_tier === "none"
          ? "no eBird records since 2000"
          : `data tier ${p.data_tier}: fewer than 100 records`,
      );
      continue;
    }
    if (p.pheno_status !== "ok" && p.pheno_status !== "limited") {
      set("too_few", "no arrival and departure result");
      continue;
    }
    const pheno = phenoRows.get(p.taxon_id) ?? [];
    const seasons = pheno.filter((r) => r.arrive_week !== null);
    if (!seasons.length) {
      if (pheno.length) set("not_applicable", "present all year in every region: no arrival");
      else set("too_few", "arrival and departure only at district level");
      continue;
    }
    const hidden = hiddenStates(sensitive.get(p.taxon_id), allStates);
    const coarseEff = hidden.size ? coarse(stateBand, hidden) : coarseAll;
    const hits = await readHits(db, releaseId, p.taxon_id, w, hidden);
    const regions: RegionOutcome[] = [];
    let firstFailure: string | null = null;
    for (const row of seasons) {
      const ys = hits.get(row.scope_code);
      if (!ys) continue;
      const counts = regionCounts(row.scope_code, coarseEff.get(row.scope_code), ys, w);
      for (const { season, s } of seasonsOf(row)) {
        const r = regionShift(counts.years, w, lastFull, s, rules);
        if ("reason" in r) {
          firstFailure ??= `${row.scope_code}: ${r.reason}`;
          continue;
        }
        const weekly = new Map<number, { lists: number[]; hits: number[] }>();
        for (const y of r.years) {
          const c = counts.years.get(y.year);
          if (c) weekly.set(y.year, c);
        }
        regions.push({ ...r, scope: row.scope_code, season, arriveWeek: s.arriveWeek, weekly });
      }
    }
    outcomes.set(p.taxon_id, { ...speciesStatus(regions, firstFailure), regions });
    if (++done % 100 === 0)
      log(`    ${done} species [${Math.round((performance.now() - t0) / 1000)} s]`);
  }
  return writeOutcomes(db, releaseId, outcomes);
}

/** Replace the release's rows in the three tables and feature_status in one transaction. */
export async function writeOutcomes(
  db: Db,
  releaseId: string,
  outcomes: Map<string, SpeciesOutcome>,
): Promise<number> {
  const rel = lit(releaseId);
  const v = lit(ARRIVAL_SHIFT_VERSION);
  const status: string[] = [];
  const shift: string[] = [];
  const years: string[] = [];
  const weekly: string[] = [];
  for (const [taxon, o] of outcomes) {
    const t = lit(taxon);
    status.push(
      `(${rel}, ${lit(FEATURE)}, ${t}, ${lit(o.status)}, ${o.reason === null ? "NULL" : lit(o.reason)}, ${v})`,
    );
    // region_year_week: one copy per region and year across both seasons, at the best status
    const regionYears = new Map<string, { lists: number[]; hits: number[]; ok: boolean }>();
    for (const r of o.regions) {
      const s = lit(r.scope);
      const st = lit(r.status);
      const se = lit(r.season);
      shift.push(
        `(${rel}, ${t}, ${s}, ${se}, ${r.arriveWeek}, ${r.yearFrom}, ${r.yearTo}, ${r.years.length}, ` +
          `${r.daysPerDecade}, ${r.daysPerDecadeLo}, ${r.daysPerDecadeHi}, ${v}, ${st})`,
      );
      for (const y of r.years)
        years.push(
          `(${rel}, ${t}, ${s}, ${se}, ${y.year}, ${y.week}, ${y.offsetDays}, ${y.minLists}, ${y.peakHits}, ${v}, ${st})`,
        );
      for (const [y, c] of r.weekly) {
        const key = `${r.scope}|${y}`;
        const had = regionYears.get(key);
        regionYears.set(key, { ...c, ok: (had?.ok ?? false) || r.status === "ok" });
      }
    }
    for (const [key, c] of regionYears) {
      const [scope, y] = key.split("|") as [string, string];
      for (let i = 0; i < 48; i++) {
        const l = c.lists[i] ?? 0;
        if (!l) continue;
        const h = c.hits[i] ?? 0;
        weekly.push(
          `${taxon},${scope},${y},${i + 1},${l},${h},${h / l},${c.ok ? "ok" : "limited"}`,
        );
      }
    }
  }
  const insert = async (head: string, values: string[]) => {
    for (let i = 0; i < values.length; i += 2000)
      await db.run(`${head} VALUES ${values.slice(i, i + 2000).join(", ")}`);
  };
  const tmp = mkdtempSync(join(tmpdir(), "parava-arrival-shift-"));
  const csv = join(tmp, "region_year_week.csv");
  await db.run("BEGIN TRANSACTION");
  try {
    for (const table of ["region_year_week", "arrival_shift_year", "arrival_shift"])
      await db.run(`DELETE FROM ${table} WHERE release_id = ${rel}`);
    await db.run(
      `DELETE FROM feature_status WHERE release_id = ${rel} AND feature = ${lit(FEATURE)}`,
    );
    await insert(
      "INSERT INTO feature_status (release_id, feature, taxon_id, status, reason, model_version)",
      status,
    );
    await insert(
      `INSERT INTO arrival_shift (release_id, taxon_id, scope_code, season, arrive_week, year_from,
         year_to, n_years, days_per_decade, days_per_decade_lo, days_per_decade_hi, model_version, status)`,
      shift,
    );
    await insert(
      `INSERT INTO arrival_shift_year (release_id, taxon_id, scope_code, season, year, arrive_week,
         offset_days, min_lists, peak_hits, model_version, status)`,
      years,
    );
    // ~1M weekly rows: through a CSV file, far faster than VALUES lists
    writeFileSync(csv, `${weekly.join("\n")}\n`);
    await db.run(`INSERT INTO region_year_week (release_id, taxon_id, scope_code, year, week48,
        n_lists, n_hits, freq, model_version, status)
      SELECT ${rel}, taxon_id, scope_code, year, week48, n_lists, n_hits, freq, ${v}, status
      FROM read_csv(${lit(csv)}, header = false, columns = {'taxon_id': 'TEXT', 'scope_code': 'TEXT',
        'year': 'SMALLINT', 'week48': 'SMALLINT', 'n_lists': 'INTEGER', 'n_hits': 'INTEGER',
        'freq': 'DOUBLE', 'status': 'TEXT'})`);
    await db.run("COMMIT");
  } catch (e) {
    await db.run("ROLLBACK");
    throw e;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  return shift.length;
}
