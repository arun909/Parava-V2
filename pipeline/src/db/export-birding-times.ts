/**
 * When birding is best in each place, for the Districts page: how many kinds of birds a trip
 * finds on average, by month and by the hour it starts, for districts, states and India.
 * Written to site/public/data/birding-times.json (BirdingTimesFile, shared/src/birding-times.ts).
 *
 * Counting per trip keeps months with many birders from looking better than they are, and only
 * trips of BIRDING_TIMES_RULES' length count, so a 15-minute count and a whole morning aren't
 * compared. Trips are the rate-usable ones (rate_ok) of the normal window; a shared trip counts
 * once, by its fullest copy. Only averages leave the database, never eBird records.
 *
 * Run: bun run db:export-times   (reads the derived database, changes nothing in it)
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type BirdingTimesFile, BIRDING_TIMES_RULES as R } from "@parava/shared";
import { lastFullYear } from "../features/district_month/build.ts";
import { windowOf } from "../features/district_month/rules.ts";
import { Db, lit } from "./duck.ts";
import { dbFile, defaultPaths } from "./paths.ts";

const outDir = new URL("../../../site/public/data/", import.meta.url).pathname;
const db = await Db.open(dbFile(defaultPaths(), "derived"), { readOnly: true });
try {
  await db.run("SET memory_limit = '10GB'");
  const release = String(await db.value("SELECT max(release_id) FROM effort_cube"));
  const years = windowOf(await lastFullYear(db, release));
  await db.run(`
    CREATE TEMP TABLE trip AS
    WITH list AS (
      SELECT list_id, group_key, scope_code, state_code, month(obs_date) AS m,
             TRY_CAST(substr(time_started, 1, 2) AS INTEGER) AS h
      FROM ebd_checklist
      WHERE release_id = ${lit(release)} AND rate_ok AND year BETWEEN ${years[0]} AND ${years[1]}
        AND duration_min BETWEEN ${R.minutes[0]} AND ${R.minutes[1]}),
    found AS (
      SELECT o.list_id, count(*) AS n FROM ebd_observation o SEMI JOIN list USING (list_id)
      WHERE o.release_id = ${lit(release)} AND o.approved GROUP BY o.list_id)
    SELECT arg_max(scope_code, f.n) AS scope, arg_max(state_code, f.n) AS state,
           arg_max(m, f.n) AS m, arg_max(h, f.n) AS h, max(f.n) AS n
    FROM list JOIN found f USING (list_id) GROUP BY group_key`);
  const file: BirdingTimesFile = { years, places: {} };
  for (const by of ["m", "h"] as const) {
    const rows = await db.rows<{ code: string; k: number; avg: number }>(`
      SELECT code, k, round(avg(n), 1) AS avg FROM (
        SELECT unnest(list_distinct([scope, state, 'IN'])) AS code, ${by} AS k, n FROM trip)
      WHERE k IS NOT NULL GROUP BY code, k HAVING count(*) >= ${R.minTrips} ORDER BY code, k`);
    for (const r of rows) {
      file.places[r.code] ??= { m: Array(12).fill(null), h: Array(24).fill(null) };
      const p = file.places[r.code];
      if (p) p[by][Number(r.k) - (by === "m" ? 1 : 0)] = Number(r.avg);
    }
  }
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, "birding-times.json"), JSON.stringify(file));
  console.log(
    `${await db.count("SELECT count(*) FROM trip")} trips, ${years.join("–")}; ${Object.keys(file.places).length} places`,
  );
} finally {
  db.close();
}
