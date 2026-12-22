/**
 * Sanity checks on a release's arrival shift rows: values in range, the per-year rows agree
 * with the trend rows, every region is one of phenology's seasons, and the golden findings
 * for species in the release. A golden species missing from the release (a test fixture)
 * passes with a note.
 */
import { weekEndDoy, weekStartDoy } from "../../../../shared/src/phenology.ts";
import { type Db, lit } from "../../db/duck.ts";
import type { FeatureCheck } from "../feature.ts";
import { GOLDEN } from "../phenology/check.ts";
import { ARRIVAL_SHIFT_RULES, ARRIVAL_SHIFT_FEATURE as FEATURE } from "./rules.ts";

/** Northwest India for the Rosy Starling finding. */
const NORTH = "lat-27-30";
/** Rosy Starling's arrival there stayed between 23 Jul and 6 Aug in 2016-2025 (the plan). */
/** Week48 of 1 July: autumn arrivals start from here. */
const AUTUMN_FROM_WEEK = 25;
const ROSY = { from: 2016, to: 2025, earliest: 197 /* 16 Jul */, latest: 225 /* 13 Aug */ };

export async function arrivalShiftChecks(db: Db, releaseId: string): Promise<FeatureCheck[]> {
  const rel = lit(releaseId);
  const out: FeatureCheck[] = [];
  const push = (id: string, bad: number, what: string) =>
    out.push({ id: `${FEATURE}.${id}`, ok: bad === 0, detail: `${bad} ${what}` });
  const tr = ARRIVAL_SHIFT_RULES.trend;

  push(
    "values-in-range",
    await db.count(`SELECT count(*) FROM arrival_shift WHERE release_id = ${rel} AND NOT (
      n_years >= ${tr.minYears} AND year_from < year_to AND n_years <= year_to - year_from + 1
      AND year_from >= ${ARRIVAL_SHIFT_RULES.firstYear} AND arrive_week BETWEEN 1 AND 48
      AND NOT isnan(days_per_decade) AND NOT isnan(days_per_decade_lo) AND NOT isnan(days_per_decade_hi)
      AND days_per_decade_lo <= days_per_decade AND days_per_decade <= days_per_decade_hi
      AND abs(days_per_decade) < 365)`),
    "trend rows with a value out of range",
  );
  push(
    "years-in-range",
    await db.count(`SELECT count(*) FROM arrival_shift_year WHERE release_id = ${rel} AND NOT (
      arrive_week BETWEEN 1 AND 48 AND NOT isnan(offset_days) AND abs(offset_days) < 183
      AND min_lists >= ${ARRIVAL_SHIFT_RULES.year.minListsWeek}
      AND peak_hits >= ${ARRIVAL_SHIFT_RULES.year.minPeakHits})`),
    "per-year rows with a value out of range",
  );
  push(
    "years-match-trend",
    await db.count(`SELECT count(*) FROM arrival_shift a LEFT JOIN (
        SELECT taxon_id, scope_code, season, count(*) AS n, min(year) AS y0, max(year) AS y1,
          any_value(status) AS st
        FROM arrival_shift_year WHERE release_id = ${rel} GROUP BY ALL) y USING (taxon_id, scope_code, season)
      WHERE a.release_id = ${rel} AND (y.n IS DISTINCT FROM a.n_years OR y.y0 <> a.year_from
        OR y.y1 <> a.year_to OR y.st <> a.status)`),
    "trend rows whose years disagree with arrival_shift_year",
  );
  push(
    "years-have-trend",
    (await db.count(`SELECT count(*) FROM (SELECT DISTINCT taxon_id, scope_code, year
        FROM region_year_week WHERE release_id = ${rel}) y
      WHERE NOT EXISTS (SELECT 1 FROM arrival_shift_year a WHERE a.release_id = ${rel}
        AND a.taxon_id = y.taxon_id AND a.scope_code = y.scope_code AND a.year = y.year)`)) +
      (await db.count(`SELECT count(*) FROM arrival_shift_year y WHERE release_id = ${rel}
        AND NOT EXISTS (SELECT 1 FROM arrival_shift a WHERE a.release_id = ${rel}
          AND a.taxon_id = y.taxon_id AND a.scope_code = y.scope_code AND a.season = y.season)`)),
    "weekly or per-year rows without an arrival year and trend",
  );
  push(
    "weekly-in-range",
    await db.count(`SELECT count(*) FROM region_year_week WHERE release_id = ${rel} AND NOT (
      week48 BETWEEN 1 AND 48 AND n_lists > 0 AND n_hits >= 0 AND n_hits <= n_lists
      AND abs(freq - n_hits / n_lists) < 1e-9)`),
    "region_year_week rows with a value out of range",
  );
  push(
    "regions-from-phenology",
    await db.count(`SELECT count(*) FROM arrival_shift a WHERE release_id = ${rel} AND NOT EXISTS (
      SELECT 1 FROM phenology p WHERE p.release_id = a.release_id AND p.taxon_id = a.taxon_id
        AND p.scope_code = a.scope_code
        AND a.arrive_week = CASE a.season WHEN 'main' THEN p.arrive_week ELSE p.second_arrive_week END)`),
    "trend rows without the matching phenology season",
  );
  const [st] = await db.rows<{ ok: number; limited: number }>(`
    SELECT count(*) FILTER (status = 'ok')::INTEGER AS ok, count(*) FILTER (status = 'limited')::INTEGER AS limited
    FROM feature_status WHERE release_id = ${rel} AND feature = ${lit(FEATURE)}`);
  const withRows = await db.count(
    `SELECT count(DISTINCT taxon_id) FROM arrival_shift WHERE release_id = ${rel}`,
  );
  out.push({
    id: `${FEATURE}.results-match-status`,
    ok: withRows === (st?.ok ?? 0) + (st?.limited ?? 0),
    detail: `${withRows} species with rows; ${st?.ok ?? 0} ok + ${st?.limited ?? 0} limited`,
  });
  out.push(...(await goldenChecks(db, releaseId)));
  return out;
}

/** The golden findings, as far as the release has the species. */
export async function goldenChecks(db: Db, releaseId: string): Promise<FeatureCheck[]> {
  const out: FeatureCheck[] = [];
  const status = async (sci: string) =>
    (
      await db.rows<{ taxon_id: string; status: string | null }>(`
        SELECT sp.taxon_id, s.status FROM species_profile sp LEFT JOIN feature_status s
          ON s.release_id = sp.release_id AND s.taxon_id = sp.taxon_id AND s.feature = ${lit(FEATURE)}
        WHERE sp.release_id = ${lit(releaseId)} AND sp.ebd_name = ${lit(sci)}`)
    )[0];

  // Rosy Starling's autumn arrival in northwest India (the season, main or second, that starts
  // from July) each year 2016-2025: weeks touching 16 Jul-13 Aug
  const rosy = await status(GOLDEN.rosyStarling);
  if (!rosy)
    out.push({
      id: `${FEATURE}.golden.rosy-yearly`,
      ok: true,
      detail: `${GOLDEN.rosyStarling} not in this release`,
    });
  else {
    const ys = await db.rows<{ year: number; arrive_week: number }>(`
      SELECT year, arrive_week FROM arrival_shift_year WHERE release_id = ${lit(releaseId)}
        AND taxon_id = ${lit(rosy.taxon_id)} AND scope_code = ${lit(NORTH)}
        AND season = (SELECT season FROM arrival_shift WHERE release_id = ${lit(releaseId)}
          AND taxon_id = ${lit(rosy.taxon_id)} AND scope_code = ${lit(NORTH)}
          AND arrive_week >= ${AUTUMN_FROM_WEEK} ORDER BY arrive_week LIMIT 1)
        AND year BETWEEN ${ROSY.from} AND ${ROSY.to} ORDER BY year`);
    const bad = ys.filter(
      (y) =>
        weekEndDoy(Number(y.arrive_week)) < ROSY.earliest ||
        weekStartDoy(Number(y.arrive_week)) > ROSY.latest,
    );
    out.push({
      id: `${FEATURE}.golden.rosy-yearly`,
      ok: ys.length >= 8 && bad.length === 0,
      detail: `${GOLDEN.rosyStarling} at ${NORTH}: ${ys.length} years ${ROSY.from}-${ROSY.to}, weeks ${ys.map((y) => `${y.year}:${y.arrive_week}`).join(" ")}; ${bad.length} outside 16 Jul-13 Aug`,
    });
  }
  // The well-recorded golden migrants have a trend
  for (const sci of [GOLDEN.rosyStarling, GOLDEN.blythsReed]) {
    const r = await status(sci);
    if (!r) continue;
    out.push({
      id: `${FEATURE}.golden.has-result.${sci.replace(" ", "-")}`,
      ok: r.status === "ok" || r.status === "limited",
      detail: `${sci}: ${r.status ?? "no status"}`,
    });
  }
  return out;
}
