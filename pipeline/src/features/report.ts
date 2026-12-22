/**
 * The "what changed" report an ebd:refresh writes to pipeline/.data/ebd-reports/<release>.md
 * (docs/Parava — eBird data plan.md, "Commands"). Read it before ebd:publish.
 *
 * Compared with the previous release still in the database: species gaining or losing 'ok' per
 * feature, arrival dates moving more than a week, tables losing more than 10% of their rows, and
 * species-level eBird names newly unmatched. With one release it says so and gives counts.
 */
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Db, lit } from "../db/duck.ts";
import type { Paths } from "../db/paths.ts";
import type { Feature } from "./feature.ts";
import type { LabelledCheck, StepResult } from "./runner.ts";

/** Report thresholds. */
export const REPORT_RULES = {
  /** An arrival date moving by more days than this is listed. */
  arrivalDays: 7,
  /** A table losing more than this share of its rows is flagged. */
  rowDrop: 0.1,
  /** Species named per list before "and N more". */
  listMax: 30,
} as const;

export const reportsDir = (p: Paths): string => join(p.dataDir, "ebd-reports");
export const reportFile = (p: Paths, releaseId: string): string =>
  join(reportsDir(p), `${releaseId}.md`);

export interface Species {
  taxonId: string;
  name: string;
}

export interface ReportData {
  release: string;
  previous: string | null;
  generatedAt: string;
  only: string | null;
  steps: StepResult[];
  checks: LabelledCheck[];
  tables: { feature: string; table: string; current: number; previous: number | null }[];
  statusCounts: { feature: string; status: string; current: number; previous: number | null }[];
  statusChanges: { feature: string; gained: Species[]; lost: Species[] }[];
  arrivalMoves: {
    taxonId: string;
    name: string;
    scope: string;
    previous: number;
    current: number;
    days: number;
  }[];
  tiers: { tier: string; current: number; previous: number | null }[];
  unmatched: {
    current: number;
    /** Whether the previous release's unmatched names are still in the database. */
    previousKept: boolean;
    added: { sciName: string; nRows: number }[];
  };
  pruned: string[];
}

/** Days between two days of the year, the short way round. */
export const doyGap = (a: number, b: number): number => {
  const d = Math.abs(a - b) % 365;
  return Math.min(d, 365 - d);
};

export const dropped = (current: number, previous: number | null): boolean =>
  previous !== null && previous > 0 && current < previous * (1 - REPORT_RULES.rowDrop);

const num = (v: unknown): number => Number(v ?? 0);

/** Collect the report's numbers from the database. */
export async function gatherReport(
  db: Db,
  args: {
    releaseId: string;
    previous: string | null;
    features: readonly Feature[];
    steps: StepResult[];
    checks: LabelledCheck[];
    only?: string | null;
    pruned?: string[];
  },
): Promise<ReportData> {
  const { releaseId, previous, features } = args;
  const cur = lit(releaseId);
  const prev = previous ? lit(previous) : "NULL";

  const tables: ReportData["tables"] = [];
  for (const f of features)
    for (const t of f.tables) {
      const [r] = await db.rows<{ c: number; p: number }>(`
        SELECT count(*) FILTER (release_id = ${cur})::BIGINT AS c,
               count(*) FILTER (release_id = ${prev})::BIGINT AS p
        FROM ${t} WHERE release_id IN (${cur}, ${prev})`);
      tables.push({
        feature: f.name,
        table: t,
        current: num(r?.c),
        previous: previous ? num(r?.p) : null,
      });
    }

  const speciesFeatures = features.filter((f) => f.level === "species").map((f) => f.name);
  const statusCounts: ReportData["statusCounts"] = speciesFeatures.length
    ? (
        await db.rows<{ feature: string; status: string; c: number; p: number }>(`
          SELECT feature, status, count(*) FILTER (release_id = ${cur})::BIGINT AS c,
                 count(*) FILTER (release_id = ${prev})::BIGINT AS p
          FROM feature_status
          WHERE release_id IN (${cur}, ${prev})
            AND feature IN (${speciesFeatures.map(lit).join(", ")})
          GROUP BY ALL ORDER BY feature, status`)
      ).map((r) => ({
        feature: r.feature,
        status: r.status,
        current: num(r.c),
        previous: previous ? num(r.p) : null,
      }))
    : [];

  // Names for lists of species: the profile's eBird name, else the taxon id
  const nameSql = `coalesce(
    (SELECT max(ebd_name) FROM species_profile n WHERE n.taxon_id = x.taxon_id
       AND n.release_id IN (${cur}, ${prev})), x.taxon_id)`;

  const statusChanges: ReportData["statusChanges"] = [];
  if (previous)
    for (const f of speciesFeatures) {
      const rows = await db.rows<{ taxon_id: string; name: string; dir: string }>(`
        WITH c AS (SELECT taxon_id, status FROM feature_status WHERE release_id = ${cur} AND feature = ${lit(f)}),
             p AS (SELECT taxon_id, status FROM feature_status WHERE release_id = ${prev} AND feature = ${lit(f)}),
             x AS (SELECT coalesce(c.taxon_id, p.taxon_id) AS taxon_id,
                          CASE WHEN c.status = 'ok' AND p.status IS DISTINCT FROM 'ok' THEN 'gained'
                               WHEN p.status = 'ok' AND c.status IS DISTINCT FROM 'ok' THEN 'lost' END AS dir
                   FROM c FULL JOIN p USING (taxon_id))
        SELECT taxon_id, ${nameSql} AS name, dir FROM x WHERE dir IS NOT NULL ORDER BY name`);
      const pick = (d: string) =>
        rows.filter((r) => r.dir === d).map((r) => ({ taxonId: r.taxon_id, name: r.name }));
      statusChanges.push({ feature: f, gained: pick("gained"), lost: pick("lost") });
    }

  let arrivalMoves: ReportData["arrivalMoves"] = [];
  if (previous) {
    const rows = await db.rows<{
      taxon_id: string;
      name: string;
      scope: string;
      p: number;
      c: number;
    }>(`
      SELECT x.taxon_id, ${nameSql} AS name, x.scope, x.p, x.c FROM (
        SELECT c.taxon_id, c.scope_code AS scope, p.arrive_doy::INTEGER AS p, c.arrive_doy::INTEGER AS c
        FROM phenology c JOIN phenology p USING (taxon_id, scope_code)
        WHERE c.release_id = ${cur} AND p.release_id = ${prev}
          AND c.arrive_doy IS NOT NULL AND p.arrive_doy IS NOT NULL) x
      ORDER BY name, scope`);
    arrivalMoves = rows
      .map((r) => ({
        taxonId: r.taxon_id,
        name: r.name,
        scope: r.scope,
        previous: num(r.p),
        current: num(r.c),
        days: doyGap(num(r.p), num(r.c)),
      }))
      .filter((r) => r.days > REPORT_RULES.arrivalDays)
      .sort((a, b) => b.days - a.days);
  }

  const tiers = (
    await db.rows<{ tier: string; c: number; p: number }>(`
      SELECT data_tier AS tier, count(*) FILTER (release_id = ${cur})::BIGINT AS c,
             count(*) FILTER (release_id = ${prev})::BIGINT AS p
      FROM species_profile WHERE release_id IN (${cur}, ${prev}) GROUP BY 1 ORDER BY 1`)
  ).map((r) => ({ tier: r.tier, current: num(r.c), previous: previous ? num(r.p) : null }));

  const species = `category = 'species'`;
  const unmatchedNow = await db.count(
    `SELECT count(DISTINCT sci_name) FROM ebd_unmatched WHERE release_id = ${cur} AND ${species}`,
  );
  const previousKept =
    previous !== null &&
    (await db.count(`SELECT count(*) FROM ebd_unmatched WHERE release_id = ${prev}`)) > 0;
  const added = previousKept
    ? (
        await db.rows<{ sci_name: string; n: number }>(`
          SELECT sci_name, sum(n_rows)::BIGINT AS n FROM ebd_unmatched
          WHERE release_id = ${cur} AND ${species} AND sci_name NOT IN (
            SELECT sci_name FROM ebd_unmatched WHERE release_id = ${prev} AND ${species})
          GROUP BY 1 ORDER BY n DESC, sci_name`)
      ).map((r) => ({ sciName: r.sci_name, nRows: num(r.n) }))
    : [];

  return {
    release: releaseId,
    previous,
    generatedAt: new Date().toISOString(),
    only: args.only ?? null,
    steps: args.steps,
    checks: args.checks,
    tables,
    statusCounts,
    statusChanges,
    arrivalMoves,
    tiers,
    unmatched: { current: unmatchedNow, previousKept, added },
    pruned: args.pruned ?? [],
  };
}

const list = (xs: Species[]): string => {
  const shown = xs.slice(0, REPORT_RULES.listMax).map((s) => s.name);
  const more = xs.length - shown.length;
  return shown.join(", ") + (more > 0 ? `, and ${more} more` : "");
};

/** The report as Markdown. */
export function renderReport(d: ReportData): string {
  const L: string[] = [];
  const cmp = d.previous !== null;
  const failedChecks = d.checks.filter((c) => !c.ok);
  L.push(`# eBird refresh: ${d.release}`, "");
  L.push(`Written ${d.generatedAt}${d.only ? `, --only ${d.only}` : ""}.`, "");
  L.push(
    cmp
      ? `Compared with ${d.previous}.`
      : `Only one release in the database (${d.release}): nothing to compare with, so the counts below are absolute.`,
    "",
  );
  L.push(
    failedChecks.length
      ? `**${failedChecks.length} check(s) failed. Do not publish.**`
      : "All checks passed.",
    "",
  );

  L.push(
    "## Steps",
    "",
    "| Step | Version | Action | Rows | Seconds | Why |",
    "|---|---|---|---:|---:|---|",
  );
  for (const s of d.steps)
    L.push(
      `| ${s.feature} | ${s.version} | ${s.action} | ${s.rows ?? ""} | ${s.seconds} | ${s.why} |`,
    );
  L.push("");

  L.push("## Checks", "");
  for (const c of d.checks)
    L.push(`- ${c.ok ? "ok" : "**FAIL**"} ${c.feature} / ${c.id}: ${c.detail}`);
  L.push("");

  L.push("## Rows", "");
  if (cmp) {
    L.push("| Table | Step | Now | Before | Change |", "|---|---|---:|---:|---|");
    for (const t of d.tables) {
      const pct = t.previous
        ? `${(((t.current - t.previous) / t.previous) * 100).toFixed(1)}%`
        : "new";
      L.push(
        `| ${t.table} | ${t.feature} | ${t.current} | ${t.previous ?? ""} | ${pct}${dropped(t.current, t.previous) ? " **DROP**" : ""} |`,
      );
    }
  } else {
    L.push("| Table | Step | Rows |", "|---|---|---:|");
    for (const t of d.tables) L.push(`| ${t.table} | ${t.feature} | ${t.current} |`);
  }
  L.push("");

  L.push("## Species profile", "");
  L.push(
    d.tiers.map((t) => `${t.tier} ${t.current}${cmp ? ` (was ${t.previous})` : ""}`).join(", ") ||
      "empty",
    "",
  );

  L.push("## Feature status", "");
  if (!d.statusCounts.length) L.push("No species-level features are registered yet.", "");
  else {
    L.push(
      cmp ? "| Feature | Status | Now | Before |" : "| Feature | Status | Species |",
      cmp ? "|---|---|---:|---:|" : "|---|---|---:|",
    );
    for (const s of d.statusCounts)
      L.push(`| ${s.feature} | ${s.status} | ${s.current} |${cmp ? ` ${s.previous} |` : ""}`);
    L.push("");
  }
  if (cmp)
    for (const c of d.statusChanges) {
      if (!c.gained.length && !c.lost.length) {
        L.push(`- ${c.feature}: no species gained or lost 'ok'`);
        continue;
      }
      if (c.gained.length)
        L.push(`- ${c.feature}: ${c.gained.length} gained 'ok': ${list(c.gained)}`);
      if (c.lost.length) L.push(`- ${c.feature}: ${c.lost.length} lost 'ok': ${list(c.lost)}`);
    }
  if (cmp && d.statusChanges.length) L.push("");

  if (cmp) {
    L.push(`## Arrival dates moving more than ${REPORT_RULES.arrivalDays} days`, "");
    if (!d.arrivalMoves.length) L.push("None.", "");
    else {
      L.push("| Species | Region | Before (day) | Now (day) | Days |", "|---|---|---:|---:|---:|");
      for (const a of d.arrivalMoves.slice(0, 100))
        L.push(`| ${a.name} | ${a.scope} | ${a.previous} | ${a.current} | ${a.days} |`);
      if (d.arrivalMoves.length > 100) L.push("", `and ${d.arrivalMoves.length - 100} more`);
      L.push("");
    }
  }

  L.push("## Unmatched eBird names", "");
  L.push(
    `${d.unmatched.current} species-level names in ${d.release} match no species on the checklist.`,
  );
  if (cmp && d.unmatched.previousKept)
    L.push(
      d.unmatched.added.length
        ? `New since ${d.previous}: ${d.unmatched.added.map((u) => `${u.sciName} (${u.nRows} rows)`).join(", ")}.`
        : `None are new since ${d.previous}.`,
    );
  else if (cmp) L.push(`${d.previous}'s unmatched names are no longer in the database.`);
  L.push("");

  if (d.pruned.length)
    L.push("## Pruned", "", `Rows of ${d.pruned.join(", ")} were removed from L2 and L3.`, "");
  return `${L.join("\n")}\n`;
}

export function writeReport(p: Paths, releaseId: string, text: string): string {
  mkdirSync(reportsDir(p), { recursive: true });
  const f = reportFile(p, releaseId);
  writeFileSync(f, text);
  return f;
}

/** The report for a release, or the newest one; null when there is none. */
export function readReport(p: Paths, releaseId?: string): { file: string; text: string } | null {
  let file: string | undefined;
  if (releaseId) file = reportFile(p, releaseId);
  else {
    let names: string[] = [];
    try {
      names = readdirSync(reportsDir(p)).filter((f) => f.endsWith(".md"));
    } catch {
      return null;
    }
    const newest = names
      .map((n) => join(reportsDir(p), n))
      .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0];
    file = newest;
  }
  if (!file) return null;
  try {
    return { file, text: readFileSync(file, "utf8") };
  } catch {
    return null;
  }
}
