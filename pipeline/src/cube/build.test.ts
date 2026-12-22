import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ebdTier, type SensitiveRule } from "@parava/shared";
import { Db, lit } from "../db/duck.ts";
import { migrateAll } from "../db/migrate.ts";
import { dbFile, defaultPaths, type Paths } from "../db/paths.ts";
import { buildCube, maskSql, tierSql } from "./build.ts";
import { cubeChecks, failed } from "./check.ts";

setDefaultTimeout(60_000);

const REL = "ebird-ebd-relFix-2026";
const C1 = "g25_400_1000";
const C2 = "g25_401_1001";
const C3 = "g25_360_1010";

// list_id, group_id, date, state, scope, cell, rate_ok
const LISTS: [string, string | null, string, string, string, string | null, boolean][] = [
  // One shared outing in two copies that disagree on place and date: S1 (the lowest) wins
  ["S1", "G1", "2020-01-03", "IN-KL", "IN-KL-TV", C1, true],
  ["S2", "G1", "2020-01-10", "IN-KL", "IN-KL-WA", C2, false],
  ["S3", null, "2020-06-05", "IN-TN", "IN-TN", C3, false],
  ["S4", null, "2020-06-06", "IN-TN", "IN-TN-CH", null, true], // no cell: left out
  ["S5", null, "2020-01-05", "IN-KL", "IN-KL-TV", C1, true],
];
// list_id, taxon, how_many (null = 'X'), approved, breeding code
const OBS: [string, string, number | null, boolean, string | null][] = [
  ["S1", "pv1", 5, true, "F"], // flyover: not breeding evidence
  ["S2", "pv1", 7, true, "NY"], // same outing: one hit, largest count, breeding from any copy
  ["S2", "pv2", 1, true, null], // sensitive in Kerala: masked
  ["S3", "pv1", null, true, null],
  ["S3", "pv2", 2, true, null],
  ["S4", "pv1", 3, true, null],
  ["S5", "pv1", 9, false, null], // not approved
];
const SENSITIVE = new Map<string, SensitiveRule[]>([["pv2", [{ states: ["IN-KL"] }]]]);

let root: string;
let p: Paths;
let db: Db;

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "parava-cube-"));
  p = { ...defaultPaths(), dataDir: join(root, "data") };
  await migrateAll(p, () => {});
  db = await Db.open(dbFile(p, "derived"));
  await db.run(`INSERT INTO source_load (release_id, source_id, file_name, loaded_at)
                VALUES (${lit(REL)}, 'ebird-ebd', 'fixture.txt', TIMESTAMP '2026-12-01 00:00:00')`);
  for (const [id, g, d, st, sc, cell, ok] of LISTS) {
    await db.run(`
      INSERT INTO ebd_checklist (list_id, group_id, obs_date, year, week48, state_code, scope_code,
        lat, lon, cell25, complete, release_id, group_key, era, rate_ok)
      VALUES (${lit(id)}, ${g ? lit(g) : "NULL"}, DATE ${lit(d)}, year(DATE ${lit(d)}), 1,
        ${lit(st)}, ${lit(sc)}, 10, 76, ${cell ? lit(cell) : "NULL"}, TRUE, ${lit(REL)},
        ${lit(g ?? id)}, 'dense', ${ok})`);
  }
  for (const [id, t, n, a, b] of OBS) {
    await db.run(`
      INSERT INTO ebd_observation (list_id, taxon_id, how_many, approved, release_id, breeding_code)
      VALUES (${lit(id)}, ${lit(t)}, ${n ?? "NULL"}, ${a}, ${lit(REL)}, ${b ? lit(b) : "NULL"})`);
  }
  await db.run(`
    CREATE TEMP TABLE cube_taxa AS SELECT * FROM (VALUES
      ('pv1', 'Fixtura una', 'winter-migrant', 'fix1'),
      ('pv2', 'Fixtura dua', 'resident', 'fix2'),
      ('pv3', 'Fixtura tria', NULL, 'fix3')) t(taxon_id, ebd_name, movement, ebird_code)`);
});
afterEach(() => {
  db.close();
  rmSync(root, { recursive: true, force: true });
});

const rows = (sql: string) => db.rows(sql);

describe("buildCube", () => {
  test("counts outings once, from the lowest list id, and leaves out those without a cell", async () => {
    const r = await buildCube(db, REL, { sensitive: SENSITIVE });
    expect(r).toMatchObject({ outings: 4, leftOut: 1, effortRows: 2 });
    expect(
      await rows(
        "SELECT scope_code, cell25, year, week48, n_rate, n_all FROM effort_cube ORDER BY scope_code",
      ),
    ).toEqual([
      { scope_code: "IN-KL-TV", cell25: C1, year: 2020, week48: 1, n_rate: 2, n_all: 2 },
      { scope_code: "IN-TN", cell25: C3, year: 2020, week48: 21, n_rate: 0, n_all: 1 },
    ]);
  });

  test("detections: any copy counts, largest count, breeding evidence, approved only, masked", async () => {
    await buildCube(db, REL, { sensitive: SENSITIVE });
    expect(
      await rows(`
        SELECT taxon_id, scope_code, week48, hits_rate, hits_all, max_count, n_breeding,
               CAST(first_date AS TEXT) AS first_date, CAST(last_date AS TEXT) AS last_date
        FROM detect_cube ORDER BY taxon_id, scope_code`),
    ).toEqual([
      {
        taxon_id: "pv1",
        scope_code: "IN-KL-TV",
        week48: 1,
        hits_rate: 1,
        hits_all: 1,
        max_count: 7,
        n_breeding: 1,
        first_date: "2020-01-03",
        last_date: "2020-01-03",
      },
      {
        taxon_id: "pv1",
        scope_code: "IN-TN",
        week48: 21,
        hits_rate: 0,
        hits_all: 1,
        max_count: null,
        n_breeding: 0,
        first_date: "2020-06-05",
        last_date: "2020-06-05",
      },
      {
        taxon_id: "pv2",
        scope_code: "IN-TN",
        week48: 21,
        hits_rate: 0,
        hits_all: 1,
        max_count: 2,
        n_breeding: 0,
        first_date: "2020-06-05",
        last_date: "2020-06-05",
      },
    ]);
  });

  test("profile: one row per active species, tiers, masked records, none without records", async () => {
    await buildCube(db, REL, { sensitive: SENSITIVE });
    expect(
      await rows(`
        SELECT taxon_id, ebd_name, data_tier, movement, n_records, first_year, last_year, n_states
        FROM species_profile ORDER BY taxon_id`),
    ).toEqual([
      {
        taxon_id: "pv1",
        ebd_name: "Fixtura una",
        data_tier: "C",
        movement: "winter-migrant",
        n_records: 4,
        first_year: 2020,
        last_year: 2020,
        n_states: 2,
      },
      {
        taxon_id: "pv2",
        ebd_name: "Fixtura dua",
        data_tier: "C",
        movement: "resident",
        n_records: 1,
        first_year: 2020,
        last_year: 2020,
        n_states: 1,
      },
      {
        taxon_id: "pv3",
        ebd_name: null,
        data_tier: "none",
        movement: null,
        n_records: 0,
        first_year: null,
        last_year: null,
        n_states: 0,
      },
    ]);
  });

  test("a rerun replaces the release's rows and logs each build in feature_run", async () => {
    await buildCube(db, REL, { sensitive: SENSITIVE });
    const again = await buildCube(db, REL, { sensitive: SENSITIVE });
    expect(again).toMatchObject({ effortRows: 2, detectRows: 3, profileRows: 3 });
    const runs = await rows(
      "SELECT feature, status, n_rows::INTEGER AS n_rows, input_fingerprint AS fp FROM feature_run ORDER BY started_at, feature",
    );
    expect(runs.map((r) => [r.feature, r.status, r.n_rows])).toEqual([
      ["cube", "ok", 5],
      ["species_profile", "ok", 3],
      ["cube", "ok", 5],
      ["species_profile", "ok", 3],
    ]);
    // Same inputs, same fingerprint
    expect(runs[0]?.fp).toBe(runs[2]?.fp as string);
    expect(runs[0]?.fp).not.toBe(runs[1]?.fp as string);
  });

  test("the fingerprint changes with the sensitive rules", async () => {
    await buildCube(db, REL, { sensitive: SENSITIVE });
    await buildCube(db, REL, { sensitive: new Map() });
    const fps = await rows(
      "SELECT input_fingerprint AS fp FROM feature_run WHERE feature = 'cube' ORDER BY started_at",
    );
    expect(fps[0]?.fp).not.toBe(fps[1]?.fp as string);
  });
});

describe("cubeChecks", () => {
  test("pass on a fresh build and report tiers", async () => {
    await buildCube(db, REL, { sensitive: SENSITIVE });
    const report = await cubeChecks(db, REL, SENSITIVE);
    expect(failed(report)).toEqual([]);
    expect(report.tiers).toEqual({ C: 2, none: 1 });
    expect(report.none).toBe(1);
  });

  test("catch hits above effort, missing profiles and a leaked sensitive record", async () => {
    await buildCube(db, REL, { sensitive: SENSITIVE });
    await db.run("UPDATE detect_cube SET hits_rate = 5 WHERE taxon_id = 'pv1' AND week48 = 1");
    await db.run("DELETE FROM species_profile WHERE taxon_id = 'pv3'");
    await db.run(`INSERT INTO detect_cube VALUES (${lit(REL)}, 'IN-KL-TV', ${lit(C1)}, 2020, 1,
                  'pv2', 0, 1, 1, 0, DATE '2020-01-03', DATE '2020-01-03')`);
    const ids = failed(await cubeChecks(db, REL, SENSITIVE)).map((c) => c.id);
    expect(ids).toEqual(
      expect.arrayContaining([
        "detect.hits_rate<=n_rate",
        "detect.hits_rate<=hits_all",
        "profile.one-per-active",
        "detect.sensitive-masked",
      ]),
    );
  });
});

describe("rules in SQL", () => {
  test("tierSql agrees with ebdTier", async () => {
    for (const n of [0, 1, 99, 100, 999, 1000, 87000]) {
      expect(await db.value(`SELECT ${tierSql(String(n))}`)).toBe(ebdTier(n));
    }
  });

  test("maskSql hides only the sensitive species, where and when its rules say", async () => {
    const rules = new Map<string, SensitiveRule[]>([
      ["pv2", [{ states: "all", from: "02-01", to: "07-31" }]],
    ]);
    const hidden = (t: string, state: string, md: string) =>
      db.value(
        `SELECT ${maskSql(rules, "q.t")} FROM (SELECT ${lit(t)} AS t, ${lit(state)} AS state, ${lit(md)} AS md) q`,
      );
    expect(await hidden("pv2", "IN-KL", "03-15")).toBe(true);
    expect(await hidden("pv2", "IN-KL", "08-01")).toBe(false);
    expect(await hidden("pv1", "IN-KL", "03-15")).toBe(false);
    expect(maskSql(new Map(), "t")).toBe("FALSE");
  });
});
