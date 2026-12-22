/**
 * Sanity checks on the L2 cube and species_profile for one release (cube:build runs them):
 *
 *   bun run cube:check [release_id]      read-only
 *
 * Needs the active species staged as cube_taxa (stageTaxa) for the profile check.
 */
import type { SensitiveRule } from "@parava/shared";
import { type Db, lit } from "../db/duck.ts";
import { hiddenSql } from "../wherewhen/compute.ts";
import { stateOfScopeSql } from "./rules.ts";

export interface CubeCheck {
  id: string;
  ok: boolean;
  detail: string;
}

export interface CubeReport {
  checks: CubeCheck[];
  tiers: Record<string, number>;
  movement: Record<string, number>;
  /** Active species with no eBird record since 2000. */
  none: number;
}

export const failed = (r: CubeReport): CubeCheck[] => r.checks.filter((c) => !c.ok);

export async function cubeChecks(
  db: Db,
  releaseId: string,
  sensitive: Map<string, SensitiveRule[]>,
): Promise<CubeReport> {
  const rel = lit(releaseId);
  const checks: CubeCheck[] = [];
  const add = (id: string, ok: boolean, detail: string) => checks.push({ id, ok, detail });
  const n = (sql: string) => db.count(sql);

  // Outings: every group_key once, less those whose first copy has no cell, district or date
  const outings = await db.rows<{ groups: number; left_out: number }>(`
    SELECT count(*)::BIGINT AS groups,
           count(*) FILTER (p.cell25 IS NULL OR p.scope_code IS NULL OR p.obs_date IS NULL)::BIGINT AS left_out
    FROM (SELECT arg_min({'cell25': cell25, 'scope_code': scope_code, 'obs_date': obs_date}, list_id) AS p
          FROM ebd_checklist WHERE release_id = ${rel} GROUP BY group_key)`);
  const { groups = 0, left_out = 0 } = outings[0] ?? {};
  const sumAll = await n(
    `SELECT coalesce(sum(n_all), 0) FROM effort_cube WHERE release_id = ${rel}`,
  );
  add(
    "effort.outings",
    Number(sumAll) === Number(groups) - Number(left_out),
    `sum n_all ${sumAll} = ${groups} outings - ${left_out} left out for lacking a cell`,
  );
  const sumRate = await n(
    `SELECT coalesce(sum(n_rate), 0) FROM effort_cube WHERE release_id = ${rel}`,
  );
  add("effort.rate<=all", Number(sumRate) <= Number(sumAll), `sum n_rate ${sumRate}`);

  const orphans = await n(`
    SELECT count(*) FROM detect_cube d
    WHERE d.release_id = ${rel} AND NOT EXISTS (
      SELECT 1 FROM effort_cube e WHERE e.release_id = d.release_id AND e.scope_code = d.scope_code
        AND e.cell25 = d.cell25 AND e.year = d.year AND e.week48 = d.week48)`);
  add("detect.key-in-effort", orphans === 0, `${orphans} detect rows with no effort row`);

  const bad = (
    await db.rows<{ rate: number; all: number; ra: number; dates: number; neg: number }>(`
      SELECT count(*) FILTER (d.hits_rate > e.n_rate)::BIGINT AS rate,
             count(*) FILTER (d.hits_all > e.n_all)::BIGINT AS "all",
             count(*) FILTER (d.hits_rate > d.hits_all)::BIGINT AS ra,
             count(*) FILTER (d.first_date > d.last_date OR year(d.first_date) <> d.year)::BIGINT AS dates,
             count(*) FILTER (d.hits_all < 1 OR d.n_breeding > d.hits_all OR d.max_count < 0)::BIGINT AS neg
      FROM detect_cube d JOIN effort_cube e USING (release_id, scope_code, cell25, year, week48)
      WHERE d.release_id = ${rel}`)
  )[0] ?? { rate: 0, all: 0, ra: 0, dates: 0, neg: 0 };
  add("detect.hits_rate<=n_rate", Number(bad.rate) === 0, `${bad.rate} rows`);
  add("detect.hits_all<=n_all", Number(bad.all) === 0, `${bad.all} rows`);
  add("detect.hits_rate<=hits_all", Number(bad.ra) === 0, `${bad.ra} rows`);
  add("detect.dates", Number(bad.dates) === 0, `${bad.dates} rows with dates out of order or year`);
  add("detect.values", Number(bad.neg) === 0, `${bad.neg} rows with impossible values`);

  // One profile row per active species, and nothing else
  const prof = (
    await db.rows<{ active: number; rows: number; matched: number; extra: number }>(`
      SELECT (SELECT count(*) FROM cube_taxa)::BIGINT AS active,
             (SELECT count(*) FROM species_profile WHERE release_id = ${rel})::BIGINT AS rows,
             (SELECT count(*) FROM species_profile p JOIN cube_taxa USING (taxon_id)
              WHERE p.release_id = ${rel})::BIGINT AS matched,
             (SELECT count(*) FROM species_profile p WHERE p.release_id = ${rel}
                AND p.taxon_id NOT IN (SELECT taxon_id FROM cube_taxa))::BIGINT AS extra`)
  )[0] ?? { active: 0, rows: 0, matched: 0, extra: 0 };
  add(
    "profile.one-per-active",
    Number(prof.rows) === Number(prof.active) &&
      Number(prof.matched) === Number(prof.active) &&
      Number(prof.extra) === 0,
    `${prof.rows} rows for ${prof.active} active species (${prof.extra} not active)`,
  );
  const noTier = await n(`
    SELECT count(*) FROM species_profile p WHERE p.release_id = ${rel}
      AND ((p.data_tier = 'none') <> (p.n_records = 0)
        OR (p.n_records > 0 AND (p.ebd_name IS NULL OR p.first_year IS NULL OR p.n_states = 0)))`);
  add("profile.tier-consistent", noTier === 0, `${noTier} rows whose tier, name or years disagree`);
  const detectSpecies = await n(`
    SELECT count(DISTINCT d.taxon_id) FROM detect_cube d
    LEFT JOIN species_profile p ON p.release_id = d.release_id AND p.taxon_id = d.taxon_id
    WHERE d.release_id = ${rel} AND (p.taxon_id IS NULL OR p.data_tier = 'none')`);
  add(
    "profile.covers-detect",
    detectSpecies === 0,
    `${detectSpecies} species in detect_cube missing or 'none' in species_profile`,
  );

  // Sensitive species: no detect row on a hidden state and date (first or last date of the row)
  let leaks = 0;
  for (const [taxon, rules] of sensitive) {
    if (!rules.length) continue;
    leaks += await n(`
      SELECT count(*) FROM (
        SELECT ${stateOfScopeSql("scope_code")} AS state, strftime(first_date, '%m-%d') AS md
        FROM detect_cube WHERE release_id = ${rel} AND taxon_id = ${lit(taxon)}
        UNION ALL
        SELECT ${stateOfScopeSql("scope_code")}, strftime(last_date, '%m-%d')
        FROM detect_cube WHERE release_id = ${rel} AND taxon_id = ${lit(taxon)}) q
      WHERE ${hiddenSql(rules)}`);
  }
  add("detect.sensitive-masked", leaks === 0, `${leaks} detect rows on hidden places and dates`);

  const tiers = Object.fromEntries(
    (
      await db.rows<{ k: string; n: number }>(
        `SELECT data_tier AS k, count(*)::INTEGER AS n FROM species_profile WHERE release_id = ${rel} GROUP BY 1 ORDER BY 1`,
      )
    ).map((r) => [r.k, r.n]),
  );
  const movement = Object.fromEntries(
    (
      await db.rows<{ k: string; n: number }>(
        `SELECT coalesce(movement, '(none)') AS k, count(*)::INTEGER AS n FROM species_profile
         WHERE release_id = ${rel} GROUP BY 1 ORDER BY 2 DESC`,
      )
    ).map((r) => [r.k, r.n]),
  );
  return { checks, tiers, movement, none: tiers.none ?? 0 };
}

export function printReport(r: CubeReport, log: (s: string) => void = console.log): void {
  for (const c of r.checks) log(`  ${c.ok ? "ok  " : "FAIL"} ${c.id}: ${c.detail}`);
  log(
    `  tiers: ${Object.entries(r.tiers)
      .map(([k, v]) => `${k} ${v}`)
      .join(", ")}`,
  );
  log(`  no eBird record since 2000: ${r.none}`);
  log(
    `  movement: ${Object.entries(r.movement)
      .map(([k, v]) => `${k} ${v}`)
      .join(", ")}`,
  );
}

if (import.meta.main) {
  const { defaultPaths } = await import("../db/paths.ts");
  const { openDerived, pickRelease, readSensitive, sensitiveByTaxon, stageTaxa } = await import(
    "./build.ts"
  );
  const db = await openDerived(defaultPaths(), { readOnly: true });
  try {
    const releaseId = await pickRelease(db, process.argv[2]);
    await stageTaxa(db);
    const report = await cubeChecks(db, releaseId, await sensitiveByTaxon(db, readSensitive()));
    console.log(`cube:check ${releaseId}`);
    printReport(report);
    if (failed(report).length) process.exitCode = 1;
  } finally {
    db.close();
  }
}
