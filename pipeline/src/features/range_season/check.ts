/**
 * Sanity checks on "Two homes" (range_season) for one release: shares in range and not NaN,
 * every active species with a status, every result species with places in both seasons, and,
 * on the real release, the golden species from the plan (Indian Pitta has distinct ranges with
 * the summer one further north; House Crow, a resident, gets none).
 */
import { type Db, lit } from "../../db/duck.ts";
import type { FeatureCheck, FeatureContext } from "../feature.ts";
import { FEATURE_NAME, RANGE_SEASON_VERSION } from "./rules.ts";

/** Golden species, by EBD name; skipped when the release doesn't have them (fixtures). */
export const GOLDEN = {
  indianPitta: "Pitta brachyura",
  houseCrow: "Corvus splendens",
} as const;

export async function rangeSeasonChecks(db: Db, releaseId: string): Promise<FeatureCheck[]> {
  const rel = lit(releaseId);
  const out: FeatureCheck[] = [];
  const add = (id: string, ok: boolean, detail: string) =>
    out.push({ id: `${FEATURE_NAME}.${id}`, ok, detail });
  const n = (sql: string) => db.count(sql);

  const missing = await n(`
    SELECT count(*) FROM species_profile p WHERE p.release_id = ${rel} AND NOT EXISTS (
      SELECT 1 FROM feature_status s WHERE s.release_id = ${rel} AND s.feature = ${lit(FEATURE_NAME)}
        AND s.taxon_id = p.taxon_id AND s.model_version = ${lit(RANGE_SEASON_VERSION)})`);
  add("status-every-species", missing === 0, `${missing} active species without a status`);

  const badShare = await n(`
    SELECT (SELECT count(*) FROM range_season WHERE release_id = ${rel} AND (
              isnan(freq) OR freq < 0 OR freq > 1 OR n_hits > n_lists OR n_hits < 0 OR n_breeding < 0))
         + (SELECT count(*) FROM range_season_district WHERE release_id = ${rel} AND (
              isnan(freq) OR freq < 0 OR freq > 1 OR n_hits > n_lists OR n_hits < 0 OR n_breeding < 0))`);
  add("shares-in-range", badShare === 0, `${badShare} place rows with a share outside 0-1 or NaN`);

  const badSpecies = await n(`
    SELECT count(*) FROM range_season_species WHERE release_id = ${rel} AND (
      overlap IS NULL OR isnan(overlap) OR overlap < 0 OR overlap > 1
      OR w_freq < 0 OR w_freq > 1 OR s_freq < 0 OR s_freq > 1 OR year_from > year_to
      OR (status = 'ok' AND level <> 'cell') OR (status = 'limited' AND level <> 'district'))`);
  add("species-rows-sane", badSpecies === 0, `${badSpecies} species rows out of range`);

  const statusMismatch = await n(`
    SELECT count(*) FROM feature_status f WHERE f.release_id = ${rel} AND f.feature = ${lit(FEATURE_NAME)}
      AND (f.status IN ('ok', 'limited')) <> EXISTS (
        SELECT 1 FROM range_season_species s WHERE s.release_id = ${rel} AND s.taxon_id = f.taxon_id
          AND s.status = f.status)`);
  add(
    "species-row-per-result",
    statusMismatch === 0,
    `${statusMismatch} species whose feature_status and range_season_species disagree`,
  );

  const noPlaces = await n(`
    SELECT count(*) FROM range_season_species s WHERE s.release_id = ${rel} AND (
      SELECT count(DISTINCT season) FROM range_season r
      WHERE r.release_id = ${rel} AND r.taxon_id = s.taxon_id AND r.n_hits > 0) < 2`);
  add(
    "places-both-seasons",
    noPlaces === 0,
    `${noPlaces} result species without cells in both seasons`,
  );

  const golden = await db.rows<{
    ebd_name: string;
    status: string | null;
    is_distinct: boolean | null;
    w_lat: number | null;
    s_lat: number | null;
  }>(`
    SELECT p.ebd_name, f.status, s.is_distinct, s.w_lat, s.s_lat FROM species_profile p
    LEFT JOIN feature_status f ON f.release_id = p.release_id AND f.taxon_id = p.taxon_id
      AND f.feature = ${lit(FEATURE_NAME)}
    LEFT JOIN range_season_species s ON s.release_id = p.release_id AND s.taxon_id = p.taxon_id
    WHERE p.release_id = ${rel} AND p.ebd_name IN (${Object.values(GOLDEN).map(lit).join(", ")})`);
  const pitta = golden.find((g) => g.ebd_name === GOLDEN.indianPitta);
  if (pitta)
    add(
      "golden-indian-pitta",
      pitta.status === "ok" &&
        pitta.is_distinct === true &&
        Number(pitta.s_lat) > Number(pitta.w_lat) + 3,
      `status ${pitta.status}, distinct ${pitta.is_distinct}, winter lat ${Number(pitta.w_lat).toFixed(1)}, summer lat ${Number(pitta.s_lat).toFixed(1)}`,
    );
  const crow = golden.find((g) => g.ebd_name === GOLDEN.houseCrow);
  if (crow)
    add("golden-house-crow", crow.status === "not_applicable", `House Crow status ${crow.status}`);
  return out;
}

export const check = (ctx: FeatureContext): Promise<FeatureCheck[]> =>
  rangeSeasonChecks(ctx.db, ctx.releaseId);
