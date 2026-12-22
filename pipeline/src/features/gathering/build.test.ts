import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Db, lit } from "../../db/duck.ts";
import { migrateAll } from "../../db/migrate.ts";
import { dbFile, defaultPaths, type Paths } from "../../db/paths.ts";
import { completeness, resultRows } from "../runner.ts";
import { buildGathering, type GatheringBuild } from "./build.ts";
import { gatheringChecks } from "./check.ts";
import { publishGathering } from "./publish.ts";
import { gatheringFeature, hiddenEverywhere } from "./register.ts";
import { GATHERING_RULES, type GatheringRules } from "./rules.ts";

setDefaultTimeout(60_000);

const REL = "ebird-ebd-relFix-2026";
const KA = "IN-GJ-KA";
const WO = "IN-NL-WO";
const C1 = "g25_455_1002"; // in KA
const C2 = "g25_464_1097"; // in WO

// Small thresholds for a small fixture
const RULES: GatheringRules = {
  ...GATHERING_RULES,
  minCounted: 3,
  minFlockRows: 2,
  minFlockShare: 0.1,
  bigQuantile: 0.75, // nearest rank: pv1's 10th of 13 counts, 3000
  hotspot: { ...GATHERING_RULES.hotspot, minCellHits: 3, minHits: 3, minYears: 3 },
};

// taxon, tier, movement, records
const PROFILE: [string, string, string | null, number][] = [
  ["pv1", "A", "winter-migrant", 100], // flocks recur in KA; hotspots in KA and WO
  ["pv2", "A", "resident", 100], // only small counts: not a flocking species
  ["pv3", "none", null, 0], // no records
  ["pv4", "none", "resident", 0], // hidden everywhere (sensitive)
  ["pv5", "B", "resident", 50], // only 'X'
  ["pv6", "B", "winter-migrant", 50], // flocks once: limited
  ["pv7", "A", "resident", 100], // pv1's WO pattern, but residents get no hotspots
  ["pv8", "B", "winter-migrant", 50], // a hotspot across the year end
];

// taxon, district, cell, year, week48, hits_all, max_count
type Hit = [string, string, string, number, number, number, number | null];
const HITS: Hit[] = [
  ["pv1", KA, C1, 2020, 2, 1, 5000],
  ["pv1", KA, C1, 2020, 3, 1, 8000], // same district and year: one largest count, 8000
  ["pv1", KA, C1, 2021, 4, 1, 3000],
  ["pv1", KA, C1, 2022, 2, 1, 6000],
  ["pv6", KA, C1, 2020, 10, 1, 50],
  ["pv6", KA, C1, 2020, 11, 1, 60],
  ["pv6", KA, C1, 2021, 10, 1, 2],
  ["pv6", KA, C1, 2021, 11, 1, 3],
];
for (const y of [2020, 2021, 2022]) {
  for (const [w, n] of [
    [40, 100],
    [41, 200],
    [42, 300],
  ] as const) {
    HITS.push(["pv1", WO, C2, y, w, 2, n]);
    HITS.push(["pv7", WO, C2, y, w, 2, n]);
  }
  for (const w of [47, 48, 1]) HITS.push(["pv8", WO, C2, y, w, 1, 25]);
  for (const w of [5, 15, 25, 35]) HITS.push(["pv2", KA, C1, y, w, 1, 2]);
  for (const w of [5, 15]) HITS.push(["pv5", KA, C1, y, w, 1, null]);
}

let root: string;
let p: Paths;
let db: Db;
let built: GatheringBuild;

const rows = <T extends Record<string, unknown>>(sql: string) => db.rows<T>(sql);

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "parava-gathering-"));
  p = { ...defaultPaths(), dataDir: join(root, "data") };
  await migrateAll(p, () => {});
  db = await Db.open(dbFile(p, "derived"));
  const hasNew = await db.count(
    "SELECT count(*) FROM information_schema.columns WHERE table_name = 'gathering' AND column_name = 'big_flock'",
  );
  if (!hasNew) await db.run(readFileSync(new URL("./schema.sql", import.meta.url), "utf8"));
  for (const [t, tier, mv, n] of PROFILE)
    await db.run(`
      INSERT INTO species_profile (release_id, taxon_id, ebd_name, data_tier, movement, n_records, n_states)
      VALUES (${lit(REL)}, ${lit(t)}, ${lit(`Fixtura ${t}`)}, ${lit(tier)}, ${mv ? lit(mv) : "NULL"}, ${n}, 1)`);
  // Even effort: 10 outings in every cell, year and week
  await db.run(`
    INSERT INTO effort_cube (release_id, scope_code, cell25, year, week48, n_rate, n_all)
    SELECT ${lit(REL)}, c.s, c.c, y, w, 8, 10
    FROM (VALUES (${lit(KA)}, ${lit(C1)}), (${lit(WO)}, ${lit(C2)})) c(s, c),
         range(2020, 2023) a(y), range(1, 49) b(w)`);
  for (const [t, s, c, y, w, h, n] of HITS)
    await db.run(`
      INSERT INTO detect_cube (release_id, scope_code, cell25, year, week48, taxon_id,
        hits_rate, hits_all, max_count, n_breeding, first_date, last_date)
      VALUES (${lit(REL)}, ${lit(s)}, ${lit(c)}, ${y}, ${w}, ${lit(t)}, ${h}, ${h}, ${n ?? "NULL"}, 0, NULL, NULL)`);
  built = await buildGathering(db, REL, { rules: RULES, hidden: new Set(["pv4"]) });
});
afterAll(() => {
  db.close();
  rmSync(root, { recursive: true, force: true });
});

const status = async () =>
  Object.fromEntries(
    (
      await rows<{ taxon_id: string; status: string; reason: string | null }>(
        `SELECT taxon_id, status, reason FROM feature_status WHERE feature = 'gathering' ORDER BY taxon_id`,
      )
    ).map((r) => [r.taxon_id, r]),
  );

const kind = (t: string, k: string) =>
  rows<Record<string, unknown>>(`
    SELECT rank, how_many, scope_code, cell25, year, week48, week48_to, n_years, n_hits,
           round(share, 4) AS share, round(lift, 2) AS lift, big_flock, status
    FROM gathering WHERE taxon_id = ${lit(t)} AND kind = ${lit(k)} ORDER BY rank`);

describe("buildGathering", () => {
  test("gives every species in the profile a status, with a reason when not ok", async () => {
    const s = await status();
    expect(Object.keys(s)).toEqual(PROFILE.map(([t]) => t));
    expect(s.pv1).toMatchObject({ status: "ok", reason: null });
    expect(s.pv2?.status).toBe("not_applicable");
    expect(s.pv2?.reason).toContain("not a flocking species: largest count 2");
    expect(s.pv3).toMatchObject({ status: "too_few", reason: "no eBird records since 2000" });
    expect(s.pv4).toMatchObject({
      status: "too_few",
      reason: "records hidden: eBird sensitive species",
    });
    expect(s.pv5).toMatchObject({ status: "too_few", reason: "no numeric counts, only 'X'" });
    expect(s.pv6?.status).toBe("limited");
    expect(s.pv6?.reason).toContain("have not recurred");
    expect(s.pv7?.status).toBe("ok");
    expect(built.status).toEqual({ ok: 3, limited: 1, too_few: 3, not_applicable: 1 });
  });

  test("keeps only ok and limited species in the table", async () => {
    const t = await rows<{ taxon_id: string }>(
      "SELECT DISTINCT taxon_id FROM gathering ORDER BY taxon_id",
    );
    expect(t.map((r) => r.taxon_id)).toEqual(["pv1", "pv6", "pv7", "pv8"]);
  });

  test("largest counts: one per district and year, biggest first, earliest week on a tie", async () => {
    const m = await kind("pv1", "max_count");
    expect(m.map((r) => [r.how_many, r.scope_code, r.year, r.week48])).toEqual([
      [8000, KA, 2020, 3],
      [6000, KA, 2022, 2],
      [3000, KA, 2021, 4],
      [300, WO, 2022, 42],
      [300, WO, 2021, 42],
    ]);
    expect(m[0]).toMatchObject({ cell25: C1, status: "ok" });
  });

  test("places: districts where big flocks recur, with the usual week", async () => {
    const pl = await kind("pv1", "place");
    expect(pl).toHaveLength(1);
    expect(pl[0]).toMatchObject({
      scope_code: KA,
      cell25: C1,
      how_many: 8000,
      year: 2022,
      n_years: 3,
      big_flock: 3000,
    });
    expect(pl[0]?.week48).toBe(2);
    expect(await kind("pv6", "place")).toHaveLength(0);
  });

  test("weeks: per 1,000 outings that week, needing two years", async () => {
    const wk = await kind("pv1", "week");
    expect(wk.map((r) => r.week48)).toEqual([2]);
    // 2 big-flock place-weeks / (2 cells x 3 years x 10 outings) x 1000
    expect(wk[0]?.share).toBeCloseTo(33.3333, 3);
  });

  test("hotspots: sightings bunched in a short window against even effort; none for residents", async () => {
    const hs = await kind("pv1", "hotspot");
    expect(hs.map((r) => [r.scope_code, r.week48, r.week48_to, r.n_years, r.n_hits])).toEqual([
      [KA, 2, 4, 3, 4],
      [WO, 40, 42, 3, 18],
    ]);
    // All the cell's sightings in 3 of 48 evenly birded weeks: share 1, lift 16
    expect(hs[1]).toMatchObject({ share: 1, lift: 16, how_many: 300 });
    expect(await kind("pv7", "hotspot")).toHaveLength(0);
  });

  test("a hotspot window can run across the year end", async () => {
    const hs = await kind("pv8", "hotspot");
    expect(hs.map((r) => [r.week48, r.week48_to, r.n_years, r.n_hits])).toEqual([[47, 1, 3, 9]]);
  });

  test("a rebuild replaces the release's rows", async () => {
    const before = await db.count("SELECT count(*) FROM gathering");
    const again = await buildGathering(db, REL, { rules: RULES, hidden: new Set(["pv4"]) });
    expect(again.rows).toBe(before);
    expect(await db.count("SELECT count(*) FROM feature_status")).toBe(PROFILE.length);
  });
});

describe("checks and publish", () => {
  test("the feature's and the runner's checks pass on the fixture", async () => {
    const checks = [
      ...(await gatheringChecks(db, REL, RULES, [
        { name: "Fixtura pv1", min: 5000, states: ["IN-GJ"] },
        { name: "Fixtura pv1", min: 300, states: ["IN-NL"], weeks: [40, 42] },
      ])),
      ...(await completeness(db, REL, [gatheringFeature])),
      ...(await resultRows(db, REL, [gatheringFeature])),
    ];
    expect(checks.filter((c) => !c.ok)).toEqual([]);
  });

  test("a golden species below its bar fails", async () => {
    const checks = await gatheringChecks(db, REL, RULES, [
      { name: "Fixtura pv1", min: 1_000_000, states: ["IN-GJ"] },
      { name: "Fixtura pv2", min: 1, states: ["IN-GJ"] },
    ]);
    expect(checks.filter((c) => c.id.startsWith("gathering.golden")).map((c) => c.ok)).toEqual([
      false,
      false,
    ]);
  });

  test("publishes a result per ok and limited species, without ids", async () => {
    const pub = await publishGathering(db, REL);
    expect([...pub.keys()].sort()).toEqual(["pv1", "pv6", "pv7", "pv8"]);
    const r = pub.get("pv1");
    expect(r?.largest[0]).toEqual({ count: 8000, scope: KA, cell: C1, year: 2020, week48: 3 });
    expect(r?.places).toHaveLength(1);
    expect(r?.hotspots[1]).toMatchObject({ scope: WO, from: 40, to: 42, share: 1, lift: 16 });
    expect(r?.bigFlock).toBe(3000);
    expect(pub.get("pv6")).toMatchObject({ bigFlock: null, places: [], weeks: [] });
    expect(JSON.stringify([...pub.values()])).not.toMatch(/list_id|observer|group/i);
  });

  test("hiddenEverywhere: only all-India, all-year rules", () => {
    expect(hiddenEverywhere([{ states: "all" }])).toBe(true);
    expect(hiddenEverywhere([{ states: "all", from: "02-01", to: "07-31" }])).toBe(false);
    expect(hiddenEverywhere([{ states: ["IN-KL"] }])).toBe(false);
  });
});
