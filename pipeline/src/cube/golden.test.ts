/**
 * Golden tests on the real cube (docs/Parava — eBird data plan.md, "What the data can show").
 * They read pipeline/.data/db/parava_derived.duckdb and skip when the release's cube isn't
 * built (bun run cube:build). They assert order and ranges, not exact values, so a new release
 * passes as long as the birds still behave as they do.
 *
 * share = sum(hits_rate) / sum(n_rate) over 2016-2025, latitude and longitude from the cell.
 */
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync } from "node:fs";
import { Db, lit } from "../db/duck.ts";
import { dbFile, defaultPaths } from "../db/paths.ts";
import { cellLatSql, cellLonSql, stateOfScopeSql } from "./rules.ts";

setDefaultTimeout(120_000);

const RELEASE = "ebird-ebd-relOct-2026";
const YEARS = [2016, 2025] as const;
const SP = {
  rosyStarling: "Pastor roseus",
  blythsReedWarbler: "Acrocephalus dumetorum",
  indianPitta: "Pitta brachyura",
  piedCuckoo: "Clamator jacobinus",
  amurFalcon: "Falco amurensis",
  lesserFlamingo: "Phoeniconaias minor",
};

const file = dbFile(defaultPaths(), "derived");
let db: Db | null = null;
if (existsSync(file)) {
  db = await Db.open(file, { readOnly: true });
  const built = await db.count(
    `SELECT count(*) FROM (SELECT 1 FROM detect_cube WHERE release_id = ${lit(RELEASE)} LIMIT 1)`,
  );
  if (!built) {
    db.close();
    db = null;
  }
}
afterAll(() => db?.close());

const taxonIds = new Map<string, string>();
if (db) {
  // The profile holds the eBird 2025 name of every species with records
  const rows = await db.rows<{ taxon_id: string; ebd_name: string }>(
    `SELECT taxon_id, ebd_name FROM species_profile WHERE release_id = ${lit(RELEASE)}
     AND ebd_name IN (${Object.values(SP).map(lit).join(", ")})`,
  );
  for (const r of rows) taxonIds.set(r.ebd_name, r.taxon_id);
}
const tid = (sci: string): string => {
  const t = taxonIds.get(sci);
  if (!t) throw new Error(`${sci} not in species_profile`);
  return t;
};

/** effort_cube with each cell's centre as lat and lon. */
const EFFORT = `(SELECT *, ${cellLatSql("cell25")} AS lat, ${cellLonSql("cell25")} AS lon FROM effort_cube)`;

/** Weekly share, summed over the years, for the cells matching `where` (on lat, lon). */
async function weekly(sci: string, where: string): Promise<number[]> {
  const rows = await (db as Db).rows<{ w: number; n: number; h: number }>(`
    SELECT e.week48::INTEGER AS w, sum(e.n_rate)::DOUBLE AS n, sum(coalesce(d.hits_rate, 0))::DOUBLE AS h
    FROM ${EFFORT} e
    LEFT JOIN detect_cube d ON d.release_id = e.release_id AND d.scope_code = e.scope_code
      AND d.cell25 = e.cell25 AND d.year = e.year AND d.week48 = e.week48
      AND d.taxon_id = ${lit(tid(sci))}
    WHERE e.release_id = ${lit(RELEASE)} AND e.year BETWEEN ${YEARS[0]} AND ${YEARS[1]}
      AND (${where})
    GROUP BY 1`);
  const share = new Array(48).fill(0);
  for (const r of rows) share[r.w - 1] = r.n > 0 ? r.h / r.n : 0;
  return share;
}

/** As weekly, one series per year. */
async function weeklyByYear(sci: string, where: string): Promise<Map<number, number[]>> {
  const rows = await (db as Db).rows<{ y: number; w: number; n: number; h: number }>(`
    SELECT e.year::INTEGER AS y, e.week48::INTEGER AS w, sum(e.n_rate)::DOUBLE AS n,
           sum(coalesce(d.hits_rate, 0))::DOUBLE AS h
    FROM ${EFFORT} e
    LEFT JOIN detect_cube d ON d.release_id = e.release_id AND d.scope_code = e.scope_code
      AND d.cell25 = e.cell25 AND d.year = e.year AND d.week48 = e.week48
      AND d.taxon_id = ${lit(tid(sci))}
    WHERE e.release_id = ${lit(RELEASE)} AND e.year BETWEEN ${YEARS[0]} AND ${YEARS[1]}
      AND (${where})
    GROUP BY 1, 2`);
  const out = new Map<number, number[]>();
  for (const r of rows) {
    const s = out.get(r.y) ?? new Array(48).fill(0);
    s[r.w - 1] = r.n > 0 ? r.h / r.n : 0;
    out.set(r.y, s);
  }
  return out;
}

/** First week (1-48) in [from, to] whose share reaches `frac` of the peak in that window. */
function firstReaching(share: number[], from: number, to: number, frac: number): number {
  const win = share.slice(from - 1, to);
  const peak = Math.max(...win);
  const i = win.findIndex((s) => s >= peak * frac && peak > 0);
  return i < 0 ? -1 : from + i;
}

const band = (lo: number, hi: number) => `lat >= ${lo} AND lat < ${hi}`;
const JUL_DEC = [25, 48] as const;
const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;

describe.skipIf(!db)(`golden: ${RELEASE}`, () => {
  for (const sci of [SP.rosyStarling, SP.blythsReedWarbler]) {
    test(`${sci} reaches half its Jul-Dec peak >= 6 weeks earlier at 27-30N than at 6-12N`, async () => {
      const north = firstReaching(await weekly(sci, band(27, 30)), ...JUL_DEC, 0.5);
      const south = firstReaching(await weekly(sci, band(6, 12)), ...JUL_DEC, 0.5);
      console.log(`  ${sci}: half peak at 27-30N week ${north}, at 6-12N week ${south}`);
      expect(north).toBeGreaterThan(0);
      expect(south - north).toBeGreaterThanOrEqual(6);
    });
  }

  test("Rosy Starling in NW India reaches a quarter of each year's peak in week 26-31", async () => {
    const byYear = await weeklyByYear(SP.rosyStarling, "lat >= 20 AND lat < 30 AND lon < 78");
    const weeks: Record<number, number> = {};
    for (let y = YEARS[0]; y <= YEARS[1]; y++) {
      const s = byYear.get(y);
      weeks[y] = s ? firstReaching(s, ...JUL_DEC, 0.25) : -1;
    }
    console.log(`  Rosy Starling NW India, quarter-peak week by year: ${JSON.stringify(weeks)}`);
    for (const w of Object.values(weeks)) {
      expect(w).toBeGreaterThanOrEqual(26);
      expect(w).toBeLessThanOrEqual(31);
    }
  });

  test("Indian Pitta: south of 15N in January, 15-30N in June, breeding May-June", async () => {
    const south = await weekly(SP.indianPitta, "lat < 15");
    const north = await weekly(SP.indianPitta, "lat >= 15");
    const mid = await weekly(SP.indianPitta, "lat >= 15 AND lat < 30");
    const jan = (s: number[]) => mean(s.slice(0, 4));
    const jun = (s: number[]) => mean(s.slice(20, 24));
    console.log(
      `  Indian Pitta Jan: S ${jan(south).toFixed(4)} N ${jan(north).toFixed(4)}; Jun: 15-30N ${jun(mid).toFixed(4)} S ${jun(south).toFixed(4)}`,
    );
    expect(jan(south)).toBeGreaterThan(jan(north));
    expect(jun(mid)).toBeGreaterThan(jun(south));
    const months = await (db as Db).rows<{ m: number; b: number }>(`
      SELECT ((week48 - 1) // 4 + 1)::INTEGER AS m, sum(n_breeding)::INTEGER AS b FROM detect_cube
      WHERE release_id = ${lit(RELEASE)} AND taxon_id = ${lit(tid(SP.indianPitta))}
      GROUP BY 1 ORDER BY 2 DESC`);
    console.log(`  Indian Pitta breeding by month: ${JSON.stringify(months.slice(0, 4))}`);
    expect([5, 6]).toContain(months[0]?.m as number);
  });

  test("Pied Cuckoo arrives earlier at 15-18N than at 27-30N", async () => {
    // The monsoon season, March-October: some birds stay the winter in the south
    const at = async (lo: number, hi: number) =>
      firstReaching(await weekly(SP.piedCuckoo, band(lo, hi)), 9, 40, 0.5);
    const south = await at(15, 18);
    const north = await at(27, 30);
    console.log(`  Pied Cuckoo: half peak at 15-18N week ${south}, at 27-30N week ${north}`);
    expect(south).toBeGreaterThan(0);
    expect(south).toBeLessThan(north);
  });

  test("Amur Falcon peaks in Oct-Nov in the north-east, in counts of 100,000+ in Nagaland", async () => {
    const ne = await (db as Db).rows<{ m: number; h: number }>(`
      SELECT ((week48 - 1) // 4 + 1)::INTEGER AS m, sum(hits_all)::INTEGER AS h FROM detect_cube
      WHERE release_id = ${lit(RELEASE)} AND taxon_id = ${lit(tid(SP.amurFalcon))}
        AND ${stateOfScopeSql("scope_code")} IN ('IN-NL', 'IN-AS', 'IN-MN')
      GROUP BY 1 ORDER BY 2 DESC`);
    console.log(`  Amur Falcon NE by month: ${JSON.stringify(ne.slice(0, 3))}`);
    expect([10, 11]).toContain(ne[0]?.m as number);
    const nl = await (db as Db).count(`
      SELECT max(max_count) FROM detect_cube
      WHERE release_id = ${lit(RELEASE)} AND taxon_id = ${lit(tid(SP.amurFalcon))}
        AND ${stateOfScopeSql("scope_code")} = 'IN-NL'`);
    console.log(`  Amur Falcon largest count in Nagaland: ${nl}`);
    expect(nl).toBeGreaterThanOrEqual(100_000);
  });

  test("Lesser Flamingo gathers in counts of 1,000,000+ in Gujarat", async () => {
    const gj = await (db as Db).count(`
      SELECT max(max_count) FROM detect_cube
      WHERE release_id = ${lit(RELEASE)} AND taxon_id = ${lit(tid(SP.lesserFlamingo))}
        AND ${stateOfScopeSql("scope_code")} = 'IN-GJ'`);
    console.log(`  Lesser Flamingo largest count in Gujarat: ${gj}`);
    expect(gj).toBeGreaterThanOrEqual(1_000_000);
  });
});
