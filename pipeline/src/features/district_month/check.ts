/**
 * Sanity checks on a release's district calendar: values in range, best months where they
 * should be, the summary agreeing with the rows, nothing eBird hides leaking out, well-counted
 * districts all having a calendar, and a few birds whose pattern birders know.
 */
import type { SensitiveRule } from "@parava/shared";
import { DM_RULES } from "../../../../shared/src/district_month.ts";
import { stateOfScopeSql } from "../../cube/rules.ts";
import { type Db, lit } from "../../db/duck.ts";
import type { FeatureCheck } from "../feature.ts";
import { FEATURE, hiddenStates } from "./build.ts";

/**
 * Birds whose district pattern is well known, by eBird 2025 scientific name. A bird not in the
 * release's profile passes (fixtures, renames); otherwise it must be 'ok' and on at least
 * minDistricts calendars, with at least minShare of them as `local`, and when given, its best
 * months in most districts inside `bestIn`.
 */
export const KNOWN: {
  sci: string;
  en: string;
  minDistricts: number;
  local: "resident" | "visitor";
  minShare: number;
  bestIn?: number[];
}[] = [
  // Everywhere, all year
  {
    sci: "Acridotheres tristis",
    en: "Common Myna",
    minDistricts: 300,
    local: "resident",
    minShare: 0.9,
  },
  // Winter and passage visitor: best months from August to May, never the monsoon
  {
    sci: "Pastor roseus",
    en: "Rosy Starling",
    minDistricts: 150,
    local: "visitor",
    minShare: 0.95,
    bestIn: [1, 2, 3, 4, 5, 8, 9, 10, 11, 12],
  },
  // Monsoon visitor across most of India, resident in parts of the south
  {
    sci: "Clamator jacobinus",
    en: "Pied Cuckoo",
    minDistricts: 200,
    local: "visitor",
    minShare: 0.75,
  },
  // Within-India migrant: winters in the south, breeds in the north; a visitor almost everywhere
  {
    sci: "Pitta brachyura",
    en: "Indian Pitta",
    minDistricts: 150,
    local: "visitor",
    minShare: 0.9,
  },
  // Winter and passage visitor: September to May
  {
    sci: "Acrocephalus dumetorum",
    en: "Blyth's Reed Warbler",
    minDistricts: 100,
    local: "visitor",
    minShare: 0.95,
    bestIn: [1, 2, 3, 4, 5, 9, 10, 11, 12],
  },
];

export async function districtMonthChecks(
  db: Db,
  releaseId: string,
  sensitive: Map<string, SensitiveRule[]>,
): Promise<FeatureCheck[]> {
  const rel = lit(releaseId);
  const out: FeatureCheck[] = [];
  const count = (sql: string) => db.count(sql);

  const bad = await count(`
    SELECT count(*) FROM district_month WHERE release_id = ${rel} AND (
      freq IS NULL OR isnan(freq) OR freq <= 0 OR freq > 1 OR n_hits > n_lists
      OR n_lists < ${DM_RULES.minMonthLists} OR month NOT BETWEEN 1 AND 12
      OR local_status IS NULL OR local_status NOT IN ('resident', 'visitor') OR best_month IS NULL)`);
  out.push({
    id: `${FEATURE}.values`,
    ok: bad === 0,
    detail: `${bad} rows with a share outside (0, 1], too few outings, a bad month or no standing`,
  });

  const mixed = await count(`
    SELECT count(*) FROM (SELECT scope_code, taxon_id FROM district_month
      WHERE release_id = ${rel} GROUP BY ALL HAVING count(DISTINCT local_status) > 1)`);
  out.push({
    id: `${FEATURE}.one-standing`,
    ok: mixed === 0,
    detail: `${mixed} species-districts both resident and visitor`,
  });

  const noBest = await count(`
    SELECT count(*) FROM (SELECT scope_code, taxon_id FROM district_month
      WHERE release_id = ${rel} GROUP BY ALL
      HAVING max(n_hits) >= ${DM_RULES.bestMinHits} AND NOT bool_or(best_month))`);
  const badBest = await count(`
    SELECT count(*) FROM district_month
    WHERE release_id = ${rel} AND best_month AND n_hits < ${DM_RULES.bestMinHits}`);
  out.push({
    id: `${FEATURE}.best-months`,
    ok: noBest === 0 && badBest === 0,
    detail: `${noBest} species-districts with a qualifying month but no best month; ${badBest} best months below ${DM_RULES.bestMinHits} outings`,
  });

  const summaryOff = await count(`
    SELECT count(*) FROM district_month_summary s
    LEFT JOIN (SELECT scope_code, month, count(*) AS n,
                      count(*) FILTER (local_status = 'visitor') AS v
               FROM district_month WHERE release_id = ${rel} GROUP BY ALL) r USING (scope_code, month)
    WHERE s.release_id = ${rel} AND (s.n_species <> coalesce(r.n, 0)
      OR s.n_visitor <> coalesce(r.v, 0) OR s.n_resident + s.n_visitor <> s.n_species
      OR s.visitor_share < 0 OR s.visitor_share > 1)`);
  const orphanMonths = await count(`
    SELECT count(*) FROM district_month r WHERE r.release_id = ${rel} AND NOT EXISTS (
      SELECT 1 FROM district_month_summary s WHERE s.release_id = ${rel}
        AND s.scope_code = r.scope_code AND s.month = r.month)`);
  out.push({
    id: `${FEATURE}.summary`,
    ok: summaryOff === 0 && orphanMonths === 0,
    detail: `${summaryOff} summary rows disagreeing with the species rows; ${orphanMonths} species rows without a summary month`,
  });

  const hidden = hiddenStates(sensitive);
  const leakAll = hidden.everywhere.length
    ? await count(`SELECT count(*) FROM district_month WHERE release_id = ${rel}
                   AND taxon_id IN (${hidden.everywhere.map(lit).join(", ")})`)
    : 0;
  const leakState = hidden.byState.length
    ? await count(
        `SELECT count(*) FROM district_month WHERE release_id = ${rel} AND (${hidden.byState
          .map(
            ([t, s]) => `(taxon_id = ${lit(t)} AND ${stateOfScopeSql("scope_code")} = ${lit(s)})`,
          )
          .join(" OR ")})`,
      )
    : 0;
  const leakMonth = hidden.months.length
    ? await count(
        `SELECT count(*) FROM district_month WHERE release_id = ${rel} AND (${hidden.months
          .map(([t, m]) => `(taxon_id = ${lit(t)} AND month = ${m})`)
          .join(" OR ")})`,
      )
    : 0;
  const naOk = hidden.everywhere.length
    ? await count(`SELECT count(*) FROM feature_status WHERE release_id = ${rel}
                   AND feature = ${lit(FEATURE)} AND status <> 'not_applicable'
                   AND taxon_id IN (${hidden.everywhere.map(lit).join(", ")})`)
    : 0;
  out.push({
    id: `${FEATURE}.sensitive`,
    ok: leakAll === 0 && leakState === 0 && leakMonth === 0 && naOk === 0,
    detail: `${leakAll} rows for species hidden everywhere, ${leakState} in states that hide them, ${leakMonth} in months hidden across India, ${naOk} hidden-everywhere species not 'not_applicable'`,
  });

  // Every district counted in all twelve months, each with okMonthLists outings, has a calendar
  const missing = await db.rows<{ scope_code: string }>(`
    WITH y AS (SELECT max(year) AS y1 FROM effort_cube WHERE release_id = ${rel} AND week48 = 48),
    m AS (SELECT scope_code, (week48 - 1) // 4 + 1 AS month, sum(n_rate) AS n
          FROM effort_cube, y WHERE release_id = ${rel} AND scope_code LIKE '%-%-%'
            AND year BETWEEN y.y1 - ${DM_RULES.years - 1} AND y.y1 GROUP BY ALL),
    well AS (SELECT scope_code FROM m GROUP BY ALL
             HAVING count(*) = 12 AND min(n) >= ${DM_RULES.okMonthLists})
    SELECT scope_code FROM well WHERE scope_code NOT IN (
      SELECT scope_code FROM district_month_summary WHERE release_id = ${rel})`);
  const calendars = await count(
    `SELECT count(DISTINCT scope_code) FROM district_month_summary WHERE release_id = ${rel}`,
  );
  out.push({
    id: `${FEATURE}.well-counted-districts`,
    ok: missing.length === 0,
    detail: `${calendars} district calendars; ${missing.length} well-counted districts without one${
      missing.length
        ? ` (${missing
            .slice(0, 5)
            .map((m) => m.scope_code)
            .join(", ")})`
        : ""
    }`,
  });

  for (const k of KNOWN) {
    const [r] = await db.rows<{
      taxon_id: string;
      status: string | null;
      n: number;
      local_n: number;
      best_in: number;
      with_best: number;
    }>(`
      WITH t AS (SELECT taxon_id FROM species_profile
                 WHERE release_id = ${rel} AND ebd_name = ${lit(k.sci)}),
      d AS (SELECT scope_code, any_value(local_status) AS local,
                   list(month) FILTER (best_month) AS best
            FROM district_month WHERE release_id = ${rel} AND taxon_id IN (SELECT taxon_id FROM t)
            GROUP BY scope_code)
      SELECT (SELECT taxon_id FROM t) AS taxon_id,
             (SELECT status FROM feature_status WHERE release_id = ${rel} AND feature = ${lit(FEATURE)}
                AND taxon_id IN (SELECT taxon_id FROM t)) AS status,
             count(*)::INTEGER AS n,
             count(*) FILTER (local = ${lit(k.local)})::INTEGER AS local_n,
             count(*) FILTER (best IS NOT NULL AND len(best) > 0
               AND list_has_all([${(k.bestIn ?? []).join(", ")}]::INTEGER[], best::INTEGER[]))::INTEGER AS best_in,
             count(*) FILTER (best IS NOT NULL AND len(best) > 0)::INTEGER AS with_best
      FROM d`);
    if (!r?.taxon_id) {
      out.push({
        id: `${FEATURE}.known.${k.en}`,
        ok: true,
        detail: "not in this release's profile",
      });
      continue;
    }
    const share = r.n ? r.local_n / r.n : 0;
    const bestShare = r.with_best ? r.best_in / r.with_best : 0;
    const okBest = !k.bestIn || bestShare >= 0.8;
    out.push({
      id: `${FEATURE}.known.${k.en}`,
      ok: r.status === "ok" && r.n >= k.minDistricts && share >= k.minShare && okBest,
      detail: `${r.status}; ${r.n} districts (want ${k.minDistricts}+), ${Math.round(share * 100)}% ${k.local}${k.bestIn ? `, best months as expected in ${Math.round(bestShare * 100)}% of ${r.with_best}` : ""}`,
    });
  }
  return out;
}
