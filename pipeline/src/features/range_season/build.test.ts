import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  overlapD,
  type RangeSeasonResult,
  relativeOverlap,
  seasonWeeks,
} from "../../../../shared/src/range_season.ts";
import { Db, lit } from "../../db/duck.ts";
import { migrateAll } from "../../db/migrate.ts";
import { dbFile, defaultPaths, type Paths } from "../../db/paths.ts";
import { completeness, resultRows } from "../runner.ts";
import { buildRangeSeason, yearWindow } from "./build.ts";
import { rangeSeasonChecks } from "./check.ts";
import { districtResults, speciesResults } from "./publish.ts";
import { rangeSeasonFeature } from "./register.ts";
import {
  decide,
  isMigrant,
  RANGE_SEASON_RULES,
  type Rules,
  type SeasonStats,
  type SpeciesStats,
  seasonPresent,
} from "./rules.ts";

setDefaultTimeout(60_000);

const REL = "ebird-ebd-relFix-2026";
const WINTER_WEEK = 1; // early January
const SUMMER_WEEK = 21; // early June
const YEARS = [2016, 2017, 2018, 2019, 2020, 2021, 2022, 2023, 2024, 2025];
/** Twelve cells, south to north, each its own district; cells 0-5 south, 6-11 north. */
const CELLS = Array.from({ length: 12 }, (_, i) => ({
  cell: `g25_${400 + i * 8}_1000`,
  scope: `IN-FX-${String(i).padStart(2, "0")}`,
}));
const south = [0, 1, 2, 3, 4, 5];
const north = [6, 7, 8, 9, 10, 11];
const all = [...south, ...north];

/** Species: taxon, movement, tier, and where it is each season (cells, hits a year). */
interface Fixture {
  taxon: string;
  movement: string | null;
  tier: "A" | "B" | "C" | "none";
  winter: number[];
  summer: number[];
  hits?: number;
  breeding?: number;
}
const SPECIES: Fixture[] = [
  // Winters in the south, breeds in the north: two homes
  { taxon: "pvMig", movement: "within-india-migrant", tier: "A", winter: south, summer: north },
  // Everywhere all year
  { taxon: "pvRes", movement: "resident", tier: "A", winter: all, summer: all },
  // A 'resident' whose data shows two homes: flagged
  { taxon: "pvShift", movement: "resident", tier: "A", winter: south, summer: north },
  // A migrant everywhere all year: ok, not distinct
  { taxon: "pvSame", movement: "resident-and-winter-migrant", tier: "A", winter: all, summer: all },
  // Winter only
  { taxon: "pvWin", movement: "winter-migrant", tier: "A", winter: all, summer: [] },
  // A few outings
  { taxon: "pvFew", movement: "winter-migrant", tier: "C", winter: [0], summer: [], hits: 1 },
  { taxon: "pvPass", movement: "passage-migrant", tier: "A", winter: all, summer: all },
  { taxon: "pvGone", movement: "winter-migrant-extirpated", tier: "C", winter: [], summer: [] },
  { taxon: "pvNone", movement: "summer-migrant", tier: "none", winter: [], summer: [] },
];

let root: string;
let p: Paths;
let db: Db;

async function insert(table: string, cols: string, rows: string[]) {
  for (let i = 0; i < rows.length; i += 500)
    await db.run(`INSERT INTO ${table} (${cols}) VALUES ${rows.slice(i, i + 500).join(",")}`);
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "parava-range-season-"));
  p = { ...defaultPaths(), dataDir: join(root, "data") };
  await migrateAll(p, () => {});
  db = await Db.open(dbFile(p, "derived"));
  await db.run(readFileSync(new URL("./schema.sql", import.meta.url), "utf8"));
  const rel = lit(REL);
  await insert(
    "species_profile",
    "release_id, taxon_id, ebd_name, data_tier, movement, n_records, first_year, last_year, n_states",
    SPECIES.map(
      (s) =>
        `(${rel}, ${lit(s.taxon)}, ${lit(`Fixtura ${s.taxon}`)}, ${lit(s.tier)}, ${s.movement ? lit(s.movement) : "NULL"}, 0, NULL, NULL, 0)`,
    ),
  );
  // 20 rate-usable outings per cell, year and season week; week 48 makes 2025 a full year
  const effort: string[] = [];
  for (const c of CELLS)
    for (const y of YEARS)
      for (const w of [WINTER_WEEK, SUMMER_WEEK])
        effort.push(`(${rel}, ${lit(c.scope)}, ${lit(c.cell)}, ${y}, ${w}, 20, 25)`);
  effort.push(`(${rel}, 'IN-FX-00', ${lit(CELLS[0]?.cell ?? "")}, 2025, 48, 0, 1)`);
  // A partial 2026 must be left out
  effort.push(`(${rel}, 'IN-FX-00', ${lit(CELLS[0]?.cell ?? "")}, 2026, 1, 20, 20)`);
  await insert(
    "effort_cube",
    "release_id, scope_code, cell25, year, week48, n_rate, n_all",
    effort,
  );
  const det: string[] = [];
  for (const s of SPECIES)
    for (const [week, cells] of [
      [WINTER_WEEK, s.winter],
      [SUMMER_WEEK, s.summer],
    ] as const)
      for (const i of cells)
        for (const y of YEARS) {
          const c = CELLS[i];
          if (!c || (s.hits === 1 && y !== 2020)) continue;
          const h = s.hits ?? 5;
          const b = week === SUMMER_WEEK ? (s.breeding ?? 1) : 0;
          det.push(
            `(${rel}, ${lit(c.scope)}, ${lit(c.cell)}, ${y}, ${week}, ${lit(s.taxon)}, ${h}, ${h}, 3, ${b}, NULL, NULL)`,
          );
        }
  await insert(
    "detect_cube",
    "release_id, scope_code, cell25, year, week48, taxon_id, hits_rate, hits_all, max_count, n_breeding, first_date, last_date",
    det,
  );
});
afterEach(() => {
  db.close();
  rmSync(root, { recursive: true, force: true });
});

const statusOf = async (taxon: string) =>
  db.rows<{ status: string; reason: string | null; model_version: string }>(
    `SELECT status, reason, model_version FROM feature_status
     WHERE release_id = ${lit(REL)} AND feature = 'range_season' AND taxon_id = ${lit(taxon)}`,
  );

describe("range_season build", () => {
  test("window is the last 10 full years", async () => {
    expect(await yearWindow(db, REL)).toEqual([2016, 2025]);
  });

  test("a status for every species, the right one for each", async () => {
    const r = await buildRangeSeason(db, REL);
    expect(r.years).toEqual([2016, 2025]);
    const want: Record<string, string> = {
      pvMig: "ok",
      pvRes: "not_applicable",
      pvShift: "ok",
      pvSame: "ok",
      pvWin: "not_applicable",
      pvFew: "too_few",
      pvPass: "not_applicable",
      pvGone: "not_applicable",
      pvNone: "too_few",
    };
    for (const [taxon, status] of Object.entries(want)) {
      const [row] = await statusOf(taxon);
      expect(`${taxon} ${row?.status}`).toBe(`${taxon} ${status}`);
      expect(row?.model_version).toBe("1");
    }
    expect((await statusOf("pvWin"))[0]?.reason).toContain("winter only");
    expect((await statusOf("pvRes"))[0]?.reason).toContain("no clear seasonal shift");
    expect(r.statuses).toEqual({ ok: 3, not_applicable: 4, too_few: 2 });
  });

  test("species rows: distinct ranges, overlap and latitudes", async () => {
    await buildRangeSeason(db, REL);
    const rows = await db.rows<{
      taxon_id: string;
      level: string;
      overlap: number;
      overlap_raw: number;
      within: number;
      is_distinct: boolean;
      n_units: number;
      flag: string | null;
      w_hits: number;
      s_hits: number;
      w_lists: number;
      s_breeding: number;
      w_lat: number;
      s_lat: number;
    }>(`SELECT * FROM range_season_species WHERE release_id = ${lit(REL)} ORDER BY taxon_id`);
    const by = new Map(rows.map((r) => [r.taxon_id, r]));
    expect([...by.keys()]).toEqual(["pvMig", "pvSame", "pvShift"]);
    const mig = by.get("pvMig");
    expect(mig?.level).toBe("cell");
    expect(mig?.overlap).toBe(0);
    expect(mig?.within).toBeCloseTo(1, 9);
    expect(mig?.is_distinct).toBe(true);
    expect(mig?.n_units).toBe(12);
    expect(mig?.w_hits).toBe(6 * 10 * 5);
    expect(mig?.s_hits).toBe(6 * 10 * 5);
    expect(mig?.w_lists).toBe(12 * 10 * 20); // 2026 left out
    expect(mig?.s_breeding).toBe(6 * 10);
    expect(Number(mig?.s_lat)).toBeGreaterThan(Number(mig?.w_lat) + 5);
    expect(by.get("pvSame")?.overlap).toBeCloseTo(1, 9);
    expect(by.get("pvSame")?.is_distinct).toBe(false);
    expect(by.get("pvShift")?.flag).toBe("resident-shift");
  });

  test("place rows: shares by cell and district, only for species with a result", async () => {
    await buildRangeSeason(db, REL);
    const cells = await db.rows<{ taxon_id: string; season: string; n: number; f: number }>(`
      SELECT taxon_id, season, count(*)::INTEGER AS n, max(freq) AS f FROM range_season
      WHERE release_id = ${lit(REL)} GROUP BY ALL ORDER BY ALL`);
    expect(cells).toEqual([
      { taxon_id: "pvMig", season: "summer", n: 6, f: 0.25 },
      { taxon_id: "pvMig", season: "winter", n: 6, f: 0.25 },
      { taxon_id: "pvSame", season: "summer", n: 12, f: 0.25 },
      { taxon_id: "pvSame", season: "winter", n: 12, f: 0.25 },
      { taxon_id: "pvShift", season: "summer", n: 6, f: 0.25 },
      { taxon_id: "pvShift", season: "winter", n: 6, f: 0.25 },
    ]);
    const d = await db.count(
      `SELECT count(*) FROM range_season_district WHERE release_id = ${lit(REL)} AND taxon_id = 'pvMig'`,
    );
    expect(d).toBe(12);
  });

  test("falls back to districts as 'limited' when cells are too few", async () => {
    const r = await buildRangeSeason(db, REL, {
      rules: { ...RANGE_SEASON_RULES, minOverlapCells: 50 } as Rules,
    });
    expect((await statusOf("pvMig"))[0]?.status).toBe("limited");
    // A resident needs cells: no flag from districts
    expect((await statusOf("pvShift"))[0]?.status).toBe("not_applicable");
    expect(r.decisions.get("pvMig")?.level).toBe("district");
    const checks = await rangeSeasonChecks(db, REL);
    expect(checks.filter((c) => !c.ok)).toEqual([]);
  });

  test("a rebuild replaces the release's rows", async () => {
    const a = await buildRangeSeason(db, REL);
    const b = await buildRangeSeason(db, REL);
    expect(b.rows).toBe(a.rows);
    expect(
      await db.count(`SELECT count(*) FROM feature_status WHERE feature = 'range_season'`),
    ).toBe(SPECIES.length);
  });

  test("checks pass, and the runner's completeness and result-row checks agree", async () => {
    await buildRangeSeason(db, REL);
    const own = await rangeSeasonChecks(db, REL);
    expect(own.filter((c) => !c.ok)).toEqual([]);
    expect(own.some((c) => c.id.includes("golden"))).toBe(false); // not in the fixture
    const feature = rangeSeasonFeature;
    const runner = [
      ...(await completeness(db, REL, [feature])),
      ...(await resultRows(db, REL, [feature])),
    ];
    expect(runner.filter((c) => !c.ok)).toEqual([]);
  });

  test("publish: the species result and the district part", async () => {
    await buildRangeSeason(db, REL);
    const out = await speciesResults(db, REL);
    expect([...out.keys()].sort()).toEqual(["pvMig", "pvSame", "pvShift"]);
    const mig = out.get("pvMig") as RangeSeasonResult;
    expect(mig.years).toEqual([2016, 2025]);
    expect(mig.distinct).toBe(true);
    expect(mig.flags).toEqual([]);
    expect(mig.winter.freq).toBeCloseTo(300 / 2400, 4);
    expect(mig.cells.winter).toHaveLength(6);
    expect(mig.cells.winter[0]).toEqual([CELLS[0]?.cell ?? "", 200, 50, 0]);
    expect(mig.districts.summer[0]).toEqual([CELLS[6]?.scope ?? "", 200, 50, 10]);
    expect((out.get("pvShift") as RangeSeasonResult).flags).toEqual(["resident-shift"]);
    const districts = await districtResults(db, REL);
    expect(districts.get(CELLS[0]?.scope ?? "")).toEqual([
      { taxonId: "pvMig", winter: 0.25, summer: null, nBreeding: 0 },
      { taxonId: "pvSame", winter: 0.25, summer: 0.25, nBreeding: 10 },
      { taxonId: "pvShift", winter: 0.25, summer: null, nBreeding: 0 },
    ]);
  });
});

const season = (o: Partial<SeasonStats> = {}): SeasonStats => ({
  hits: 1000,
  freq: 0.01,
  breeding: 0,
  cells: 50,
  ...o,
});
const stats = (o: Partial<SpeciesStats> = {}): SpeciesStats => ({
  movement: "within-india-migrant",
  winter: season(),
  summer: season(),
  cell: { overlap: 0.2, within: 0.8, between: 0.16, units: 100 },
  district: { overlap: 0.3, within: 0.9, between: 0.27, units: 40 },
  ...o,
});

describe("range_season rules", () => {
  test("seasons are Dec-Feb and May-Aug in week48", () => {
    expect(seasonWeeks("winter")).toEqual([45, 46, 47, 48, 1, 2, 3, 4, 5, 6, 7, 8]);
    expect(seasonWeeks("summer")).toEqual([
      17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32,
    ]);
  });

  test("Schoener's D and the relative overlap", () => {
    expect(
      overlapD([
        [1, 0],
        [0, 1],
      ]),
    ).toBe(0);
    expect(
      overlapD([
        [1, 2],
        [3, 6],
      ]),
    ).toBeCloseTo(1, 12);
    expect(
      overlapD([
        [1, 1],
        [1, 0],
      ]),
    ).toBeCloseTo(0.5, 12);
    expect(overlapD([[0, 1]])).toBeNull();
    expect(relativeOverlap(0.3, 0.6)).toBeCloseTo(0.5, 12);
    expect(relativeOverlap(0.7, 0.6)).toBe(1);
    expect(relativeOverlap(0.3, null)).toBeNull();
  });

  test("migrant classes", () => {
    expect(isMigrant("resident-and-altitudinal-migrant")).toBe(true);
    expect(isMigrant("resident")).toBe(false);
    expect(isMigrant("winter-migrant-extirpated")).toBe(false);
    expect(isMigrant(null)).toBe(false);
  });

  test("relative overlap sets ok/distinct; districts give limited", () => {
    const d = decide(stats());
    expect(d).toMatchObject({ status: "ok", level: "cell", distinct: true });
    expect(d.overlap).toBeCloseTo(0.2, 9);
    expect(
      decide(stats({ cell: { overlap: 0.6, within: 0.7, between: 0.6, units: 100 } })),
    ).toMatchObject({ status: "ok", distinct: false });
    // Too few cells, or too noisy (within below minWithin): districts
    expect(
      decide(stats({ cell: { overlap: 0.1, within: 0.8, between: 0.1, units: 5 } })),
    ).toMatchObject({ status: "limited", level: "district" });
    expect(
      decide(stats({ cell: { overlap: 0.1, within: 0.1, between: 0.05, units: 100 } })),
    ).toMatchObject({ status: "limited" });
    expect(
      decide(
        stats({
          cell: { overlap: 0.1, within: 0.8, between: 0.1, units: 5 },
          district: { overlap: null, within: null, between: null, units: 2 },
        }),
      ).status,
    ).toBe("too_few");
  });

  test("a resident needs a clear shift at cell level", () => {
    const shift = stats({
      movement: "resident",
      cell: { overlap: 0.1, within: 0.8, between: 0.2, units: 100 },
    });
    expect(decide(shift)).toMatchObject({ status: "ok", flags: ["resident-shift"] });
    const mild = stats({
      movement: "resident",
      cell: { overlap: 0.3, within: 0.8, between: 0.32, units: 100 },
    });
    expect(decide(mild).status).toBe("not_applicable"); // 0.4 >= residentMaxOverlap
    expect(
      decide(
        stats({ movement: "resident", winter: season({ hits: 10 }), summer: season({ hits: 10 }) }),
      ),
    ).toMatchObject({ status: "not_applicable" });
    // Unknown movement is read as resident: the default stats (0.2) show a clear shift
    expect(decide(stats({ movement: null })).flags).toEqual(["resident-shift"]);
    const same = { overlap: 0.7, within: 0.8, between: 0.72, units: 100 };
    expect(decide(stats({ movement: null, cell: same })).status).toBe("not_applicable");
  });

  test("season presence: share, breeding route in summer only, SoIB's off-season", () => {
    const r = RANGE_SEASON_RULES;
    const main = season({ freq: 0.1 });
    // 5% of the other season's share: present only with breeding evidence, in summer
    const low = season({ freq: 0.005, breeding: 10 });
    expect(seasonPresent("summer", low, main, r, "within-india-migrant")).toBe(true);
    expect(seasonPresent("winter", low, main, r, "within-india-migrant")).toBe(false);
    expect(seasonPresent("summer", season({ freq: 0.005 }), main, r, "within-india-migrant")).toBe(
      false,
    );
    // Under the breeding floor (2%): lingering ducks with 'H' codes
    expect(seasonPresent("summer", season({ freq: 0.001, breeding: 20 }), main, r, null)).toBe(
      false,
    );
    // A winter migrant's summer needs a quarter of winter's share, breeding or not
    expect(
      seasonPresent("summer", season({ freq: 0.015, breeding: 50 }), main, r, "winter-migrant"),
    ).toBe(false);
    expect(seasonPresent("summer", season({ freq: 0.03 }), main, r, "winter-migrant")).toBe(true);
    // Too few hits or cells
    expect(seasonPresent("summer", season({ hits: 29 }), main, r, null)).toBe(false);
    expect(seasonPresent("summer", season({ cells: 2 }), main, r, null)).toBe(false);
  });

  test("one-season migrants, passage migrants and extirpated species don't apply", () => {
    expect(decide(stats({ summer: season({ hits: 0, freq: 0, cells: 0 }) }))).toMatchObject({
      status: "not_applicable",
    });
    expect(decide(stats({ movement: "passage-migrant" })).status).toBe("not_applicable");
    expect(decide(stats({ movement: "resident-extirpated" })).status).toBe("not_applicable");
    expect(
      decide(stats({ winter: season({ hits: 20 }), summer: season({ hits: 20 }) })).status,
    ).toBe("too_few");
  });
});
