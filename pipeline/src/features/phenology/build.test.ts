import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PhenologyResult } from "../../../../shared/src/phenology.ts";
import { Db, lit } from "../../db/duck.ts";
import { migrateAll } from "../../db/migrate.ts";
import { dbFile, defaultPaths, type Paths } from "../../db/paths.ts";
import type { FeatureContext } from "../feature.ts";
import { completeness, resultRows } from "../runner.ts";
import { hiddenStates } from "./build.ts";
import { publishPhenology, publishPhenologyDistricts } from "./publish.ts";
import { phenologyFeature } from "./register.ts";

setDefaultTimeout(60_000);

const REL = "ebird-ebd-relFix-2026";
// 25 km cells: g25_<(lat+90)/0.25>_<(lon+180)/0.25>
const NORTH = { scope: "IN-RJ-JP", cell: "g25_472_1024" }; // 28.1°N, band lat-27-30
const SOUTH = { scope: "IN-KL-TV", cell: "g25_394_1024" }; // 8.6°N, band lat-06-09
const LISTS = 20;

let root: string;
let p: Paths;
let db: Db;
let ctx: FeatureContext;

const inWeeks = (w: number, from: number, to: number) =>
  from <= to ? w >= from && w <= to : w >= from || w <= to;

/**
 * 2016-2025 full, 2026 to week 40 (so the window is 2016-2025). 20 rate-usable outings a week
 * in each district.
 *   pv1  winter visitor: north weeks 40-12, south 44-8 (12 of 20); arrival moves a week with
 *        the year (-1, 0, +1)
 *   pv2  resident (movement 'resident'): every week -> not_applicable
 *   pv3  winter migrant with no records (tier none) -> too_few
 *   pv4  summer migrant seen twice -> too_few
 *   pv5  summer migrant everywhere every week -> a result flagged all_year
 */
async function seed() {
  const effort: string[] = [];
  const detect: string[] = [];
  for (let y = 2016; y <= 2026; y++)
    for (let w = 1; w <= (y === 2026 ? 40 : 48); w++)
      for (const d of [NORTH, SOUTH]) {
        effort.push(
          `(${lit(REL)}, ${lit(d.scope)}, ${lit(d.cell)}, ${y}, ${w}, ${LISTS}, ${LISTS})`,
        );
        const s = (y % 3) - 1;
        const season = d === NORTH ? [40 + s, 12 + s] : [44 + s, 8 + s];
        const hit = (t: string, n: number) =>
          detect.push(
            `(${lit(REL)}, ${lit(d.scope)}, ${lit(d.cell)}, ${y}, ${w}, ${lit(t)}, ${n}, ${n}, NULL, 0, NULL, NULL)`,
          );
        if (inWeeks(w, season[0] as number, season[1] as number)) hit("pv1", 12);
        hit("pv2", 10);
        hit("pv5", 15);
        if (y === 2020 && w === 20) hit("pv4", 1);
      }
  await db.run(`INSERT INTO effort_cube VALUES ${effort.join(", ")}`);
  await db.run(`INSERT INTO detect_cube VALUES ${detect.join(", ")}`);
  await db.run(`INSERT INTO species_profile VALUES
    (${lit(REL)}, 'pv1', 'Fixtura una', 'A', 'winter-migrant', 5000, 2016, 2026, 2),
    (${lit(REL)}, 'pv2', 'Fixtura dua', 'A', 'resident', 5000, 2016, 2026, 2),
    (${lit(REL)}, 'pv3', NULL, 'none', 'winter-migrant', 0, NULL, NULL, 0),
    (${lit(REL)}, 'pv4', 'Fixtura quattuor', 'C', 'summer-migrant', 2, 2020, 2020, 1),
    (${lit(REL)}, 'pv5', 'Fixtura quinque', 'A', 'resident-and-summer-migrant', 5000, 2016, 2026, 2)`);
}

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "parava-phenology-"));
  p = { ...defaultPaths(), dataDir: join(root, "data") };
  await migrateAll(p, () => {});
  db = await Db.open(dbFile(p, "derived"));
  await db.run(readFileSync(new URL("./schema.sql", import.meta.url), "utf8"));
  await seed();
  ctx = {
    db,
    paths: p,
    releaseId: REL,
    log: () => {},
    cache: new Map<string, unknown>([["sensitive", new Map()]]),
  };
});
afterAll(() => {
  db.close();
  rmSync(root, { recursive: true, force: true });
});

const status = async () =>
  Object.fromEntries(
    (
      await db.rows<{ taxon_id: string; status: string }>(
        `SELECT taxon_id, status FROM feature_status WHERE feature = 'phenology' ORDER BY 1`,
      )
    ).map((r) => [r.taxon_id, r.status]),
  );

describe("phenology build", () => {
  test("every species gets a status; only migrants with data get rows", async () => {
    const rows = await phenologyFeature.build(ctx);
    expect(rows).toBeGreaterThan(0);
    expect(await status()).toEqual({
      pv1: "ok",
      pv2: "not_applicable",
      pv3: "too_few",
      pv4: "too_few",
      pv5: "ok",
    });
    const reasons = await db.rows<{ taxon_id: string; reason: string }>(
      "SELECT taxon_id, reason FROM feature_status WHERE taxon_id IN ('pv2', 'pv3', 'pv4') ORDER BY 1",
    );
    expect(reasons.map((r) => r.reason)).toEqual([
      "not a migrant (SoIB: resident)",
      "no eBird records since 2000",
      "no region met the minimums (India: 2 outings with it < 50)",
    ]);
  });

  test("winter visitor: the north fills before the south, the season wraps the year", async () => {
    const r = Object.fromEntries(
      (
        await db.rows<{
          scope_code: string;
          arrive_week: number;
          depart_week: number;
          status: string;
        }>(
          "SELECT scope_code, arrive_week, depart_week, status FROM phenology WHERE taxon_id = 'pv1'",
        )
      ).map((x) => [x.scope_code, x]),
    );
    expect(Object.keys(r).sort()).toEqual([
      "IN",
      "IN-KL",
      "IN-KL-TV",
      "IN-RJ",
      "IN-RJ-JP",
      "lat-06-09",
      "lat-27-30",
    ]);
    expect(r["IN-RJ-JP"]).toMatchObject({ arrive_week: 40, depart_week: 12, status: "ok" });
    expect(r["IN-KL-TV"]).toMatchObject({ arrive_week: 44, depart_week: 8 });
    expect(r["lat-27-30"]?.arrive_week).toBe(40);
    const [sd] = await db.rows<{ arrive_sd_days: number; years_used: number }>(
      "SELECT arrive_sd_days, years_used FROM phenology WHERE taxon_id = 'pv1' AND scope_code = 'IN-RJ-JP'",
    );
    expect(sd?.years_used).toBe(9);
    expect(Number(sd?.arrive_sd_days)).toBeGreaterThan(4); // a week's wobble, ~6 days
    const flags = await db.rows<{ flag: string }>(
      "SELECT DISTINCT flag FROM phenology_flag WHERE taxon_id = 'pv1'",
    );
    expect(flags.map((f) => f.flag)).toEqual(["wraps_year_end"]);
  });

  test("present all year: rows with no arrival, flagged all_year", async () => {
    const r = await db.rows<{ arrive_week: number | null }>(
      "SELECT arrive_week FROM phenology WHERE taxon_id = 'pv5'",
    );
    expect(r.length).toBe(7);
    expect(r.every((x) => x.arrive_week === null)).toBe(true);
    expect(
      await db.count(
        "SELECT count(*) FROM phenology_flag WHERE taxon_id = 'pv5' AND flag = 'all_year'",
      ),
    ).toBe(7);
  });

  test("checks, completeness and the runner's row rules pass", async () => {
    const checks = [
      ...(await phenologyFeature.check(ctx)),
      ...(await completeness(db, REL, [phenologyFeature])),
      ...(await resultRows(db, REL, [phenologyFeature])),
    ];
    expect(checks.filter((c) => !c.ok)).toEqual([]);
    expect(checks.some((c) => c.id === "phenology.golden.rosy-north-first")).toBe(true);
  });

  test("a rebuild replaces the rows", async () => {
    const before = await db.count("SELECT count(*) FROM phenology");
    await phenologyFeature.build(ctx);
    expect(await db.count("SELECT count(*) FROM phenology")).toBe(before);
    expect(await db.count("SELECT count(*) FROM feature_status")).toBe(5);
  });

  test("publish: species bundles without districts, district entries with seasons", async () => {
    const res = (await publishPhenology(ctx)) as Map<string, PhenologyResult>;
    expect([...res.keys()].sort()).toEqual(["pv1", "pv5"]);
    const pv1 = res.get("pv1") as PhenologyResult;
    expect(pv1.years).toEqual([2016, 2025]);
    expect(pv1.districts).toBe(2);
    expect(pv1.regions.map((r) => r.scope)).toEqual([
      "IN",
      "IN-KL",
      "IN-RJ",
      "lat-06-09",
      "lat-27-30",
    ]);
    expect(pv1.regions.find((r) => r.scope === "lat-27-30")).toMatchObject({
      kind: "band",
      arriveWeek: 40,
      departWeek: 12,
      flags: ["wraps_year_end"],
    });
    const districts = await publishPhenologyDistricts(ctx);
    expect(districts.get("IN-RJ-JP")).toEqual([
      {
        taxonId: "pv1",
        arriveWeek: 40,
        departWeek: 12,
        second: null,
        confidence: expect.any(String),
      },
    ]);
  });
});

test("hiddenStates", () => {
  expect([
    ...hiddenStates([{ states: ["IN-KL"] }, { states: ["IN-GA"] }], ["IN-KL", "IN-GA", "IN-RJ"]),
  ]).toEqual(["IN-KL", "IN-GA"]);
  expect(hiddenStates([{ states: "all" }], ["IN-KL", "IN-RJ"]).size).toBe(2);
  expect(hiddenStates(undefined, ["IN-KL"]).size).toBe(0);
});
