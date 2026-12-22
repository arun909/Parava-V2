/** Sanity checks on a release's "Where and when" rows (region_week, cell_week, its statuses). */
import type { SensitiveRule } from "@parava/shared";
import { type Db, lit } from "../../db/duck.ts";
import type { FeatureCheck } from "../feature.ts";
import { FEATURE, type SensitiveByTaxon } from "./build.ts";
import { WHEREWHEN_RULES } from "./rules.ts";

const MONTH_DAYS = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

/** Whether a rule's dates start and end on month boundaries, so a week48 mask is exact. */
export function monthAligned(r: SensitiveRule): boolean {
  if (!r.from || !r.to) return true;
  const [, fd] = r.from.split("-").map(Number) as [number, number];
  const [tm, td] = r.to.split("-").map(Number) as [number, number];
  return fd === 1 && td >= (MONTH_DAYS[tm - 1] ?? 31) - (tm === 2 ? 1 : 0);
}

export async function wherewhenChecks(
  db: Db,
  releaseId: string,
  sensitive: SensitiveByTaxon,
): Promise<FeatureCheck[]> {
  const rel = lit(releaseId);
  const out: FeatureCheck[] = [];
  for (const t of ["cell_week", "region_week"]) {
    const bad = await db.count(`
      SELECT count(*) FROM ${t} WHERE release_id = ${rel} AND NOT (
        n_lists > 0 AND n_hits > 0 AND n_hits <= n_lists AND freq BETWEEN 0 AND 1
        AND freq_lo <= freq + 1e-9 AND freq <= freq_hi + 1e-9 AND NOT isnan(freq_lo)
        AND NOT isnan(freq_hi))`);
    out.push({
      id: `wherewhen.${t}.shares`,
      ok: bad === 0,
      detail: `${bad} rows with a share outside 0-1, an interval not around it, or more reports than outings`,
    });
  }
  const india = lit(WHEREWHEN_RULES.indiaScope);
  const [m] = await db.rows<{ mismatch: number; empty: number; ok: number }>(`
    WITH c AS (SELECT taxon_id, sum(n_hits) AS h FROM cell_week WHERE release_id = ${rel} GROUP BY 1),
         r AS (SELECT taxon_id, sum(n_hits) AS h FROM region_week
               WHERE release_id = ${rel} AND scope_code = ${india} GROUP BY 1),
         s AS (SELECT taxon_id, status FROM feature_status
               WHERE release_id = ${rel} AND feature = ${lit(FEATURE)})
    SELECT
      (SELECT count(*) FROM c FULL JOIN r USING (taxon_id) WHERE c.h IS DISTINCT FROM r.h)::INTEGER AS mismatch,
      (SELECT count(*) FROM s WHERE status IN ('ok', 'limited')
         AND taxon_id NOT IN (SELECT taxon_id FROM c))::INTEGER AS empty,
      (SELECT count(*) FROM s WHERE status = 'ok')::INTEGER AS ok`);
  out.push({
    id: "wherewhen.cells-match-india",
    ok: (m?.mismatch ?? 1) === 0,
    detail: `${m?.mismatch} species whose cell reports don't add up to their all-India reports`,
  });
  out.push({
    id: "wherewhen.results-present",
    ok: (m?.empty ?? 1) === 0 && (m?.ok ?? 0) > 0,
    detail: `${m?.ok} species ok; ${m?.empty} ok or limited without a row`,
  });
  const loose = [...sensitive].flatMap(([t, rules]) =>
    rules.filter((r) => !monthAligned(r)).map(() => t),
  );
  out.push({
    id: "wherewhen.sensitive-weeks",
    ok: loose.length === 0,
    detail: loose.length
      ? `sensitive rules not on month boundaries (the week48 effort mask would be loose): ${loose.join(", ")}`
      : "every sensitive rule starts and ends on a month boundary",
  });
  return out;
}
