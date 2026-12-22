import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { EbdStamp, SensitiveRule } from "@parava/shared";
import {
  DM_RULES,
  type DmDistrictFile,
  dmLocalStatus,
  dmMovementClass,
} from "../../../../shared/src/district_month.ts";
import { Db, lit } from "../../db/duck.ts";
import { migrateAll } from "../../db/migrate.ts";
import { dbFile, defaultPaths, type Paths } from "../../db/paths.ts";
import type { FeatureContext } from "../feature.ts";
import {
  applySchema,
  buildDistrictMonth,
  hiddenStates,
  lastFullYear,
  monthsTouched,
} from "./build.ts";
import { districtMonthChecks } from "./check.ts";
import { districtFiles, speciesResults, writeDistrictFiles } from "./publish.ts";
import { districtMonthFeature } from "./register.ts";

setDefaultTimeout(60_000);

const REL = "ebird-ebd-relFix-2026";
const D1 = "IN-KL-TV"; // counted every month, 40 outings each: ok
const D2 = "IN-KL-ER"; // January-March with 15 outings: limited; the rest too thin to count
const D3 = "IN-TN-CH"; // January only, 40 outings
const C = "g25_400_1000";
const ALL = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
/** First week48 of a month. */
const wk = (m: number) => (m - 1) * 4 + 1;

const SENSITIVE = new Map<string, SensitiveRule[]>([
  ["pvSensAll", [{ states: "all" }]],
  ["pvSensKL", [{ states: ["IN-KL"], from: "03-01", to: "04-30" }]],
  ["pvSensMonths", [{ states: "all", from: "02-01", to: "06-30" }]],
]);

// taxon, movement, tier
const PROFILE: [string, string | null, string][] = [
  ["pvRes", "resident", "A"],
  ["pvWin", "winter-migrant", "A"],
  ["pvMix", "resident-and-summer-migrant", "A"],
  ["pvUnc", "uncertain", "A"],
  ["pvOne", "winter-migrant", "C"],
  ["pvThin", "resident", "C"],
  ["pvSensAll", "resident", "B"],
  ["pvSensKL", "resident", "B"],
  ["pvSensMonths", "resident", "B"],
  ["pvOld", "resident", "C"],
  ["pvNone", null, "none"],
];

let root: string;
let p: Paths;
let db: Db;

async function effort(scope: string, year: number, week: number, n: number) {
  await db.run(
    `INSERT INTO effort_cube VALUES (${lit(REL)}, ${lit(scope)}, ${lit(C)}, ${year}, ${week}, ${n}, ${n})`,
  );
}
async function hits(scope: string, year: number, month: number, taxon: string, n: number) {
  await db.run(`
    INSERT INTO detect_cube (release_id, scope_code, cell25, year, week48, taxon_id, hits_rate,
      hits_all, max_count, n_breeding)
    VALUES (${lit(REL)}, ${lit(scope)}, ${lit(C)}, ${year}, ${wk(month)}, ${lit(taxon)}, ${n}, ${n}, 1, 0)`);
}
/** The same hits in 2020 and 2021 (two years) for each month. */
async function both(scope: string, months: number[], taxon: string, perYear: number) {
  for (const m of months) for (const y of [2020, 2021]) await hits(scope, y, m, taxon, perYear);
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "parava-dm-"));
  p = { ...defaultPaths(), dataDir: join(root, "data") };
  await migrateAll(p, () => {});
  db = await Db.open(dbFile(p, "derived"));
  await applySchema(db);
  for (const [t, movement, tier] of PROFILE)
    await db.run(`
      INSERT INTO species_profile (release_id, taxon_id, data_tier, movement, n_records, n_states)
      VALUES (${lit(REL)}, ${lit(t)}, ${lit(tier)}, ${movement ? lit(movement) : "NULL"},
        ${tier === "none" ? 0 : 500}, 1)`);
  // 2025 is the last full year (a week-48 outing); 2026 stops in October; both outside counts
  await effort("IN-KL-KN", 2025, 48, 1);
  await effort("IN-KL-KN", 2026, 40, 50);
  await effort("IN-KL", 2020, 1, 500); // a state, not a district: never a calendar
  await effort(D1, 2015, 1, 500); // before the window
  for (const m of ALL) for (const y of [2020, 2021]) await effort(D1, y, wk(m), 20);
  for (const m of [1, 2, 3]) await effort(D2, 2020, wk(m), 15);
  for (const m of [4, 5]) await effort(D2, 2020, wk(m), 5);
  await effort(D3, 2020, 1, 40);

  await both(D1, ALL, "pvRes", 5); // 10 of 40 every month
  await both(D1, [11, 12, 1, 2], "pvWin", 8); // 16 of 40
  await both(D1, [3], "pvWin", 2); // 4 of 40: below 75% of the peak
  await both(D1, [6, 7, 8, 9], "pvMix", 10); // the monsoon ...
  for (const m of [1, 2, 3, 4, 5, 10, 11, 12]) await hits(D1, 2020, m, "pvMix", 1); // ... and strays
  await both(D1, ALL, "pvUnc", 4);
  await hits(D1, 2020, 3, "pvOne", 5); // one year only: a vagrant
  await hits(D2, 2020, 1, "pvThin", 2);
  await hits(D2, 2021, 1, "pvThin", 1); // D2 has no 2021 effort, but the cube can't say so: counted
  await both(D1, ALL, "pvSensAll", 5);
  await both(D1, [1, 2], "pvSensKL", 5); // Kerala hides it in spring: left out of Kerala
  await both(D3, [1], "pvSensKL", 2);
  await both(D1, ALL, "pvSensMonths", 5);
  await hits(D1, 2015, 1, "pvOld", 5);
  await hits("IN-KL", 2020, 1, "pvRes", 100); // state-level hits: ignored
});
afterEach(() => {
  db.close();
  rmSync(root, { recursive: true, force: true });
});

const build = () => buildDistrictMonth(db, REL, SENSITIVE, "t1");

type Row = {
  scope_code: string;
  taxon_id: string;
  month: number;
  n_lists: number;
  n_hits: number;
  freq: number;
  best_month: boolean;
  local_status: string;
  status: string;
};
const rowsOf = (taxon: string, scope = D1) =>
  db.rows<Row>(`SELECT * FROM district_month WHERE taxon_id = ${lit(taxon)}
                AND scope_code = ${lit(scope)} ORDER BY month`);
const statusOf = async (taxon: string) =>
  (
    await db.rows<{ status: string; reason: string | null; model_version: string }>(
      `SELECT status, reason, model_version FROM feature_status
       WHERE feature = 'district_month' AND taxon_id = ${lit(taxon)}`,
    )
  )[0];

describe("rules", () => {
  test("movement classes", () => {
    expect(dmMovementClass("resident")).toBe("resident");
    expect(dmMovementClass("resident-extirpated")).toBe("resident");
    expect(dmMovementClass("winter-migrant")).toBe("visitor");
    expect(dmMovementClass("winter-migrant-and-localized-summer-migrant")).toBe("visitor");
    expect(dmMovementClass("passage-migrant")).toBe("visitor");
    expect(dmMovementClass("localized-summer-and-winter-migrant")).toBe("visitor");
    expect(dmMovementClass("resident-and-winter-migrant")).toBe("mixed");
    expect(dmMovementClass("within-india-migrant")).toBe("mixed");
    expect(dmMovementClass("local-migrant-and-winter-migrant")).toBe("mixed");
    expect(dmMovementClass("altitudinal-migrant")).toBe("mixed");
    expect(dmMovementClass("uncertain")).toBe("mixed");
    expect(dmMovementClass(null)).toBe("mixed");
  });

  test("local status", () => {
    expect(dmLocalStatus("visitor", 12, 12)).toBe("visitor");
    expect(dmLocalStatus("resident", 1, 12)).toBe("resident");
    expect(dmLocalStatus("mixed", 9, 12)).toBe("resident");
    expect(dmLocalStatus("mixed", 8, 12)).toBe("visitor");
    // Too few counted months: the movement's first word
    expect(dmLocalStatus("mixed", 3, 3, "resident-and-local-migrant")).toBe("resident");
    expect(dmLocalStatus("mixed", 3, 3, "within-india-migrant")).toBe("visitor");
  });

  test("months a date window touches, across the year end too", () => {
    expect(monthsTouched("02-01", "06-30")).toEqual([2, 3, 4, 5, 6]);
    expect(monthsTouched("05-15", "06-02")).toEqual([5, 6]);
    expect(monthsTouched("11-01", "02-10")).toEqual([1, 2, 11, 12]);
  });

  test("sensitive rules sorted into everywhere, months and states", () => {
    const h = hiddenStates(SENSITIVE);
    expect(h.everywhere).toEqual(["pvSensAll"]);
    expect(h.byState).toEqual([["pvSensKL", "IN-KL"]]);
    expect(h.months.filter(([t]) => t === "pvSensMonths").map(([, m]) => m)).toEqual([
      2, 3, 4, 5, 6,
    ]);
  });
});

describe("buildDistrictMonth", () => {
  test("window: the last 10 full years", async () => {
    expect(await lastFullYear(db, REL)).toBe(2025);
    const r = await build();
    expect(r.years).toEqual([2016, 2025]);
  });

  test("resident: every month, shares of rate-usable outings, all months best", async () => {
    await build();
    const r = await rowsOf("pvRes");
    expect(r.map((x) => x.month)).toEqual(ALL);
    // 2015's 500 outings and the state-level hits stay out
    expect(r.every((x) => x.n_lists === 40 && x.n_hits === 10 && x.freq === 0.25)).toBe(true);
    expect(r.every((x) => x.best_month && x.local_status === "resident" && x.status === "ok")).toBe(
      true,
    );
    expect(await statusOf("pvRes")).toEqual({ status: "ok", reason: null, model_version: "t1" });
  });

  test("winter visitor: best months near the peak only", async () => {
    await build();
    const r = await rowsOf("pvWin");
    expect(r.map((x) => x.month)).toEqual([1, 2, 3, 11, 12]);
    expect(r.filter((x) => x.best_month).map((x) => x.month)).toEqual([1, 2, 11, 12]);
    expect(new Set(r.map((x) => x.local_status))).toEqual(new Set(["visitor"]));
  });

  test("mixed movement: strays don't make a monsoon visitor resident; steady presence does", async () => {
    await build();
    const mix = await rowsOf("pvMix");
    expect(mix).toHaveLength(12);
    expect(mix[0]?.local_status).toBe("visitor");
    expect(mix.filter((x) => x.best_month).map((x) => x.month)).toEqual([6, 7, 8, 9]);
    // near the peak in 4 of 12 counted months, as dmLocalStatus says
    expect(dmLocalStatus(dmMovementClass("resident-and-summer-migrant"), 4, 12)).toBe("visitor");
    const unc = await rowsOf("pvUnc");
    expect(unc[0]?.local_status).toBe("resident");
  });

  test("one-year vagrant, old records and no records are too_few with a reason", async () => {
    await build();
    expect(await rowsOf("pvOne")).toHaveLength(0);
    expect(await statusOf("pvOne")).toMatchObject({
      status: "too_few",
      reason: "5 complete checklists in 2016–2025; no district has 3 in 2 different years",
    });
    expect((await statusOf("pvOld"))?.reason).toBe(
      "no complete checklists from a district report it in 2016–2025",
    );
    expect((await statusOf("pvNone"))?.reason).toBe("no eBird records since 2000");
  });

  test("thin months are limited, too-thin months not counted", async () => {
    await build();
    const r = await rowsOf("pvThin", D2);
    expect(r.map((x) => [x.month, x.n_lists, x.n_hits, x.status])).toEqual([[1, 15, 3, "limited"]]);
    expect(await statusOf("pvThin")).toMatchObject({ status: "limited" });
    const months = await db.rows<{ month: number; status: string }>(
      `SELECT month, status FROM district_month_summary WHERE scope_code = ${lit(D2)} ORDER BY month`,
    );
    expect(months).toEqual([
      { month: 1, status: "limited" },
      { month: 2, status: "limited" },
      { month: 3, status: "limited" },
    ]);
  });

  test("sensitive species: hidden everywhere, in a state, or for part of the year", async () => {
    await build();
    expect(await db.count("SELECT count(*) FROM district_month WHERE taxon_id = 'pvSensAll'")).toBe(
      0,
    );
    expect(await statusOf("pvSensAll")).toMatchObject({ status: "not_applicable" });
    // Kerala hides it in spring: no Kerala district at all, Chennai kept
    const kl = await db.rows<{ scope_code: string }>(
      "SELECT DISTINCT scope_code FROM district_month WHERE taxon_id = 'pvSensKL'",
    );
    expect(kl).toEqual([{ scope_code: D3 }]);
    expect(await statusOf("pvSensKL")).toMatchObject({ status: "ok" });
    const m = await rowsOf("pvSensMonths");
    expect(m.map((x) => x.month)).toEqual([1, 7, 8, 9, 10, 11, 12]);
    expect(await statusOf("pvSensMonths")).toMatchObject({
      status: "limited",
      reason:
        "eBird hides it in all of India in Feb, Mar, Apr, May, Jun; those months are left out",
    });
  });

  test("summary: species per month, residents and visitors", async () => {
    await build();
    const jan = (
      await db.rows<{
        n_lists: number;
        n_species: number;
        n_resident: number;
        n_visitor: number;
        visitor_share: number;
      }>(`SELECT * FROM district_month_summary WHERE scope_code = ${lit(D1)} AND month = 1`)
    )[0];
    // pvRes, pvUnc, pvSensMonths resident; pvWin, pvMix visitors
    expect(jan).toMatchObject({ n_lists: 40, n_species: 5, n_resident: 3, n_visitor: 2 });
    expect(jan?.visitor_share).toBeCloseTo(0.4);
    const districts = await db.rows<{ scope_code: string }>(
      "SELECT DISTINCT scope_code FROM district_month_summary ORDER BY 1",
    );
    expect(districts.map((d) => d.scope_code)).toEqual([D1, D2, D3].sort());
  });

  test("a rebuild replaces the release, never appends", async () => {
    const a = await build();
    const b = await build();
    expect(b.rows).toBe(a.rows);
    expect(
      await db.count("SELECT count(*) FROM feature_status WHERE feature = 'district_month'"),
    ).toBe(PROFILE.length);
  });

  test("the checks pass on the fixture and catch a leak", async () => {
    await build();
    const ok = await districtMonthChecks(db, REL, SENSITIVE);
    expect(ok.filter((c) => !c.ok)).toEqual([]);
    await db.run(`UPDATE district_month SET freq = 1.5 WHERE taxon_id = 'pvRes' AND month = 1`);
    await db.run(`
      INSERT INTO district_month (release_id, scope_code, taxon_id, month, n_lists, n_hits, freq,
        best_month, model_version, status, local_status)
      VALUES (${lit(REL)}, ${lit(D1)}, 'pvSensAll', 1, 40, 1, 0.025, FALSE, 't1', 'ok', 'resident')`);
    const bad = (await districtMonthChecks(db, REL, SENSITIVE))
      .filter((c) => !c.ok)
      .map((c) => c.id);
    expect(bad).toContain("district_month.values");
    expect(bad).toContain("district_month.sensitive");
  });
});

describe("publish", () => {
  const stamp: EbdStamp = { release: REL, builtAt: "2026-12-16T00:00:00Z", models: {} };

  test("species results: districts, standing, best months, hidden months", async () => {
    await build();
    const r = await speciesResults(db, REL, SENSITIVE);
    expect(r.has("pvOne")).toBe(false);
    expect(r.get("pvWin")).toEqual({
      years: [2016, 2025],
      nDistricts: 1,
      nResident: 0,
      nVisitor: 1,
      hiddenMonths: [],
      districts: [
        { code: D1, local: "visitor", best: [1, 2, 11, 12], peak: 0.4, months: 5, limited: false },
      ],
    });
    expect(r.get("pvSensMonths")?.hiddenMonths).toEqual([2, 3, 4, 5, 6]);
    expect(r.get("pvThin")?.districts[0]).toMatchObject({ code: D2, limited: true });
  });

  test("district files: twelve months, shares with 0 and null, written to disk", async () => {
    await build();
    const files = await districtFiles(db, REL, stamp, SENSITIVE);
    expect([...files.keys()].sort()).toEqual([D1, D2, D3].sort());
    const d2 = files.get(D2) as DmDistrictFile;
    expect(d2.months.map((m) => m.nLists)).toEqual([15, 15, 15, ...Array(9).fill(null)]);
    expect(d2.months[0]).toMatchObject({ nSpecies: 1, limited: true });
    expect(d2.species).toEqual([
      {
        taxonId: "pvThin",
        local: "resident",
        best: [1],
        share: [0.2, 0, 0, ...Array(9).fill(null)],
      },
    ]);
    const d1 = files.get(D1) as DmDistrictFile;
    expect(d1.species.slice(0, 2).map((s) => s.taxonId)).toEqual(["pvMix", "pvWin"]); // highest peak first
    const sm = d1.species.find((s) => s.taxonId === "pvSensMonths");
    expect(sm?.share).toEqual([
      0.25,
      null,
      null,
      null,
      null,
      null,
      0.25,
      0.25,
      0.25,
      0.25,
      0.25,
      0.25,
    ]);

    const dir = join(root, "out");
    expect(writeDistrictFiles(dir, files)).toBe(3);
    expect(readdirSync(join(dir, "districts")).sort()).toEqual(
      ["index.json", `${D1}.json`, `${D2}.json`, `${D3}.json`].sort(),
    );
    const back = JSON.parse(readFileSync(join(dir, "districts", `${D2}.json`), "utf8"));
    expect(back).toEqual(d2);
  });
});

describe("registry entry", () => {
  test("builds through the feature interface with a status for every species", async () => {
    const ctx: FeatureContext = {
      db,
      paths: p,
      releaseId: REL,
      log: () => {},
      cache: new Map<string, unknown>([["sensitive", SENSITIVE]]),
    };
    expect(districtMonthFeature).toMatchObject({
      name: "district_month",
      version: "1",
      level: "species",
      dependsOn: ["cube", "species_profile"],
    });
    expect(districtMonthFeature.rules).toMatchObject({ minMonthLists: DM_RULES.minMonthLists });
    const n = await districtMonthFeature.build(ctx);
    expect(n).toBeGreaterThan(0);
    expect((await districtMonthFeature.check(ctx)).filter((c) => !c.ok)).toEqual([]);
    expect((await districtMonthFeature.publish?.(ctx))?.size).toBeGreaterThan(0);
    expect(await districtMonthFeature.fingerprint(ctx)).toMatch(/^[0-9a-f]{16}$/);
  });
});
