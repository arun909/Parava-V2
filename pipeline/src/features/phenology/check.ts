/**
 * Sanity checks on a release's phenology rows (docs/Parava — eBird data plan.md, "Tests"):
 * values in range, arrival and departure set together, flags that agree with the rows, and
 * the golden findings for species in the release. A golden species missing from the release
 * (a test fixture) passes with a note.
 */
import { weekStartDoy } from "../../../../shared/src/phenology.ts";
import { type Db, lit } from "../../db/duck.ts";
import type { FeatureCheck } from "../feature.ts";

const FEATURE = "phenology";

/** Golden findings (the plan's "What the data can show"), by eBird scientific name. */
export const GOLDEN = {
  rosyStarling: "Pastor roseus",
  blythsReed: "Acrocephalus dumetorum",
  pitta: "Pitta brachyura",
  amurFalcon: "Falco amurensis",
} as const;

const NORTH = "lat-27-30";
/** Week48 of 1 July: autumn arrivals start from here. */
const AUTUMN_FROM_WEEK = 25;
const SOUTH = ["lat-06-09", "lat-09-12"];

/** Day of year of a date in a non-leap year ('07-16' → 197). */
const doy = (md: string): number => {
  const [m, d] = md.split("-").map(Number) as [number, number];
  return weekStartDoy((m - 1) * 4 + 1) + d - 1;
};

export async function phenologyChecks(db: Db, releaseId: string): Promise<FeatureCheck[]> {
  const rel = lit(releaseId);
  const out: FeatureCheck[] = [];
  const count = (sql: string) => db.count(sql);
  const push = (id: string, bad: number, what: string) =>
    out.push({ id: `${FEATURE}.${id}`, ok: bad === 0, detail: `${bad} ${what}` });

  push(
    "values-in-range",
    await count(`SELECT count(*) FROM phenology WHERE release_id = ${rel} AND NOT (
      peak_week BETWEEN 1 AND 48 AND coalesce(arrive_week BETWEEN 1 AND 48, TRUE)
      AND coalesce(depart_week BETWEEN 1 AND 48, TRUE)
      AND coalesce(arrive_doy BETWEEN 1 AND 365, TRUE) AND coalesce(depart_doy BETWEEN 1 AND 365, TRUE)
      AND coalesce(arrive_sd_days >= 0, TRUE) AND coalesce(depart_sd_days >= 0, TRUE)
      AND peak_freq > 0 AND peak_freq <= 1 AND NOT isnan(peak_freq)
      AND n_hits > 0 AND n_lists >= n_hits AND years_used >= 0
      AND confidence IN ('high', 'medium', 'low'))`),
    "rows with a value out of range",
  );
  push(
    "edges-together",
    await count(`SELECT count(*) FROM phenology WHERE release_id = ${rel}
      AND ((arrive_week IS NULL) <> (depart_week IS NULL) OR (arrive_doy IS NULL) <> (arrive_week IS NULL)
           OR (second_arrive_week IS NULL) <> (second_depart_week IS NULL))`),
    "rows with arrival or departure set without the other",
  );
  push(
    "all-year-flag",
    await count(`SELECT count(*) FROM phenology p WHERE release_id = ${rel}
      AND (p.arrive_week IS NULL) <> EXISTS (SELECT 1 FROM phenology_flag f WHERE f.release_id = p.release_id
        AND f.taxon_id = p.taxon_id AND f.scope_code = p.scope_code AND f.flag = 'all_year')`),
    "rows whose all_year flag disagrees with a missing arrival",
  );
  push(
    "flags-have-rows",
    await count(`SELECT count(*) FROM phenology_flag f WHERE release_id = ${rel} AND NOT EXISTS (
      SELECT 1 FROM phenology p WHERE p.release_id = f.release_id AND p.taxon_id = f.taxon_id
        AND p.scope_code = f.scope_code)`),
    "flags without a phenology row",
  );
  push(
    "applicable-only",
    await count(`SELECT count(*) FROM phenology p JOIN feature_status s ON s.release_id = p.release_id
      AND s.taxon_id = p.taxon_id AND s.feature = ${lit(FEATURE)}
      WHERE p.release_id = ${rel} AND s.status NOT IN ('ok', 'limited')`),
    "rows for species that are too_few or not_applicable",
  );
  const [st] = await db.rows<{ ok: number; limited: number }>(`
    SELECT count(*) FILTER (status = 'ok')::INTEGER AS ok, count(*) FILTER (status = 'limited')::INTEGER AS limited
    FROM feature_status WHERE release_id = ${rel} AND feature = ${lit(FEATURE)}`);
  const withRows = await count(
    `SELECT count(DISTINCT taxon_id) FROM phenology WHERE release_id = ${rel}`,
  );
  out.push({
    id: `${FEATURE}.results-match-status`,
    ok: withRows === (st?.ok ?? 0) + (st?.limited ?? 0),
    detail: `${withRows} species with rows; ${st?.ok ?? 0} ok + ${st?.limited ?? 0} limited`,
  });
  out.push(...(await goldenChecks(db, releaseId)));
  return out;
}

/**
 * A golden species' status and its autumn arrival in a region: the day of year its main or
 * second season starts, whichever starts in July to December (winter visitors and their
 * autumn passage). Undefined when the species isn't in the release.
 */
async function arrival(db: Db, releaseId: string, sci: string, scope: string) {
  const [r] = await db.rows<{
    status: string | null;
    arrive_week: number | null;
    second_arrive_week: number | null;
  }>(`
    SELECT s.status, p.arrive_week, p.second_arrive_week FROM species_profile sp
    LEFT JOIN feature_status s ON s.release_id = sp.release_id AND s.taxon_id = sp.taxon_id
      AND s.feature = ${lit(FEATURE)}
    LEFT JOIN phenology p ON p.release_id = sp.release_id AND p.taxon_id = sp.taxon_id
      AND p.scope_code = ${lit(scope)}
    WHERE sp.release_id = ${lit(releaseId)} AND sp.ebd_name = ${lit(sci)}`);
  if (!r) return undefined;
  const autumn = [r.arrive_week, r.second_arrive_week]
    .filter((w): w is number => w !== null && Number(w) >= AUTUMN_FROM_WEEK)
    .map((w) => weekStartDoy(Number(w)));
  return { status: r.status, arrive_doy: autumn.length ? Math.min(...autumn) : null };
}

/** The golden findings, as far as the release has the species. */
export async function goldenChecks(db: Db, releaseId: string): Promise<FeatureCheck[]> {
  const out: FeatureCheck[] = [];
  const absent = (id: string, sci: string) =>
    out.push({ id: `${FEATURE}.golden.${id}`, ok: true, detail: `${sci} not in this release` });

  // Rosy Starling and Blyth's Reed Warbler reach the north before the south
  for (const [id, sci] of [
    ["rosy-north-first", GOLDEN.rosyStarling],
    ["blyths-north-first", GOLDEN.blythsReed],
  ] as const) {
    const n = await arrival(db, releaseId, sci, NORTH);
    if (!n) {
      absent(id, sci);
      continue;
    }
    const souths = [];
    for (const s of SOUTH) {
      const r = await arrival(db, releaseId, sci, s);
      if (r?.arrive_doy != null) souths.push(Number(r.arrive_doy));
    }
    // Autumn arrivals: north from mid-year, south later in the same autumn
    const ok =
      n.arrive_doy != null && souths.length > 0 && souths.every((d) => d > Number(n.arrive_doy));
    out.push({
      id: `${FEATURE}.golden.${id}`,
      ok,
      detail: `${sci}: arrives ${n.arrive_doy ?? "-"} at ${NORTH}, ${souths.join("/") || "-"} at ${SOUTH.join("/")} (day of year)`,
    });
  }
  // Rosy Starling's autumn arrival at 27-30°N falls between 16 Jul and 13 Aug
  const rosy = await arrival(db, releaseId, GOLDEN.rosyStarling, NORTH);
  if (!rosy) absent("rosy-arrival-window", GOLDEN.rosyStarling);
  else {
    const d = rosy.arrive_doy == null ? null : Number(rosy.arrive_doy);
    out.push({
      id: `${FEATURE}.golden.rosy-arrival-window`,
      ok: d !== null && d >= doy("07-16") && d <= doy("08-13"),
      detail: `${GOLDEN.rosyStarling} at ${NORTH}: day ${d ?? "-"}; wanted ${doy("07-16")}-${doy("08-13")}`,
    });
  }
  // Every golden migrant has a result
  for (const sci of Object.values(GOLDEN)) {
    const r = await arrival(db, releaseId, sci, "IN");
    if (!r) continue;
    out.push({
      id: `${FEATURE}.golden.has-result.${sci.replace(" ", "-")}`,
      ok: r.status === "ok" || r.status === "limited",
      detail: `${sci}: ${r.status ?? "no status"}`,
    });
  }
  return out;
}
