/**
 * Sanity checks on the release's year_vs_normal rows (any failure fails the refresh): shares in
 * range and ordered, the current year only and never inside its own normal window, labels that
 * agree with the rule, statuses that agree with the rows, and well-known birds present.
 */
import { lit } from "../../db/duck.ts";
import type { FeatureCheck, FeatureContext } from "../feature.ts";
import { labelSql, yvnWindow } from "./build.ts";
import { RULES, YVN_FEATURE, YVN_INDIA } from "./rules.ts";

/** Common tier A birds that should come out 'ok' (EBD scientific names). */
export const YVN_KNOWN = ["Corvus splendens", "Acridotheres tristis", "Psittacula krameri"];

export async function checkYearVsNormal(ctx: FeatureContext): Promise<FeatureCheck[]> {
  const { db } = ctx;
  const rel = lit(ctx.releaseId);
  const feat = lit(YVN_FEATURE);
  const out: FeatureCheck[] = [];
  const add = (id: string, ok: boolean, detail: string) =>
    out.push({ id: `${YVN_FEATURE}.${id}`, ok, detail });
  const win = await yvnWindow(ctx);
  if (!win) {
    add("window", false, "no effort_cube rows for the release");
    return out;
  }
  const bad = async (where: string) =>
    db.count(`SELECT count(*) FROM year_vs_normal WHERE release_id = ${rel} AND (${where})`);

  const values = await bad(`
    freq IS NULL OR isnan(freq) OR freq < 0 OR freq > 1
    OR normal_lo IS NULL OR isnan(normal_lo) OR normal_hi > 1
    OR NOT (normal_lo <= normal_mid AND normal_mid <= normal_hi)
    OR n_hits > n_lists OR abs(freq - n_hits::DOUBLE / n_lists) > 1e-9`);
  add("values", values === 0, `${values} rows with a share out of range or out of order`);

  const years = await bad(`year <> ${win.year} OR week48 < 1 OR week48 > ${win.throughWeek}`);
  add(
    "current-year",
    years === 0,
    `${years} rows outside ${win.year} weeks 1-${win.throughWeek} (normal ${win.normalFrom}-${win.normalTo})`,
  );

  const thin = await bad(`n_lists < ${RULES.minLists} OR n_years < ${RULES.minNormalYears}
    OR n_years > ${RULES.normalYears}`);
  add("thresholds", thin === 0, `${thin} rows below the minimum outings or normal years`);

  const labels = await bad(
    `label IS DISTINCT FROM ${labelSql("n_hits", "n_lists", "normal_lo", "normal_hi")}`,
  );
  add("labels", labels === 0, `${labels} rows whose label disagrees with the rule`);

  // Statuses agree with the rows: ok has India and a state, limited India only, others none
  const [s] = await db.rows<{ no_india: number; ok_no_state: number; limited_state: number }>(`
    WITH r AS (
      SELECT taxon_id, bool_or(scope_code = ${lit(YVN_INDIA)}) AS india,
             bool_or(scope_code <> ${lit(YVN_INDIA)}) AS state
      FROM year_vs_normal WHERE release_id = ${rel} GROUP BY ALL)
    SELECT count(*) FILTER (WHERE fs.status IN ('ok', 'limited') AND NOT coalesce(r.india, FALSE))::INTEGER AS no_india,
           count(*) FILTER (WHERE fs.status = 'ok' AND NOT coalesce(r.state, FALSE))::INTEGER AS ok_no_state,
           count(*) FILTER (WHERE fs.status = 'limited' AND coalesce(r.state, FALSE))::INTEGER AS limited_state
    FROM feature_status fs LEFT JOIN r USING (taxon_id)
    WHERE fs.release_id = ${rel} AND fs.feature = ${feat}`);
  const mism = (s?.no_india ?? 0) + (s?.ok_no_state ?? 0) + (s?.limited_state ?? 0);
  add(
    "status-rows",
    mism === 0,
    `${s?.no_india ?? 0} ok/limited without India rows, ${s?.ok_no_state ?? 0} ok without a state, ${s?.limited_state ?? 0} limited with a state`,
  );

  const notA = await db.count(`
    SELECT count(*) FROM feature_status fs JOIN species_profile p
      ON p.release_id = fs.release_id AND p.taxon_id = fs.taxon_id
    WHERE fs.release_id = ${rel} AND fs.feature = ${feat}
      AND fs.status IN ('ok', 'limited') AND p.data_tier <> ${lit(RULES.tier)}`);
  add("tier", notA === 0, `${notA} species below tier ${RULES.tier} with a result`);

  const known = await db.rows<{ ebd_name: string; status: string | null }>(`
    SELECT p.ebd_name, fs.status FROM species_profile p
    LEFT JOIN feature_status fs ON fs.release_id = p.release_id AND fs.taxon_id = p.taxon_id
      AND fs.feature = ${feat}
    WHERE p.release_id = ${rel} AND p.ebd_name IN (${YVN_KNOWN.map(lit).join(", ")})`);
  const notOk = YVN_KNOWN.filter((n) => known.find((k) => k.ebd_name === n)?.status !== "ok");
  add(
    "known-species",
    notOk.length === 0,
    notOk.length ? `not ok: ${notOk.join(", ")}` : `${YVN_KNOWN.length} common birds ok`,
  );
  return out;
}
