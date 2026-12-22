import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ArrivalShiftResult } from "../../../../shared/src/arrival_shift.ts";
import { Db, lit } from "../../db/duck.ts";
import { migrateAll } from "../../db/migrate.ts";
import { dbFile, defaultPaths, type Paths } from "../../db/paths.ts";
import type { FeatureContext } from "../feature.ts";
import { phenologyFeature } from "../phenology/register.ts";
import { completeness, resultRows } from "../runner.ts";
import { publishArrivalShift } from "./publish.ts";
import { arrivalShiftFeature } from "./register.ts";
import { applyArrivalShiftSchema } from "./schema.ts";

setDefaultTimeout(60_000);

const REL = "ebird-ebd-relFix-2026";
// 25 km cells: g25_<(lat+90)/0.25>_<(lon+180)/0.25>
const NORTH = { scope: "IN-RJ-JP", cell: "g25_472_1024" }; // 28.1°N, band lat-27-30
const SOUTH = { scope: "IN-KL-TV", cell: "g25_394_1024" }; // 8.6°N, band lat-06-09

let root: string;
let p: Paths;
let db: Db;
let ctx: FeatureContext;

const inWeeks = (w: number, from: number, to: number) =>
  from <= to ? w >= from && w <= to : w >= from || w <= to;

/** pv1's arrival in the north: week 40 in 2010-2013, a week earlier every 4 years after. */
const northArrival = (y: number) => 40 - Math.floor((Math.max(y, 2010) - 2010) / 4);

/**
 * 2000-2026 (2026 to week 40). 2000-2009 are thin, 2 rate-usable outings a week in each
 * district, so they must drop out by the minimums; 2010 on have 20.
 *   pv1  winter visitor, tier A: north from northArrival(y) to week 12 (arriving earlier),
 *        south weeks 44-8 every year (no change); 12 of 20 outings in season
 *   pv2  resident -> not_applicable
 *   pv3  winter migrant, tier C -> too_few
 *   pv4  winter visitor, tier B, only from 2021 -> too_few (5 years is too short a span)
 *   pv5  summer migrant everywhere every week -> not_applicable (no arrival anywhere)
 */
async function seed() {
  const effort: string[] = [];
  const detect: string[] = [];
  for (let y = 2000; y <= 2026; y++)
    for (let w = 1; w <= (y === 2026 ? 40 : 48); w++)
      for (const d of [NORTH, SOUTH]) {
        const lists = y < 2010 ? 2 : 20;
        effort.push(
          `(${lit(REL)}, ${lit(d.scope)}, ${lit(d.cell)}, ${y}, ${w}, ${lists}, ${lists})`,
        );
        const hit = (t: string, n: number) =>
          detect.push(
            `(${lit(REL)}, ${lit(d.scope)}, ${lit(d.cell)}, ${y}, ${w}, ${lit(t)}, ${n}, ${n}, NULL, 0, NULL, NULL)`,
          );
        // A winter's arrival belongs to the autumn's year: weeks 1-12 continue last year's
        const sy = w <= 12 ? y - 1 : y;
        const season = d === NORTH ? [northArrival(sy), 12] : [44, 8];
        const inSeason = inWeeks(w, season[0] as number, season[1] as number);
        if (inSeason) hit("pv1", y < 2010 ? 1 : 12);
        if (inSeason && sy >= 2021) hit("pv4", 12);
        hit("pv2", Math.ceil(lists / 2));
        hit("pv5", Math.ceil(lists * 0.75));
      }
  await db.run(`INSERT INTO effort_cube VALUES ${effort.join(", ")}`);
  for (let i = 0; i < detect.length; i += 5000)
    await db.run(`INSERT INTO detect_cube VALUES ${detect.slice(i, i + 5000).join(", ")}`);
  await db.run(`INSERT INTO species_profile VALUES
    (${lit(REL)}, 'pv1', 'Fixtura una', 'A', 'winter-migrant', 9000, 2000, 2026, 2),
    (${lit(REL)}, 'pv2', 'Fixtura dua', 'A', 'resident', 9000, 2000, 2026, 2),
    (${lit(REL)}, 'pv3', 'Fixtura tres', 'C', 'winter-migrant', 40, 2015, 2020, 1),
    (${lit(REL)}, 'pv4', 'Fixtura quattuor', 'B', 'winter-migrant', 900, 2021, 2026, 2),
    (${lit(REL)}, 'pv5', 'Fixtura quinque', 'A', 'resident-and-summer-migrant', 9000, 2000, 2026, 2)`);
}

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "parava-arrival-shift-"));
  p = { ...defaultPaths(), dataDir: join(root, "data") };
  await migrateAll(p, () => {});
  db = await Db.open(dbFile(p, "derived"));
  await db.run(readFileSync(new URL("../phenology/schema.sql", import.meta.url), "utf8"));
  // migration 013 already gives arrival_shift its season column, so this is a no-op now
  expect(await applyArrivalShiftSchema(db)).toBe(false);
  await seed();
  ctx = {
    db,
    paths: p,
    releaseId: REL,
    log: () => {},
    cache: new Map<string, unknown>([["sensitive", new Map()]]),
  };
  await phenologyFeature.build(ctx);
});
afterAll(() => {
  db.close();
  rmSync(root, { recursive: true, force: true });
});

const status = async () =>
  Object.fromEntries(
    (
      await db.rows<{ taxon_id: string; status: string }>(
        `SELECT taxon_id, status FROM feature_status WHERE feature = 'arrival_shift' ORDER BY 1`,
      )
    ).map((r) => [r.taxon_id, r.status]),
  );

type ShiftRow = {
  scope_code: string;
  season: string;
  year_from: number;
  year_to: number;
  n_years: number;
  days_per_decade: number;
  days_per_decade_lo: number;
  days_per_decade_hi: number;
  status: string;
};
const shiftRows = async (taxon: string) =>
  Object.fromEntries(
    (
      await db.rows<ShiftRow>(
        `SELECT * FROM arrival_shift WHERE taxon_id = ${lit(taxon)} ORDER BY scope_code`,
      )
    ).map((r) => [r.scope_code, r]),
  );

describe("arrival shift build", () => {
  test("needs phenology first", async () => {
    const other = { ...ctx, releaseId: "ebird-ebd-relNone-2026" };
    await db.run(`INSERT INTO effort_cube VALUES ('ebird-ebd-relNone-2026', 'IN-RJ-JP',
      'g25_472_1024', 2025, 48, 1, 1)`);
    await db.run(`INSERT INTO species_profile VALUES
      ('ebird-ebd-relNone-2026', 'pv1', 'Fixtura una', 'A', 'winter-migrant', 9000, 2000, 2026, 2)`);
    await expect(arrivalShiftFeature.build(other)).rejects.toThrow(/needs phenology/);
    await db.run("DELETE FROM effort_cube WHERE release_id = 'ebird-ebd-relNone-2026'");
    await db.run("DELETE FROM species_profile WHERE release_id = 'ebird-ebd-relNone-2026'");
  });

  test("every species gets a status; only tier A/B migrants with a season get rows", async () => {
    const rows = await arrivalShiftFeature.build(ctx);
    expect(rows).toBeGreaterThan(0);
    expect(await status()).toEqual({
      pv1: "ok",
      pv2: "not_applicable",
      pv3: "too_few",
      pv4: "too_few",
      pv5: "not_applicable",
    });
    const reasons = await db.rows<{ reason: string }>(
      "SELECT reason FROM feature_status WHERE feature = 'arrival_shift' AND taxon_id <> 'pv1' ORDER BY taxon_id",
    );
    expect(reasons.map((r) => r.reason)).toEqual([
      "not a migrant (SoIB: resident)",
      "data tier C: fewer than 100 records",
      "no region has 5 years with an arrival (IN-KL: arrivals span 2021-2025, < 8 years)",
      "present all year in every region: no arrival",
    ]);
  });

  test("states and bands only; thin early years drop out by the minimums", async () => {
    const r = await shiftRows("pv1");
    expect(Object.keys(r)).toEqual(["IN-KL", "IN-RJ", "lat-06-09", "lat-27-30"]);
    for (const x of Object.values(r)) {
      expect(x).toMatchObject({ season: "main", year_from: 2010, year_to: 2025, status: "ok" });
      expect(Number(x.n_years)).toBe(16);
    }
  });

  test("the north arrives earlier by about a week every 4 years; the south holds steady", async () => {
    const r = await shiftRows("pv1");
    const north = r["lat-27-30"] as ShiftRow;
    // A week (7.6 days) every 4 years is ~19 days a decade
    expect(Number(north.days_per_decade)).toBeLessThan(-14);
    expect(Number(north.days_per_decade)).toBeGreaterThan(-24);
    expect(Number(north.days_per_decade_hi)).toBeLessThan(0);
    const south = r["lat-06-09"] as ShiftRow;
    expect(Number(south.days_per_decade)).toBe(0);
    const years = await db.rows<{ year: number; arrive_week: number }>(
      "SELECT year, arrive_week FROM arrival_shift_year WHERE taxon_id = 'pv1' AND scope_code = 'IN-RJ' ORDER BY year",
    );
    expect(years.map((y) => Number(y.arrive_week))).toEqual(
      years.map((y) => northArrival(Number(y.year))),
    );
  });

  test("region_year_week holds the weekly shares for the arrival years", async () => {
    const [w] = await db.rows<{ years: number; weeks: number; f: number }>(`
      SELECT count(DISTINCT year)::INTEGER AS years, count(*)::INTEGER AS weeks, max(freq) AS f
      FROM region_year_week WHERE taxon_id = 'pv1' AND scope_code = 'IN-RJ'`);
    expect(w).toEqual({ years: 16, weeks: 16 * 48, f: 0.6 });
  });

  test("checks, completeness and the runner's row rules pass", async () => {
    const checks = [
      ...(await arrivalShiftFeature.check(ctx)),
      ...(await completeness(db, REL, [phenologyFeature, arrivalShiftFeature])),
      ...(await resultRows(db, REL, [arrivalShiftFeature])),
    ];
    expect(checks.filter((c) => !c.ok)).toEqual([]);
    expect(checks.some((c) => c.id === "arrival_shift.golden.rosy-yearly")).toBe(true);
  });

  test("a rebuild replaces the rows", async () => {
    const before = await db.count("SELECT count(*) FROM region_year_week");
    await arrivalShiftFeature.build(ctx);
    expect(await db.count("SELECT count(*) FROM region_year_week")).toBe(before);
    expect(
      await db.count("SELECT count(*) FROM feature_status WHERE feature = 'arrival_shift'"),
    ).toBe(5);
  });

  test("publish: a trend and its years per region and season", async () => {
    const res = (await publishArrivalShift(ctx)) as Map<string, ArrivalShiftResult>;
    expect([...res.keys()]).toEqual(["pv1"]);
    const pv1 = res.get("pv1") as ArrivalShiftResult;
    expect(pv1.years).toEqual([2010, 2025]);
    const north = pv1.regions.find((r) => r.scope === "lat-27-30");
    expect(north).toMatchObject({ kind: "band", season: "main", direction: "earlier" });
    expect(north?.years.length).toBe(16);
    expect(north?.years[0]).toMatchObject({ year: 2010, week: 40 });
    expect(pv1.regions.find((r) => r.scope === "lat-06-09")?.direction).toBe("no_clear_change");
  });
});
