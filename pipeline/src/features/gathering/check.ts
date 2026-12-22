/**
 * Sanity checks on the release's gathering rows (the runner adds the completeness and
 * ok-or-limited checks every species-level feature gets).
 */
import { type Db, lit } from "../../db/duck.ts";
import type { FeatureCheck } from "../feature.ts";
import { FEATURE_NAME } from "./build.ts";
import { GATHERING_RULES, type GatheringRules } from "./rules.ts";

/**
 * Species birders know gather, by EBD scientific name (stable across releases, unlike our
 * taxon ids): the largest count must reach `min` somewhere in `states`, and when `weeks` is
 * given, in those week48s (from the data plan's findings).
 */
export const GOLDEN: { name: string; min: number; states: string[]; weeks?: [number, number] }[] = [
  // Up to 1.25 million in one count in Gujarat
  { name: "Phoeniconaias minor", min: 100_000, states: ["IN-GJ"] },
  // Up to 500,000 on passage in Nagaland and Assam, October-November
  { name: "Falco amurensis", min: 50_000, states: ["IN-NL", "IN-AS", "IN-MN"], weeks: [37, 46] },
];

const COLUMNS_NEVER = ["list_id", "group_id", "group_key", "observer_id", "checklist_id"];

export async function gatheringChecks(
  db: Db,
  releaseId: string,
  rules: GatheringRules = GATHERING_RULES,
  golden = GOLDEN,
): Promise<FeatureCheck[]> {
  const rel = lit(releaseId);
  const out: FeatureCheck[] = [];
  const add = (id: string, ok: boolean, detail: string) => out.push({ id, ok, detail });
  const n = (sql: string) => db.count(sql);
  const g = `gathering WHERE release_id = ${rel}`;
  const st = `feature_status WHERE release_id = ${rel} AND feature = ${lit(FEATURE_NAME)}`;

  const cols = (
    await db.rows<{ c: string }>(
      "SELECT column_name AS c FROM information_schema.columns WHERE table_name = 'gathering'",
    )
  ).map((r) => r.c);
  const leak = cols.filter((c) => COLUMNS_NEVER.includes(c));
  add(
    "gathering.no-ids",
    leak.length === 0,
    leak.length ? `columns ${leak.join(", ")}` : "no observer or checklist columns",
  );

  const bad = await n(`SELECT count(*) FROM ${g} AND (
      isnan(share) OR isinf(share) OR isnan(lift) OR isinf(lift)
      OR week48 NOT BETWEEN 1 AND 48 OR week48 IS NULL OR week48_to NOT BETWEEN 1 AND 48
      OR (kind <> 'hotspot' AND (how_many IS NULL OR how_many <= 0))
      OR (kind = 'hotspot' AND (share NOT BETWEEN ${rules.hotspot.minShare} AND 1 OR lift < ${rules.hotspot.minLift}))
      OR (kind IN ('max_count', 'place', 'hotspot') AND (scope_code IS NULL OR cell25 IS NULL)))`);
  add("gathering.values", bad === 0, `${bad} rows with a missing or impossible value`);

  const maxYear = await n(
    `SELECT coalesce(max(year), 0) FROM effort_cube WHERE release_id = ${rel}`,
  );
  const badYear = await n(
    `SELECT count(*) FROM ${g} AND year IS NOT NULL AND year NOT BETWEEN ${rules.fromYear} AND ${maxYear}`,
  );
  add("gathering.years", badYear === 0, `${badYear} rows outside ${rules.fromYear}-${maxYear}`);

  // Ranks run 1..n with no gaps, per species and kind
  const gaps = await n(`SELECT count(*) FROM (
      SELECT taxon_id, kind FROM ${g} GROUP BY ALL HAVING max(rank) <> count(*) OR min(rank) <> 1)`);
  add("gathering.ranks", gaps === 0, `${gaps} species-kinds with gaps in their ranks`);

  // Statuses agree with the rows: ok has a place, limited none; both have a largest count
  const okNoPlace = await n(`SELECT count(*) FROM ${st} AND status = 'ok' AND taxon_id NOT IN
      (SELECT taxon_id FROM ${g} AND kind = 'place')`);
  const limPlace = await n(`SELECT count(*) FROM ${st} AND status = 'limited' AND taxon_id IN
      (SELECT taxon_id FROM ${g} AND kind = 'place')`);
  const noMax =
    await n(`SELECT count(*) FROM ${st} AND status IN ('ok', 'limited') AND taxon_id NOT IN
      (SELECT taxon_id FROM ${g} AND kind = 'max_count' AND rank = 1)`);
  add(
    "gathering.status-rows",
    okNoPlace + limPlace + noMax === 0,
    `${okNoPlace} ok without a place, ${limPlace} limited with one, ${noMax} without a largest count`,
  );
  const noReason = await n(
    `SELECT count(*) FROM ${st} AND status <> 'ok' AND (reason IS NULL OR reason = '')`,
  );
  add("gathering.reasons", noReason === 0, `${noReason} non-ok statuses without a reason`);

  // The top count is the species' largest in the cube
  const wrongTop = await n(`
    SELECT count(*) FROM ${g} AND kind = 'max_count' AND rank = 1 AND how_many <> (
      SELECT max(d.max_count) FROM detect_cube d WHERE d.release_id = ${rel}
        AND d.taxon_id = gathering.taxon_id AND d.year >= ${rules.fromYear})`);
  add(
    "gathering.top-is-max",
    wrongTop === 0,
    `${wrongTop} species whose rank 1 isn't their largest count`,
  );

  for (const k of golden) {
    const states = k.states.map(lit).join(", ");
    const weeks = k.weeks ? `AND x.week48 BETWEEN ${k.weeks[0]} AND ${k.weeks[1]}` : "";
    const [r] = await db.rows<{
      taxon_id: string | null;
      status: string | null;
      top: number | null;
    }>(`
      SELECT p.taxon_id, s.status, (
        SELECT max(x.how_many) FROM gathering x WHERE x.release_id = ${rel}
          AND x.taxon_id = p.taxon_id AND x.kind = 'max_count'
          AND regexp_extract(x.scope_code, '^[A-Z]+-[A-Z0-9]+') IN (${states}) ${weeks}) AS top
      FROM species_profile p
      LEFT JOIN feature_status s ON s.release_id = p.release_id AND s.taxon_id = p.taxon_id
        AND s.feature = ${lit(FEATURE_NAME)}
      WHERE p.release_id = ${rel} AND p.ebd_name = ${lit(k.name)}`);
    const top = r?.top === null || r?.top === undefined ? null : Number(r.top);
    add(
      `gathering.golden.${k.name.replace(/\s+/g, "-")}`,
      r?.status === "ok" && top !== null && top >= k.min,
      r
        ? `${r.status}; largest in ${k.states.join("/")}${k.weeks ? ` weeks ${k.weeks.join("-")}` : ""}: ${top ?? "none"} (want ${k.min}+)`
        : "not in species_profile",
    );
  }
  return out;
}
