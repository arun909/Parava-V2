/**
 * "Where and when in India" from the eBird Basic Dataset loaded in the derived database
 * (ebd_checklist, ebd_observation; db:load ebird-ebd). See shared/src/wherewhen.ts for what
 * the numbers mean and the thresholds the site holds them to.
 *
 * Which checklists count, the same for every bird:
 *  - complete (the observer reported every species identified), so a bird not on it wasn't seen
 *  - travelling, stationary or area counts, at most 5 hours and 10 km, so a bird is pinned to a
 *    grid cell and a week (incidental and historical lists are left out); this and the line
 *    above are RATE_RULE (shared/src/ebd.ts), the same rule as ebd_checklist.rate_ok
 *  - the years asked for, with a position
 *  - copies of one shared outing (same group id) count once; the bird counts on the outing if
 *    any copy reports it
 *  - only records eBird's reviewers accepted
 *
 * For a sensitive species the places and dates where eBird hides it are left out of its own
 * denominators too (its file then carries its own `effort`), so its shares stay honest.
 */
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
  type WwFile,
} from "@parava/shared";
import { type Db, lit } from "../db/duck.ts";
import { rateOkSql } from "../db/load/common.ts";

export interface WwSpecies {
  taxonId: string;
  code: string;
  status: string | null;
}

export interface WwOptions {
  /** EBD release as shown, e.g. 'relOct-2026'. */
  release: string;
  years: [number, number];
  built: string;
  /** eBird's sensitive species rules, by eBird code. */
  sensitive: Map<string, SensitiveRule[]>;
  stateName?: (code: string) => string;
}

const seasonCase = (month: string, s: (typeof WW_SEASONS)[number]) =>
  `(CASE WHEN ${month} IN (${WW_SEASON_MONTHS[s].join(", ")}) THEN 1 ELSE 0 END)`;

/** SQL: true when eBird hides the bird at the checklist (table alias q: state, md 'MM-DD'). */
export function hiddenSql(rules: SensitiveRule[]): string {
  if (!rules.length) return "FALSE";
  return rules
    .map((r) => {
      const where = r.states === "all" ? "TRUE" : `q.state IN (${r.states.map(lit).join(", ")})`;
      if (!r.from || !r.to) return `(${where})`;
      const f = lit(r.from);
      const t = lit(r.to);
      const when =
        r.from <= r.to ? `(q.md BETWEEN ${f} AND ${t})` : `(q.md >= ${f} OR q.md <= ${t})`;
      return `(${where} AND ${when})`;
    })
    .join(" OR ");
}

/**
 * Stage the counted checklists (temp table q, one row per outing) and the outings reporting
 * each bird (temp table dq: q's columns plus taxon_id, sorted by bird so each bird's rows are
 * read together). Returns how many outings count.
 */
export async function stage(db: Db, releaseId: string, years: [number, number]): Promise<number> {
  const rel = lit(releaseId);
  await db.run(`
    CREATE OR REPLACE TEMP TABLE ql AS
    SELECT list_id, coalesce(group_id, list_id) AS g, state_code, cell25, week48, obs_date
    FROM ebd_checklist
    WHERE release_id = ${rel} AND cell25 IS NOT NULL AND ${rateOkSql()}
      AND year BETWEEN ${years[0]} AND ${years[1]}`);
  await db.run(`
    CREATE OR REPLACE TEMP TABLE q AS
    SELECT g, min(state_code) AS state, min(cell25) AS cell, min(week48) AS week,
           CAST((min(week48) + 3) // 4 AS INTEGER) AS month, strftime(min(obs_date), '%m-%d') AS md
    FROM ql GROUP BY g`);
  await db.run(`
    CREATE OR REPLACE TEMP TABLE dq AS
    SELECT d.taxon_id, q.*
    FROM (SELECT DISTINCT o.taxon_id, ql.g
          FROM ebd_observation o JOIN ql ON ql.list_id = o.list_id
          WHERE o.release_id = ${rel} AND o.approved) d
    JOIN q USING (g)
    ORDER BY d.taxon_id`);
  return db.count("SELECT count(*) FROM q");
}

type CountRow = {
  cell?: string;
  state?: string;
  week?: number;
  month?: number;
  n: number;
  winter?: number;
  summer?: number;
  monsoon?: number;
  autumn?: number;
};

/**
 * Counts over a set of outings: `from` is SQL for the rows (with q's columns), `where` an
 * extra filter. Gives the cells (all year and each season), weeks, state-months and cell-months.
 */
async function counts(
  db: Db,
  from: string,
  where: string,
): Promise<WwEffort & { cellMonths: { cell: string; month: number; n: number }[] }> {
  const w = `WHERE ${where}`;
  const cells = await db.rows<CountRow>(`
    SELECT cell, count(*)::INTEGER AS n,
           ${WW_SEASONS.map((s) => `sum(${seasonCase("month", s)})::INTEGER AS ${s}`).join(", ")}
    FROM ${from} ${w} GROUP BY cell ORDER BY cell`);
  const weeks = await db.rows<CountRow>(
    `SELECT week, count(*)::INTEGER AS n FROM ${from} ${w} GROUP BY week`,
  );
  const states = await db.rows<CountRow>(
    `SELECT state, month, count(*)::INTEGER AS n FROM ${from} ${w} GROUP BY state, month`,
  );
  const cellMonths = await db.rows<{ cell: string; month: number; n: number }>(
    `SELECT cell, month, count(*)::INTEGER AS n FROM ${from} ${w} GROUP BY cell, month`,
  );
  const wk = new Array(48).fill(0);
  for (const r of weeks) wk[(r.week as number) - 1] = r.n;
  const st: Record<string, number[]> = {};
  for (const r of states) {
    const row = st[r.state as string] ?? new Array(12).fill(0);
    row[(r.month as number) - 1] = r.n;
    st[r.state as string] = row;
  }
  return {
    total: cells.reduce((s, c) => s + c.n, 0),
    cells: cells.map(
      (c) => [c.cell as string, c.n, ...WW_SEASONS.map((s) => c[s] as number)] as CellCounts,
    ),
    weeks: wk,
    states: st,
    cellMonths,
  };
}

/** The checklists counted for every bird (where-when/effort.json, without release and dates). */
export async function sharedEffort(db: Db): Promise<WwEffort & { cellMonths: CellMonthN[] }> {
  return counts(db, "q", "TRUE");
}

type CellMonthN = { cell: string; month: number; n: number };

const joinCellMonths = (effort: CellMonthN[], det: CellMonthN[]): CellMonth[] => {
  const d = new Map(det.map((r) => [`${r.cell}|${r.month}`, r.n]));
  return effort.map((e) => ({
    cell: e.cell,
    month: e.month,
    lists: e.n,
    det: d.get(`${e.cell}|${e.month}`) ?? 0,
  }));
};

/** One bird's file, or null when no counted checklist reports it. */
export async function speciesFile(
  db: Db,
  sp: WwSpecies,
  shared: Awaited<ReturnType<typeof sharedEffort>>,
  o: WwOptions,
): Promise<WwFile | null> {
  const rules = o.sensitive.get(sp.code) ?? [];
  const hidden = hiddenSql(rules);
  const det = await counts(db, "dq AS q", `q.taxon_id = ${lit(sp.taxonId)} AND NOT (${hidden})`);
  if (det.total === 0) return null;
  let effort: (WwEffort & { cellMonths: CellMonthN[] }) | undefined;
  if (rules.length) effort = await counts(db, "q", `NOT (${hidden})`);
  const e = effort ?? shared;
  const fx = rules.length ? sensitiveEffect(rules) : null;
  const note = rules.length ? sensitiveNote(rules, o.stateName) : null;
  const file: WwFile = {
    code: sp.code,
    release: o.release,
    years: o.years,
    total: det.total,
    cells: det.cells,
    weeks: det.weeks,
    states: det.states,
    movement: movementFromCells(joinCellMonths(e.cellMonths, det.cellMonths), sp.status),
    built: o.built,
  };
  if (fx && note) file.hidden = { note, states: fx.states, weeks: fx.weeks };
  if (effort) {
    const { cellMonths: _, ...rest } = effort;
    file.effort = rest;
  }
  return file;
}
