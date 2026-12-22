/**
 * "Where and when" files from region_week, cell_week and effort_cube, in the shapes the site
 * reads (shared/src/wherewhen.ts), the same as the old build (pipeline/src/wherewhen/):
 *
 *   effort.json    the outings counted, shared by every bird (from effort_cube)
 *   {code}.json    each bird whose status is ok or limited (from cell_week and region_week)
 *   index.json     code → outings reporting it, 0 for none
 *
 * They are written to pipeline/.data/where-when/ (the folder db:export-site copies) and copied
 * to the site's public data. Only counts per cell, week and state are written, never raw eBird
 * records.
 */
import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  type CellCounts,
  type CellMonth,
  movementFromCells,
  type SensitiveRule,
  sensitiveEffect,
  sensitiveNote,
  WW_SEASON_MONTHS,
  WW_SEASONS,
  type WwEffort,
  type WwEffortFile,
  type WwFile,
  type WwIndex,
} from "@parava/shared";
import { stateOfScopeSql } from "../../cube/rules.ts";
import { type Db, lit } from "../../db/duck.ts";
import { hiddenRows, releaseYears, type SensitiveByTaxon } from "./build.ts";
import { WHEREWHEN_RULES } from "./rules.ts";

/** Rate-usable outings in the window: state, cell, week. */
export interface EffortRow {
  state: string;
  cell: string;
  week: number;
  n: number;
}

type CellMonthN = { cell: string; month: number; n: number };
export type EffortCounts = WwEffort & { cellMonths: CellMonthN[] };

const monthOf = (week: number) => Math.ceil(week / 4);
/** Where a week's season sits in a cell's counts (0 is the whole year). */
const seasonAt = (week: number) =>
  1 + WW_SEASONS.findIndex((s) => WW_SEASON_MONTHS[s].includes(monthOf(week)));

/** Count rows of (state, cell, week, n) the way the old build counted outings. */
export function countRows(rows: Iterable<EffortRow>): EffortCounts {
  const cells = new Map<string, number[]>();
  const weeks = new Array(48).fill(0) as number[];
  const states: Record<string, number[]> = {};
  const cm = new Map<string, number>();
  let total = 0;
  for (const r of rows) {
    if (r.n <= 0) continue;
    total += r.n;
    const c = cells.get(r.cell) ?? [0, 0, 0, 0, 0];
    for (const i of [0, seasonAt(r.week)]) c[i] = (c[i] ?? 0) + r.n;
    cells.set(r.cell, c);
    weeks[r.week - 1] = (weeks[r.week - 1] ?? 0) + r.n;
    const st = states[r.state] ?? new Array(12).fill(0);
    st[monthOf(r.week) - 1] += r.n;
    states[r.state] = st;
    const k = `${r.cell}|${monthOf(r.week)}`;
    cm.set(k, (cm.get(k) ?? 0) + r.n);
  }
  return {
    total,
    cells: [...cells]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([cell, n]) => [cell, ...n] as CellCounts),
    weeks,
    states,
    cellMonths: [...cm].map(([k, n]) => {
      const [cell, month] = k.split("|") as [string, string];
      return { cell, month: Number(month), n };
    }),
  };
}

/** A sensitive species' own effort: the rows where eBird hides it left out. */
export function ownEffort(rows: EffortRow[], taxonId: string, rules: SensitiveRule[]) {
  const hide = new Set(hiddenRows(new Map([[taxonId, rules]])).map(([, s, w]) => `${s}|${w}`));
  return countRows(
    rows.filter((r) => !hide.has(`*|${r.week}`) && !hide.has(`${r.state}|${r.week}`)),
  );
}

const strip = ({ cellMonths: _, ...rest }: EffortCounts): WwEffort => rest;

export async function effortRows(
  db: Db,
  releaseId: string,
  years: [number, number],
): Promise<EffortRow[]> {
  return db.rows<EffortRow & Record<string, unknown>>(`
    SELECT ${stateOfScopeSql("scope_code")} AS state, cell25 AS cell, week48::INTEGER AS week,
           sum(n_rate)::INTEGER AS n
    FROM effort_cube
    WHERE release_id = ${lit(releaseId)} AND year BETWEEN ${years[0]} AND ${years[1]} AND n_rate > 0
    GROUP BY ALL`);
}

export interface WwSpeciesRow {
  taxonId: string;
  /** eBird code: the file name. */
  code: string;
  /** SoIB movement (species_profile.movement), for movementFromCells. */
  movement: string | null;
  status: string;
}

/** One bird's file from its cell_week and region_week rows. */
export function speciesFileFrom(
  sp: WwSpeciesRow,
  cellRows: { cell: string; week: number; h: number }[],
  regionRows: { scope: string; week: number; h: number }[],
  effort: EffortCounts,
  o: {
    release: string;
    years: [number, number];
    built: string;
    rules?: SensitiveRule[];
    own?: EffortCounts;
    stateName?: (c: string) => string;
  },
): WwFile {
  const det = countRows(cellRows.map((r) => ({ state: "", cell: r.cell, week: r.week, n: r.h })));
  const weeks = new Array(48).fill(0) as number[];
  const states: Record<string, number[]> = {};
  for (const r of regionRows) {
    if (r.scope === WHEREWHEN_RULES.indiaScope) weeks[r.week - 1] = r.h;
    else {
      const st = states[r.scope] ?? new Array(12).fill(0);
      st[monthOf(r.week) - 1] += r.h;
      states[r.scope] = st;
    }
  }
  const e = o.own ?? effort;
  const d = new Map(det.cellMonths.map((r) => [`${r.cell}|${r.month}`, r.n]));
  const cm: CellMonth[] = e.cellMonths.map((x) => ({
    cell: x.cell,
    month: x.month,
    lists: x.n,
    det: d.get(`${x.cell}|${x.month}`) ?? 0,
  }));
  const file: WwFile = {
    code: sp.code,
    release: o.release,
    years: o.years,
    total: det.total,
    cells: det.cells,
    weeks,
    states,
    movement: movementFromCells(cm, sp.movement),
    built: o.built,
  };
  const rules = o.rules ?? [];
  if (rules.length) {
    const fx = sensitiveEffect(rules);
    const note = sensitiveNote(rules, o.stateName);
    if (note) file.hidden = { note, states: fx.states, weeks: fx.weeks };
    if (o.own) file.effort = strip(o.own);
  }
  return file;
}

export interface WriteResult {
  years: [number, number];
  files: number;
  moving: number;
  /** taxon id → its file's summary, for the species bundles. */
  summary: Map<string, { total: number; years: [number, number]; moves: boolean }>;
}

/**
 * Write the release's where-when folder to `outDir` (written aside, then swapped in). `species`
 * is every active species with an eBird code, with its status.
 */
export async function writeWhereWhen(
  db: Db,
  releaseId: string,
  outDir: string,
  o: {
    species: WwSpeciesRow[];
    sensitive: SensitiveByTaxon;
    stateName?: (c: string) => string;
    built?: string;
  },
): Promise<WriteResult> {
  const rel = lit(releaseId);
  const years = await releaseYears(db, releaseId);
  const release = releaseId.replace(/^ebird-ebd-/, "");
  const built = o.built ?? new Date().toISOString().slice(0, 10);
  const rows = await effortRows(db, releaseId, years);
  const effort = countRows(rows);
  const tmp = `${outDir}.tmp`;
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(tmp, { recursive: true });
  const effortFile: WwEffortFile = { ...strip(effort), release, years, built };
  writeFileSync(join(tmp, "effort.json"), JSON.stringify(effortFile));

  const index: WwIndex = { release, years, species: {} };
  const summary: WriteResult["summary"] = new Map();
  let files = 0;
  let moving = 0;
  for (const sp of o.species) {
    index.species[sp.code] = 0;
    if (sp.status !== "ok" && sp.status !== "limited") continue;
    const t = lit(sp.taxonId);
    const cellRows = await db.rows<{ cell: string; week: number; h: number }>(`
      SELECT cell25 AS cell, week48::INTEGER AS week, n_hits AS h FROM cell_week
      WHERE release_id = ${rel} AND taxon_id = ${t}`);
    const regionRows = await db.rows<{ scope: string; week: number; h: number }>(`
      SELECT scope_code AS scope, week48::INTEGER AS week, n_hits AS h FROM region_week
      WHERE release_id = ${rel} AND taxon_id = ${t}`);
    const rules = o.sensitive.get(sp.taxonId) ?? [];
    const own = rules.length ? ownEffort(rows, sp.taxonId, rules) : undefined;
    const file = speciesFileFrom(sp, cellRows, regionRows, effort, {
      release,
      years,
      built,
      rules,
      ...(own ? { own } : {}),
      ...(o.stateName ? { stateName: o.stateName } : {}),
    });
    if (file.total === 0) continue;
    index.species[sp.code] = file.total;
    writeFileSync(join(tmp, `${sp.code}.json`), JSON.stringify(file));
    files++;
    if (file.movement.ok) moving++;
    summary.set(sp.taxonId, { total: file.total, years, moves: file.movement.ok });
  }
  writeFileSync(join(tmp, "index.json"), JSON.stringify(index));
  rmSync(outDir, { recursive: true, force: true });
  renameSync(tmp, outDir);
  return { years, files, moving, summary };
}
