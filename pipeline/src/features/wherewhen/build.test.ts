import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  cell25,
  type SensitiveRule,
  type WwEffortFile,
  type WwFile,
  type WwIndex,
} from "@parava/shared";
import { Db, lit } from "../../db/duck.ts";
import { rateOkSql } from "../../db/load/common.ts";
import { migrateAll } from "../../db/migrate.ts";
import { dbFile, defaultPaths, type Paths } from "../../db/paths.ts";
import { sharedEffort, speciesFile, stage } from "../../wherewhen/compute.ts";
import { cubeFeature, profileFeature } from "../cube.ts";
import { refreshRelease } from "../runner.ts";
import { hiddenEverywhere, hiddenRows } from "./build.ts";
import { monthAligned } from "./check.ts";
import { countRows, writeWhereWhen } from "./publish.ts";
import { makeWherewhenFeature } from "./register.ts";
import { WHEREWHEN_RULES, wilson, wilsonSql, windowYears } from "./rules.ts";

setDefaultTimeout(60_000);

describe("rules", () => {
  test("the window is the last 10 full years", () => {
    expect(windowYears(2026, 40)).toEqual([2016, 2025]);
    expect(windowYears(2025, 45)).toEqual([2016, 2025]);
    expect(windowYears(2025, 44)).toEqual([2015, 2024]);
  });

  test("Wilson's interval in TS and SQL agree, and hold the share", async () => {
    const db = await Db.open(":memory:");
    try {
      for (const [h, n] of [
        [1, 1],
        [3, 20],
        [0, 5],
        [50, 50],
        [7, 1000],
      ] as [number, number][]) {
        const [lo, hi] = wilson(h, n);
        expect(lo).toBeLessThanOrEqual(h / n);
        expect(hi).toBeGreaterThanOrEqual(h / n);
        const [l, u] = wilsonSql("h", "n");
        const [r] = await db.rows<{ lo: number; hi: number }>(
          `SELECT ${l} AS lo, ${u} AS hi FROM (SELECT ${h} AS h, ${n} AS n)`,
        );
        expect(r?.lo).toBeCloseTo(lo, 12);
        expect(r?.hi).toBeCloseTo(hi, 12);
      }
      expect(wilson(3, 20)[0]).toBeCloseTo(0.0524, 3);
      expect(wilson(3, 20)[1]).toBeCloseTo(0.3604, 3);
    } finally {
      db.close();
    }
  });

  test("sensitive rules become hidden states and weeks", () => {
    const rows = hiddenRows(
      new Map<string, SensitiveRule[]>([
        ["pv3", [{ states: ["IN-KL"] }]],
        ["pv5", [{ states: "all", from: "02-01", to: "03-31" }]],
      ]),
    );
    expect(rows.filter(([t]) => t === "pv3")).toHaveLength(48);
    expect(rows.filter(([t]) => t === "pv5")).toEqual(
      [5, 6, 7, 8, 9, 10, 11, 12].map((w) => ["pv5", "*", w]),
    );
    expect(hiddenEverywhere([{ states: "all" }])).toBe(true);
    expect(hiddenEverywhere([{ states: "all", from: "02-01", to: "06-30" }])).toBe(false);
    expect(monthAligned({ states: "all", from: "02-01", to: "06-30" })).toBe(true);
    expect(monthAligned({ states: "all", from: "11-01", to: "02-28" })).toBe(true);
    expect(monthAligned({ states: "all", from: "02-10", to: "06-30" })).toBe(false);
    expect(monthAligned({ states: "all", from: "02-01", to: "06-20" })).toBe(false);
  });

  test("counting rows: cells sorted, seasons, weeks, state-months", () => {
    const c = countRows([
      { state: "IN-KL", cell: "g25_b", week: 1, n: 2 },
      { state: "IN-KL", cell: "g25_a", week: 14, n: 3 },
      { state: "IN-DL", cell: "g25_a", week: 48, n: 1 },
    ]);
    expect(c.total).toBe(6);
    expect(c.cells).toEqual([
      ["g25_a", 4, 1, 3, 0, 0],
      ["g25_b", 2, 2, 0, 0, 0],
    ]);
    expect(c.weeks[0]).toBe(2);
    expect(c.states["IN-KL"]?.[3]).toBe(3);
    expect(c.states["IN-DL"]?.[11]).toBe(1);
  });
});

// ---------------------------------------------------------------- on a fixture release

const REL = "ebird-ebd-relFix-2026";
const KOCHI = { lat: 10.1, lon: 76.3, state: "IN-KL", scope: "IN-KL-EK" };
const DELHI = { lat: 28.6, lon: 77.2, state: "IN-DL", scope: "IN-DL-ND" };
const SENSITIVE = new Map<string, SensitiveRule[]>([
  ["pv3", [{ states: ["IN-KL"] }]],
  ["pv4", [{ states: "all" }]],
  ["pv5", [{ states: "all", from: "02-01", to: "06-30" }]],
]);
const CODES: Record<string, string> = {
  pv1: "fix1",
  pv2: "fix2",
  pv3: "fix3",
  pv4: "fix4",
  pv5: "fix5",
  pv6: "fix6",
};

let root: string;
let p: Paths;
let db: Db;

interface List {
  id: string;
  at: typeof KOCHI;
  date: string;
  protocol?: string;
  group?: string;
}

async function addLists(lists: List[]) {
  for (const l of lists) {
    const d = new Date(`${l.date}T00:00:00Z`);
    const week = d.getUTCMonth() * 4 + Math.min(Math.floor((d.getUTCDate() - 1) / 7), 3) + 1;
    await db.run(`INSERT INTO ebd_checklist (list_id, group_id, group_key, obs_date, year, week48,
      state_code, scope_code, lat, lon, cell25, protocol, duration_min, distance_km, complete,
      release_id, era) VALUES (
      ${lit(l.id)}, ${l.group ? lit(l.group) : "NULL"}, ${lit(l.group ?? l.id)}, DATE ${lit(l.date)},
      ${d.getUTCFullYear()}, ${week}, ${lit(l.at.state)}, ${lit(l.at.scope)}, ${l.at.lat}, ${l.at.lon},
      ${lit(cell25(l.at.lat, l.at.lon))}, ${lit(l.protocol ?? "Traveling")}, 60, 2, TRUE, ${lit(REL)}, 'dense')`);
  }
  await db.run(`UPDATE ebd_checklist SET rate_ok = ${rateOkSql()}`);
}

async function addObs(rows: [string, string][]) {
  for (const [list, taxon] of rows)
    await db.run(`INSERT INTO ebd_observation (list_id, taxon_id, how_many, approved, release_id)
      VALUES (${lit(list)}, ${lit(taxon)}, 1, TRUE, ${lit(REL)})`);
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "parava-wherewhen-"));
  p = { ...defaultPaths(), dataDir: join(root, "data") };
  await migrateAll(p, () => {});
  db = await Db.open(dbFile(p, "derived"));
  await db.run(`
    CREATE TEMP TABLE cube_taxa AS SELECT * FROM (VALUES
      ('pv1', 'Fixtura una', 'winter-migrant', 'fix1'),
      ('pv2', 'Fixtura dua', 'resident', 'fix2'),
      ('pv3', 'Fixtura tria', 'resident', 'fix3'),
      ('pv4', 'Fixtura quattuor', 'resident', 'fix4'),
      ('pv5', 'Fixtura quinque', 'summer-migrant', 'fix5'),
      ('pv6', 'Fixtura sex', NULL, 'fix6')) t(taxon_id, ebd_name, movement, ebird_code)`);
  await addLists([
    { id: "L01", at: KOCHI, date: "2024-01-10", group: "G1" },
    { id: "L02", at: KOCHI, date: "2024-01-10", group: "G1" }, // copy of L01
    { id: "L03", at: KOCHI, date: "2024-03-05" },
    { id: "L04", at: DELHI, date: "2024-06-01" },
    { id: "L05", at: DELHI, date: "2023-12-20" },
    { id: "L06", at: KOCHI, date: "2016-04-15", protocol: "Stationary" },
    { id: "L07", at: DELHI, date: "2024-02-10", protocol: "Incidental" }, // not rate-usable
    { id: "L08", at: KOCHI, date: "2015-12-31" }, // before the window
    { id: "L09", at: DELHI, date: "2026-03-01" }, // partial year: the window ends in 2025
    ...Array.from({ length: 10 }, (_, i) => ({
      id: `M${i}`,
      at: DELHI,
      date: `2020-11-${String(i + 1).padStart(2, "0")}`,
    })),
  ]);
  await addObs([
    ["L02", "pv1"], // only on the copy: the outing still reports it
    ["L03", "pv1"],
    ["L04", "pv1"],
    ["L06", "pv1"],
    ["L08", "pv1"],
    ...Array.from({ length: 10 }, (_, i): [string, string] => [`M${i}`, "pv1"]),
    ["L07", "pv2"],
    ["L01", "pv3"], // Kerala: hidden
    ["L04", "pv3"],
    ["L05", "pv3"],
    ["L03", "pv4"], // hidden everywhere
    ["L04", "pv5"], // June: hidden
    ["L05", "pv5"],
  ]);
});
afterEach(() => {
  db.close();
  rmSync(root, { recursive: true, force: true });
});

const feature = makeWherewhenFeature({ publicDir: null });
const refresh = () =>
  refreshRelease(db, p, REL, {
    features: [cubeFeature, profileFeature, feature],
    cache: new Map<string, unknown>([["sensitive", SENSITIVE]]),
  });

describe("build on the cube", () => {
  test("a status for every species, results only for ok and limited, checks pass", async () => {
    const r = await refresh();
    expect(r.checks.filter((c) => !c.ok)).toEqual([]);
    const st = await db.rows<{ taxon_id: string; status: string; reason: string | null }>(`
      SELECT taxon_id, status, reason FROM feature_status WHERE feature = 'wherewhen' ORDER BY 1`);
    expect(st.map((s) => [s.taxon_id, s.status])).toEqual([
      ["pv1", "ok"], // 14 outings
      ["pv2", "too_few"], // only on an incidental list
      ["pv3", "limited"], // 2 outings (Kerala hidden)
      ["pv4", "not_applicable"], // hidden everywhere
      ["pv5", "limited"], // 1 outing (June hidden)
      ["pv6", "too_few"], // no record
    ]);
    expect(st.find((s) => s.taxon_id === "pv2")?.reason).toContain("no complete checklist");
    expect(st.find((s) => s.taxon_id === "pv6")?.reason).toBe("no eBird record since 2000");
    expect(st.find((s) => s.taxon_id === "pv3")?.reason).toContain("2 complete checklists");
    const taxa = await db.rows<{ t: string }>(
      "SELECT DISTINCT taxon_id AS t FROM cell_week UNION SELECT DISTINCT taxon_id FROM region_week ORDER BY 1",
    );
    expect(taxa.map((t) => t.t)).toEqual(["pv1", "pv3", "pv5"]);
  });

  test("shares and their denominators: shared copies once, a sensitive bird's own effort", async () => {
    await refresh();
    const india = WHEREWHEN_RULES.indiaScope;
    const rw = await db.rows<{
      taxon_id: string;
      scope_code: string;
      week48: number;
      n: number;
      h: number;
      ny: number;
      freq: number;
    }>(`
      SELECT taxon_id, scope_code, week48::INTEGER AS week48, n_lists AS n, n_hits AS h,
             n_years::INTEGER AS ny, freq FROM region_week ORDER BY ALL`);
    // pv1 in January week 2: the shared outing G1 counts once, as one of one outing
    expect(
      rw.find((r) => r.taxon_id === "pv1" && r.scope_code === india && r.week48 === 2),
    ).toMatchObject({ n: 1, h: 1, freq: 1 });
    // pv1 in November, Delhi: 10 outings over weeks 41-42
    const nov = rw.filter(
      (r) => r.taxon_id === "pv1" && r.scope_code === "IN-DL" && r.week48 >= 41 && r.week48 <= 44,
    );
    expect(nov.reduce((s, r) => s + r.h, 0)).toBe(10);
    // pv3 is hidden in Kerala: no Kerala row, and Delhi December counts L05 only
    expect(rw.some((r) => r.taxon_id === "pv3" && r.scope_code === "IN-KL")).toBe(false);
    // pv3's all-India week 2 doesn't exist (the only report there is hidden)
    expect(rw.some((r) => r.taxon_id === "pv3" && r.week48 === 2)).toBe(false);
    // pv5 is hidden Feb-Jun everywhere: only its December report counts
    expect(
      rw.filter((r) => r.taxon_id === "pv5" && r.scope_code === india).map((r) => r.week48),
    ).toEqual([47]);
    const cw = await db.rows<{ taxon_id: string; n: number; h: number }>(
      "SELECT taxon_id, n_lists AS n, n_hits AS h FROM cell_week WHERE taxon_id = 'pv1'",
    );
    expect(cw.reduce((s, r) => s + r.h, 0)).toBe(14);
  });

  test("the published files are the old build's, read from the cube", async () => {
    await refresh();
    const out = join(root, "ww");
    const species = Object.entries(CODES).map(([taxonId, code]) => ({ taxonId, code }));
    const status = new Map(
      (
        await db.rows<{ taxon_id: string; status: string }>(
          "SELECT taxon_id, status FROM feature_status WHERE feature = 'wherewhen'",
        )
      ).map((r) => [r.taxon_id, r.status]),
    );
    const movement = new Map(
      (
        await db.rows<{ taxon_id: string; movement: string | null }>(
          "SELECT taxon_id, movement FROM cube_taxa",
        )
      ).map((r) => [r.taxon_id, r.movement]),
    );
    const res = await writeWhereWhen(db, REL, out, {
      species: species.map((s) => ({
        ...s,
        movement: movement.get(s.taxonId) ?? null,
        status: status.get(s.taxonId) ?? "too_few",
      })),
      sensitive: SENSITIVE,
      built: "2026-12-16",
    });
    expect(res.years).toEqual([2016, 2025]);
    expect(res.files).toBe(3);

    // The old build over the same release
    const n = await stage(db, REL, [2016, 2025]);
    const shared = await sharedEffort(db);
    const effort = JSON.parse(readFileSync(join(out, "effort.json"), "utf8")) as WwEffortFile;
    const { cellMonths: _, ...oldEffort } = shared;
    expect(effort.total).toBe(n);
    expect({ ...effort, release: undefined, years: undefined, built: undefined }).toEqual({
      ...oldEffort,
      release: undefined,
      years: undefined,
      built: undefined,
    });
    const bySensitiveCode = new Map(
      [...SENSITIVE].map(([t, r]) => [CODES[t] as string, r] as [string, SensitiveRule[]]),
    );
    const index = JSON.parse(readFileSync(join(out, "index.json"), "utf8")) as WwIndex;
    for (const s of species) {
      const old = await speciesFile(
        db,
        { taxonId: s.taxonId, code: s.code, status: movement.get(s.taxonId) ?? null },
        shared,
        {
          release: "relFix-2026",
          years: [2016, 2025],
          built: "2026-12-16",
          sensitive: bySensitiveCode,
        },
      );
      expect(index.species[s.code]).toBe(old?.total ?? 0);
      if (!old) continue;
      const now = JSON.parse(readFileSync(join(out, `${s.code}.json`), "utf8")) as WwFile;
      expect(now).toEqual(old);
    }
    expect(res.summary.get("pv1")).toEqual({ total: 14, years: [2016, 2025], moves: false });
  });

  test("a rerun gives the same rows", async () => {
    await refresh();
    const before = await db.rows("SELECT * FROM cell_week ORDER BY ALL");
    const r = await refreshRelease(db, p, REL, {
      features: [cubeFeature, profileFeature, feature],
      cache: new Map<string, unknown>([["sensitive", SENSITIVE]]),
      only: "wherewhen",
      force: true,
    });
    expect(r.checks.filter((c) => !c.ok)).toEqual([]);
    expect(await db.rows("SELECT * FROM cell_week ORDER BY ALL")).toEqual(before);
  });
});
