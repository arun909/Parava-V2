import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  classifyState,
  STATE_SPECIES_RULES,
  type StateSpeciesResult,
  type StateStats,
} from "../../../../shared/src/state_species.ts";
import { Db, lit } from "../../db/duck.ts";
import { migrateAll } from "../../db/migrate.ts";
import { dbFile, defaultPaths } from "../../db/paths.ts";
import { buildStateSpecies } from "./build.ts";
import { checkStateSpecies } from "./check.ts";
import { publishStateSpecies } from "./publish.ts";
import { stateSpeciesFeature } from "./register.ts";
import { lastFullYear, recentWindow } from "./rules.ts";

setDefaultTimeout(60_000);

describe("classifyState", () => {
  const base: StateStats = {
    lastYear: 2025,
    yearsTotal: 10,
    yearsRecorded: 10,
    yearsWatched: 10,
    yearsJudged: 10,
    freq: 0.1,
  };
  const word = (o: Partial<StateStats>) => classifyState({ ...base, ...o }, 2016);

  test("regular: most judged years, rare birds included", () => {
    expect(word({})).toEqual({ occurrence: "regular", limited: false });
    expect(word({ yearsRecorded: 7, freq: 0.00001 }).occurrence).toBe("regular");
    expect(word({ yearsRecorded: 6 }).occurrence).toBe("irregular");
  });
  test("vagrant: one or two years, few years ever, a tiny share", () => {
    expect(word({ yearsRecorded: 2, yearsTotal: 2, freq: 0.0001 }).occurrence).toBe("vagrant");
    expect(word({ yearsRecorded: 3, yearsTotal: 3, freq: 0.0001 }).occurrence).toBe("irregular");
    // used to occur: more years before the window
    expect(word({ yearsRecorded: 1, yearsTotal: 6, freq: 0.0001 }).occurrence).toBe("irregular");
    // two years but a large share: settling in, not a stray
    expect(word({ yearsRecorded: 2, yearsTotal: 2, freq: 0.02 }).occurrence).toBe("irregular");
    // only in the partial current year
    expect(word({ yearsRecorded: 0, yearsTotal: 1, lastYear: 2026, freq: 0 }).occurrence).toBe(
      "vagrant",
    );
  });
  test("nothing in the window: historical, an old stray, or uncertain", () => {
    const old = { lastYear: 2005, yearsRecorded: 0, freq: null };
    expect(word({ ...old, yearsTotal: 3 })).toEqual({ occurrence: "historical", limited: false });
    expect(word({ ...old, yearsTotal: 1 }).occurrence).toBe("vagrant");
    expect(word({ ...old, yearsTotal: 3, yearsWatched: 2 })).toEqual({
      occurrence: "uncertain",
      limited: true,
    });
  });
  test("thinly watched state: uncertain, or regular on a large share", () => {
    const thin = { yearsWatched: 0, yearsJudged: 3, yearsRecorded: 3 };
    expect(word({ ...thin, freq: 0.001 })).toEqual({ occurrence: "uncertain", limited: true });
    expect(word({ ...thin, freq: 0.05 })).toEqual({ occurrence: "regular", limited: true });
    expect(word({ ...thin, yearsJudged: 2, yearsRecorded: 2, freq: 0.5 }).occurrence).toBe(
      "uncertain",
    );
  });
});

describe("window", () => {
  test("the last full year and the ten years before it", () => {
    expect(lastFullYear(2026, 40)).toBe(2025);
    expect(lastFullYear(2026, 48)).toBe(2026);
    expect(recentWindow(2026, 40)).toEqual({ from: 2016, to: 2025 });
    expect(recentWindow(2026, 40, { windowYears: 5 })).toEqual({ from: 2021, to: 2025 });
  });
});

describe("registry entry", () => {
  test("a species-level feature at version 1 on the cube and profile", () => {
    expect(stateSpeciesFeature.name).toBe("state_species");
    expect(stateSpeciesFeature.version).toBe("1");
    expect(stateSpeciesFeature.level).toBe("species");
    expect(stateSpeciesFeature.dependsOn).toEqual(["cube", "species_profile"]);
    expect(stateSpeciesFeature.tables).toEqual(["state_species"]);
    expect(stateSpeciesFeature.rules).toMatchObject(STATE_SPECIES_RULES);
  });
});

describe("buildStateSpecies on a fixture cube", () => {
  const REL = "ebird-ebd-relFix-2026";
  let root: string;
  let db: Db;

  /** state → scope, outings per year (all, rate-usable) */
  const STATES = {
    "IN-KL": { scope: "IN-KL-TV", all: 200, rate: 150 },
    "IN-DN": { scope: "IN-DN", all: 20, rate: 10 },
  } as const;
  const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
  /** taxon → state → years with hits (each year: hits_all, hits_rate) */
  const HITS: Record<string, [keyof typeof STATES, number[], number, number][]> = {
    pvReg: [
      ["IN-KL", range(2000, 2026), 60, 50],
      ["IN-DN", range(2016, 2025), 8, 5],
    ],
    pvIrr: [["IN-KL", [2016, 2018, 2020, 2022], 1, 1]],
    pvVag: [["IN-KL", [2023], 1, 1]],
    pvHist: [["IN-KL", [2001, 2003, 2005], 2, 1]],
    pvOld: [["IN-KL", [2004], 1, 0]],
    pvThin: [["IN-DN", [2019, 2021], 1, 0]],
    pvThinReg: [["IN-DN", [2023, 2024, 2025], 6, 5]],
  };

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), "parava-state-species-"));
    const p = { ...defaultPaths(), dataDir: join(root, "data") };
    await migrateAll(p, () => {});
    db = await Db.open(dbFile(p, "derived"));
    const has = await db.count(
      "SELECT count(*) FROM information_schema.columns WHERE table_name = 'state_species' AND column_name = 'year_from'",
    );
    if (!has) await db.run(readFileSync(new URL("./schema.sql", import.meta.url), "utf8"));
    const rel = lit(REL);
    for (const s of Object.values(STATES))
      for (const y of range(2000, 2026))
        await db.run(`INSERT INTO effort_cube VALUES (${rel}, ${lit(s.scope)}, 'c1', ${y},
          ${y === 2026 ? 40 : 48}, ${s.rate}, ${s.all})`);
    for (const [t, rows] of Object.entries(HITS))
      for (const [st, years, all, rate] of rows)
        for (const y of years)
          await db.run(`INSERT INTO detect_cube VALUES (${rel}, ${lit(STATES[st].scope)}, 'c1', ${y},
            ${y === 2026 ? 40 : 48}, ${lit(t)}, ${rate}, ${all}, NULL, 0, DATE '${y}-06-01', DATE '${y}-06-01')`);
    // profile: every species above plus one with no records and one withheld as sensitive
    for (const t of [...Object.keys(HITS), "pvNone", "pvSens"]) {
      const n = (HITS[t] ?? []).reduce((a, [, ys, all]) => a + ys.length * all, 0);
      const states = (HITS[t] ?? []).length;
      await db.run(`INSERT INTO species_profile VALUES (${rel}, ${lit(t)}, ${n ? lit(t) : "NULL"},
        ${lit(n >= 1000 ? "A" : n >= 100 ? "B" : n ? "C" : "none")}, NULL, ${n}, NULL, NULL, ${states})`);
    }
    await buildStateSpecies(db, REL, "1", { sensitive: new Set(["pvSens", "pvReg"]) });
  });
  afterAll(() => {
    db.close();
    rmSync(root, { recursive: true, force: true });
  });

  const words = async () =>
    Object.fromEntries(
      (
        await db.rows<{ k: string; w: string; s: string }>(
          `SELECT taxon_id || ' ' || scope_code AS k, occurrence AS w, status AS s FROM state_species
           WHERE release_id = ${lit(REL)}`,
        )
      ).map((r) => [r.k, `${r.w}/${r.s}`]),
    );

  test("a word for each species in each state with a record", async () => {
    expect(await words()).toEqual({
      "pvReg IN-KL": "regular/ok",
      // never watched (20 outings a year) but recorded every year: those years are judged
      "pvReg IN-DN": "regular/ok",
      "pvIrr IN-KL": "irregular/ok",
      "pvVag IN-KL": "vagrant/ok",
      "pvHist IN-KL": "historical/ok",
      "pvOld IN-KL": "vagrant/ok",
      "pvThin IN-DN": "uncertain/limited",
      "pvThinReg IN-DN": "regular/limited",
    });
  });

  test("what each word was read from", async () => {
    const [r] = await db.rows<Record<string, number>>(`
      SELECT n_records, n_lists, first_year, last_year, year_from, year_to, years_total,
             years_recorded, years_judged, freq
      FROM state_species WHERE taxon_id = 'pvIrr'`);
    expect(r).toEqual({
      n_records: 4,
      n_lists: 200 * 27,
      first_year: 2016,
      last_year: 2022,
      year_from: 2016,
      year_to: 2025,
      years_total: 4,
      years_recorded: 4,
      years_judged: 10,
      freq: 4 / (150 * 10),
    });
  });

  test("a status for every species", async () => {
    const st = await db.rows<{ taxon_id: string; status: string; reason: string | null }>(`
      SELECT taxon_id, status, reason FROM feature_status
      WHERE release_id = ${lit(REL)} AND feature = 'state_species' ORDER BY taxon_id`);
    expect(Object.fromEntries(st.map((r) => [r.taxon_id, r.status]))).toEqual({
      pvHist: "ok",
      pvIrr: "ok",
      pvNone: "too_few",
      pvOld: "ok",
      pvReg: "ok", // sensitive but with records left: judged like any other
      pvSens: "not_applicable",
      pvThin: "limited",
      pvThinReg: "limited",
      pvVag: "ok",
    });
    const reason = (t: string) => st.find((r) => r.taxon_id === t)?.reason;
    expect(reason("pvNone")).toBe("no eBird records since 2000");
    expect(reason("pvThin")).toBe("1 state with records, all too thinly watched to judge");
    expect(reason("pvReg")).toBeNull();
  });

  test("checks pass, golden species skipped on a fixture", async () => {
    const checks = await checkStateSpecies(db, REL, "1");
    expect(checks.filter((c) => !c.ok)).toEqual([]);
    expect(checks.find((c) => c.id === "state_species.golden")?.detail).toContain("skipped");
    const stale = await checkStateSpecies(db, REL, "2");
    expect(stale.find((c) => c.id === "state_species.version")?.ok).toBe(false);
  });

  test("a rebuild replaces the release's rows", async () => {
    await buildStateSpecies(db, REL, "1", { sensitive: new Set(["pvSens"]) });
    expect(
      await db.count(`SELECT count(*) FROM state_species WHERE release_id = ${lit(REL)}`),
    ).toBe(8);
    expect(
      await db.count(
        `SELECT count(*) FROM feature_status WHERE release_id = ${lit(REL)} AND feature = 'state_species'`,
      ),
    ).toBe(9);
  });

  test("publish: ok and limited species, states by word", async () => {
    const out = await publishStateSpecies(db, REL);
    expect([...out.keys()].sort()).toEqual([
      "pvHist",
      "pvIrr",
      "pvOld",
      "pvReg",
      "pvThin",
      "pvThinReg",
      "pvVag",
    ]);
    const reg = out.get("pvReg") as StateSpeciesResult;
    expect(reg.window).toEqual({ from: 2016, to: 2025 });
    expect(reg.counts).toEqual({
      regular: 2,
      irregular: 0,
      vagrant: 0,
      historical: 0,
      uncertain: 0,
    });
    expect(reg.states.map((s) => s.state)).toEqual(["IN-DN", "IN-KL"]);
    expect(reg.states[1]).toEqual({
      state: "IN-KL",
      occurrence: "regular",
      limited: false,
      firstYear: 2000,
      lastYear: 2026,
      yearsRecorded: 10,
      yearsJudged: 10,
      nRecords: 60 * 27,
      freq: 0.333,
    });
    expect((out.get("pvThinReg") as StateSpeciesResult).states[0]?.limited).toBe(true);
  });
});
