import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { coverageBand } from "../../../../shared/src/coverage.ts";
import { Db, lit } from "../../db/duck.ts";
import { migrateAll } from "../../db/migrate.ts";
import { dbFile, defaultPaths, type Paths } from "../../db/paths.ts";
import type { Feature } from "../feature.ts";
import { refreshRelease } from "../runner.ts";
import { buildCoverage, coverageWindow } from "./build.ts";
import { coverageChecks } from "./check.ts";
import { publishCoverage } from "./publish.ts";
import { coverageFeature } from "./register.ts";
import { COVERAGE_RULES } from "./rules.ts";

setDefaultTimeout(60_000);

const REL = "ebird-ebd-relFix-2026";
/** A three-year window, two years with data to be 'ok'. */
const RULES = { ...COVERAGE_RULES, windowYears: 3, minYears: 2 };

let root: string;
let p: Paths;
let db: Db;

// scope, cell, year, week48, n_rate, n_all
const EFFORT: [string, string, number, number, number, number][] = [
  // Thiruvananthapuram: January every year, one December week, one May outing
  ["IN-KL-TV", "A", 2019, 1, 40, 50],
  ["IN-KL-TV", "A", 2020, 1, 40, 50],
  ["IN-KL-TV", "A", 2021, 1, 40, 50],
  ["IN-KL-TV", "A", 2021, 48, 10, 10],
  ["IN-KL-TV", "B", 2021, 18, 5, 6],
  ["IN-KL-TV", "A", 2022, 10, 7, 7], // partial year: outside the window
  // Ernakulam: one July trip; one cell visited only before the window
  ["IN-KL-KM", "C", 2020, 25, 2, 3],
  ["IN-KL-KM", "D", 2018, 1, 0, 1],
  // Chennai: before the window only
  ["IN-TN-MD", "E", 2018, 1, 3, 3],
  // Kerala, no district: counts for the state only
  ["IN-KL", "A", 2020, 40, 1, 1],
];

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "parava-coverage-"));
  p = { ...defaultPaths(), dataDir: join(root, "data") };
  await migrateAll(p, () => {});
  db = await Db.open(dbFile(p, "derived"));
  // migration 006 already applies the columns from schema.sql
  for (const [scope, cell, year, week, rate, all] of EFFORT)
    await db.run(`
      INSERT INTO effort_cube (release_id, scope_code, cell25, year, week48, n_rate, n_all)
      VALUES (${lit(REL)}, ${lit(scope)}, ${lit(`g25_${cell}`)}, ${year}, ${week}, ${rate}, ${all})`);
});
afterEach(() => {
  db.close();
  rmSync(root, { recursive: true, force: true });
});

interface Row {
  scope_code: string;
  season: string;
  level: string;
  n_years: number;
  n_rate: number;
  n_all: number;
  n_cells: number;
  n_cells_known: number;
  band: string;
  gap_rank: number;
  gap_rank_state: number | null;
  status: string;
}

const row = async (scope: string, season: string): Promise<Row> => {
  const [r] = await db.rows<Row & Record<string, unknown>>(`
    SELECT scope_code, season, level, n_years, n_rate, n_all, n_cells, n_cells_known, band,
           gap_rank, gap_rank_state, status
    FROM coverage WHERE release_id = ${lit(REL)} AND scope_code = ${lit(scope)} AND season = ${lit(season)}`);
  if (!r) throw new Error(`no row for ${scope} ${season}`);
  return r;
};

describe("coverage", () => {
  test("the window is the last full years, a partial year left out", async () => {
    expect(await coverageWindow(db, REL, RULES)).toEqual([2019, 2021]);
    expect(await coverageWindow(db, REL)).toEqual([2018, 2021]); // not before the first year
    expect(await coverageWindow(db, "nothing")).toBeNull();
  });

  test("a row for every place and season, zeros included", async () => {
    // 3 districts + 2 states, 5 seasons each
    expect(await buildCoverage(db, REL, RULES)).toBe(25);
    expect(await row("IN-TN-MD", "year")).toMatchObject({
      level: "district",
      n_rate: 0,
      n_all: 0,
      n_years: 0,
      n_cells: 0,
      n_cells_known: 1,
      band: "none",
      status: "limited",
    });
  });

  test("outings, years, cells, bands and status", async () => {
    await buildCoverage(db, REL, RULES);
    // 130 outings over 3 winter months x 3 years: 14.4 a month
    expect(await row("IN-KL-TV", "winter")).toMatchObject({
      n_rate: 130,
      n_all: 160,
      n_years: 3,
      n_cells: 1,
      n_cells_known: 2,
      band: "good",
      status: "ok",
    });
    expect(await row("IN-KL-TV", "summer")).toMatchObject({
      n_rate: 5,
      n_years: 1,
      band: "thin",
      status: "limited",
    });
    // 135 over 12 months x 3 years: 3.75 a month; the 2022 outings are not counted
    expect(await row("IN-KL-TV", "year")).toMatchObject({
      n_rate: 135,
      n_all: 166,
      n_years: 3,
      n_cells: 2,
      band: "fair",
    });
    expect(await row("IN-KL-KM", "monsoon")).toMatchObject({ n_rate: 2, n_all: 3, band: "thin" });
    expect(await row("IN-KL-KM", "winter")).toMatchObject({ n_rate: 0, band: "none" });
  });

  test("states hold every outing in them, districtless ones too", async () => {
    await buildCoverage(db, REL, RULES);
    expect(await row("IN-KL", "year")).toMatchObject({
      level: "state",
      n_rate: 138,
      n_all: 170,
      n_cells_known: 4, // a cell shared by a district and the districtless outing counts once
      gap_rank: 2,
      gap_rank_state: null,
    });
    expect(await row("IN-KL", "post_monsoon")).toMatchObject({ n_rate: 1, n_cells: 1 });
    expect(await row("IN-TN", "year")).toMatchObject({ n_rate: 0, gap_rank: 1 });
  });

  test("gap ranks: fewest outings per known cell first, ties share a rank", async () => {
    await buildCoverage(db, REL, RULES);
    const w = (s: string) => row(s, "winter");
    expect((await w("IN-KL-KM")).gap_rank).toBe(1);
    expect((await w("IN-TN-MD")).gap_rank).toBe(1);
    expect((await w("IN-KL-TV")).gap_rank).toBe(3);
    expect((await w("IN-KL-KM")).gap_rank_state).toBe(1);
    expect((await w("IN-KL-TV")).gap_rank_state).toBe(2);
    expect((await w("IN-TN-MD")).gap_rank_state).toBe(1);
  });

  test("a rebuild replaces the release's rows", async () => {
    await buildCoverage(db, REL, RULES);
    expect(await buildCoverage(db, REL, RULES)).toBe(25);
  });

  test("the checks pass on a good build and catch a broken one", async () => {
    await buildCoverage(db, REL, RULES);
    const ok = await coverageChecks(db, REL, RULES);
    expect(ok.filter((c) => !c.ok)).toEqual([]);
    expect(ok.find((c) => c.id === "coverage.well-birded")?.detail).toContain("none");

    await db.run(
      `UPDATE coverage SET n_rate = 1 WHERE scope_code = 'IN-TN-MD' AND season = 'winter'`,
    );
    await db.run(`DELETE FROM coverage WHERE scope_code = 'IN-TN-MD' AND season = 'summer'`);
    const bad = (await coverageChecks(db, REL, RULES)).filter((c) => !c.ok).map((c) => c.id);
    expect(bad).toContain("coverage.places");
    expect(bad).toContain("coverage.season-totals");
    expect(bad).toContain("coverage.values.band");
    expect(bad).toContain("coverage.values.outings");
  });

  test("published: one result per place, seasons and ranks out of how many", async () => {
    await buildCoverage(db, REL, RULES);
    const pub = await publishCoverage(db, REL);
    expect(pub.size).toBe(5);
    const tv = pub.get("IN-KL-TV");
    expect(tv).toMatchObject({
      level: "district",
      years: [2019, 2021],
      nRanked: 3,
      nRankedState: 2,
    });
    expect(Object.keys(tv?.seasons ?? {}).sort()).toEqual(
      ["monsoon", "post_monsoon", "summer", "winter", "year"].sort(),
    );
    expect(tv?.seasons.winter).toEqual({
      nRate: 130,
      nAll: 160,
      nYears: 3,
      nCells: 1,
      nCellsKnown: 2,
      band: "good",
      gapRank: 3,
      gapRankState: 2,
      status: "ok",
    });
    expect(pub.get("IN-KL")).toMatchObject({ level: "state", nRanked: 2, nRankedState: null });
  });

  test("runs in the refresh after the cube, and needs no species status", async () => {
    const stubCube: Feature = {
      name: "cube",
      version: "cube-1",
      dependsOn: [],
      level: "base",
      rules: {},
      tables: [],
      fingerprint: async () => "x",
      build: async () => 0,
      check: async () => [],
    };
    await db.run(`
      INSERT INTO feature_run (feature, version, release_id, input_fingerprint, rules_hash, n_rows,
        started_at, finished_at, status)
      VALUES ('cube', 'cube-1', ${lit(REL)}, 'x', 'y', 0, current_timestamp::TIMESTAMP,
        current_timestamp::TIMESTAMP, 'ok')`);
    const r = await refreshRelease(db, p, REL, {
      features: [stubCube, coverageFeature],
      only: "coverage",
    });
    expect(r.steps.find((s) => s.feature === "coverage")).toMatchObject({
      action: "built",
      rows: 25, // 3 districts and 2 states, 5 seasons each
    });
    // The fixture has no species_profile, so only the runner's profile.present fails
    expect(r.checks.filter((c) => !c.ok).map((c) => c.id)).toEqual(["profile.present"]);
    expect(r.checks.some((c) => c.id === "coverage.status-complete")).toBe(false);
    expect(await db.count(`SELECT count(*) FROM feature_status WHERE feature = 'coverage'`)).toBe(
      0,
    );
  });

  test("bands follow the shared thresholds", () => {
    expect(coverageBand(0)).toBe("none");
    expect(coverageBand(0.5)).toBe("thin");
    expect(coverageBand(COVERAGE_RULES.bands.fair)).toBe("fair");
    expect(coverageBand(COVERAGE_RULES.bands.good)).toBe("good");
    expect(coverageBand(Number.NaN)).toBe("none");
  });
});
