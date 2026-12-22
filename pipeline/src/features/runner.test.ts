import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { EbdPublishIndex, EbdSpeciesBundle } from "@parava/shared";
import { Db, lit } from "../db/duck.ts";
import { migrateAll } from "../db/migrate.ts";
import { dbFile, defaultPaths, type Paths } from "../db/paths.ts";
import { cubeFeature, profileFeature } from "./cube.ts";
import type { Feature, FeatureContext } from "./feature.ts";
import { ordered, withDependencies } from "./index.ts";
import {
  copyEbd,
  publishRelease,
  readLive,
  releaseDir,
  rollbackRelease,
  setLive,
  writeBundles,
} from "./publish.ts";
import { doyGap, dropped, gatherReport, renderReport } from "./report.ts";
import {
  completeness,
  decide,
  type LastBuild,
  previousRelease,
  pruneReleases,
  refreshRelease,
  stableJson,
} from "./runner.ts";

setDefaultTimeout(60_000);

const REL = "ebird-ebd-relFix-2026";
const C1 = "g25_400_1000";

let root: string;
let p: Paths;
let db: Db;

async function seedRelease(rel: string, loadedAt: string) {
  await db.run(`INSERT INTO source_load (release_id, source_id, file_name, loaded_at)
                VALUES (${lit(rel)}, 'ebird-ebd', 'fixture.txt', TIMESTAMP ${lit(loadedAt)})`);
  // list_id, date, rate_ok; pv1 on both, pv2 on one, pv3 never
  const lists: [string, string, boolean][] = [
    [`${rel}-L1`, "2020-01-03", true],
    [`${rel}-L2`, "2021-06-05", true],
  ];
  for (const [id, d, ok] of lists)
    await db.run(`
      INSERT INTO ebd_checklist (list_id, obs_date, year, week48, state_code, scope_code, lat, lon,
        cell25, complete, release_id, group_key, era, rate_ok)
      VALUES (${lit(id)}, DATE ${lit(d)}, year(DATE ${lit(d)}), 1, 'IN-KL', 'IN-KL-TV', 10, 76,
        ${lit(C1)}, TRUE, ${lit(rel)}, ${lit(id)}, 'dense', ${ok})`);
  const obs: [string, string][] = [
    [`${rel}-L1`, "pv1"],
    [`${rel}-L2`, "pv1"],
    [`${rel}-L2`, "pv2"],
  ];
  for (const [id, t] of obs)
    await db.run(`
      INSERT INTO ebd_observation (list_id, taxon_id, how_many, approved, release_id)
      VALUES (${lit(id)}, ${lit(t)}, 1, TRUE, ${lit(rel)})`);
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "parava-runner-"));
  p = { ...defaultPaths(), dataDir: join(root, "data") };
  await migrateAll(p, () => {});
  db = await Db.open(dbFile(p, "derived"));
  await seedRelease(REL, "2026-12-01 00:00:00");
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

/** The per-refresh memo with an empty sensitive list, so cube.ts uses the fixture's cube_taxa. */
const seeded = () => new Map<string, unknown>([["sensitive", new Map()]]);

/**
 * A species-level feature on the phenology table: pv1 'ok' with a row, everyone else 'too_few'.
 * `skip` leaves a species without a status; `leak` writes a too_few row into the table.
 */
function fake(o: { version?: string; skip?: string; leak?: boolean } = {}): Feature {
  const version = o.version ?? "fake-1";
  return {
    name: "fake",
    version,
    dependsOn: ["cube", "species_profile"],
    level: "species",
    rules: { half: 0.5 },
    tables: ["phenology"],
    fingerprint: async () => "fixed",
    build: async (ctx) => {
      const rel = lit(ctx.releaseId);
      await ctx.db.run(`DELETE FROM phenology WHERE release_id = ${rel}`);
      await ctx.db.run(`DELETE FROM feature_status WHERE release_id = ${rel} AND feature = 'fake'`);
      await ctx.db.run(`
        INSERT INTO feature_status (release_id, feature, taxon_id, status, reason, model_version)
        SELECT ${rel}, 'fake', taxon_id, CASE taxon_id WHEN 'pv1' THEN 'ok' ELSE 'too_few' END,
               CASE taxon_id WHEN 'pv1' THEN NULL ELSE 'below the minimum' END, ${lit(version)}
        FROM species_profile WHERE release_id = ${rel} AND taxon_id <> ${lit(o.skip ?? "")}`);
      await ctx.db.run(`
        INSERT INTO phenology (release_id, taxon_id, scope_code, arrive_doy, model_version, status)
        VALUES (${rel}, 'pv1', 'IN-KL', 280, ${lit(version)}, 'ok')`);
      if (o.leak)
        await ctx.db.run(`
          INSERT INTO phenology (release_id, taxon_id, scope_code, model_version, status)
          VALUES (${rel}, 'pv2', 'IN-KL', ${lit(version)}, 'too_few')`);
      return 1;
    },
    check: async () => [{ id: "fake.ok", ok: true, detail: "" }],
    publish: async () => new Map([["pv1", { arriveDoy: 280 }]]),
  };
}

const actions = (r: { steps: { feature: string; action: string }[] }) =>
  Object.fromEntries(r.steps.map((s) => [s.feature, s.action]));

describe("decide", () => {
  const want = { version: "v1", rulesHash: "r", fingerprint: "f" };
  const last: LastBuild = {
    version: "v1",
    rules_hash: "r",
    input_fingerprint: "f",
    status: "ok",
    n_rows: 3,
  };
  test("skips only when version, rules and inputs all match a good build", () => {
    expect(decide(last, want).build).toBe(false);
    expect(decide(undefined, want).build).toBe(true);
    expect(decide({ ...last, status: "failed" }, want).why).toBe("last build failed");
    expect(decide({ ...last, status: "running" }, want).build).toBe(true);
    expect(decide({ ...last, version: "v0" }, want).why).toBe("version v0 -> v1");
    expect(decide({ ...last, rules_hash: "x" }, want).why).toBe("rules changed");
    expect(decide({ ...last, input_fingerprint: "x" }, want).why).toBe("inputs changed");
    expect(decide(last, want, true).why).toBe("forced");
  });
  test("rules hash ignores key order", () => {
    expect(stableJson({ b: 1, a: [{ d: 2, c: 3 }] })).toBe(
      stableJson({ a: [{ c: 3, d: 2 }], b: 1 }),
    );
  });
});

describe("registry", () => {
  test("dependencies must be registered and come first", () => {
    const f = fake();
    expect(ordered([cubeFeature, profileFeature, f]).map((x) => x.name)).toEqual([
      "cube",
      "species_profile",
      "fake",
    ]);
    expect(() => ordered([f, cubeFeature, profileFeature])).toThrow("comes after it");
    expect(() => ordered([cubeFeature, f])).toThrow("not registered");
    expect(() => ordered([cubeFeature, cubeFeature])).toThrow("listed twice");
    expect(withDependencies([cubeFeature, profileFeature, f], "species_profile")).toEqual([
      profileFeature,
    ]);
  });
});

describe("refreshRelease", () => {
  test("builds the cube and profile, then skips them when nothing changed", async () => {
    const features = [cubeFeature, profileFeature];
    const r1 = await refreshRelease(db, p, REL, { features, cache: seeded() });
    expect(actions(r1)).toEqual({ cube: "built", species_profile: "built" });
    expect(r1.ok).toBe(true);
    expect(await db.count("SELECT count(*) FROM species_profile")).toBe(3);

    const r2 = await refreshRelease(db, p, REL, { features, cache: seeded() });
    expect(actions(r2)).toEqual({ cube: "skipped", species_profile: "skipped" });
    expect(r2.ok).toBe(true);
    expect(
      await db.rows(
        "SELECT feature, status FROM feature_run WHERE status = 'skipped' ORDER BY feature",
      ),
    ).toEqual([
      { feature: "cube", status: "skipped" },
      { feature: "species_profile", status: "skipped" },
    ]);

    const r3 = await refreshRelease(db, p, REL, { features, cache: seeded(), force: true });
    expect(actions(r3)).toEqual({ cube: "built", species_profile: "built" });
  });

  test("a rules change reruns that step and everything depending on it", async () => {
    const f = fake();
    await refreshRelease(db, p, REL, {
      features: [cubeFeature, profileFeature, f],
      cache: seeded(),
    });
    const changedCube = { ...cubeFeature, rules: { ...(cubeFeature.rules as object), extra: 1 } };
    const r = await refreshRelease(db, p, REL, {
      features: [changedCube, profileFeature, f],
      cache: seeded(),
    });
    expect(actions(r)).toEqual({ cube: "built", species_profile: "skipped", fake: "built" });
    expect(r.steps.find((s) => s.feature === "fake")?.why).toBe("inputs changed");

    const bumped = await refreshRelease(db, p, REL, {
      features: [changedCube, profileFeature, fake({ version: "fake-2" })],
      cache: seeded(),
    });
    expect(actions(bumped)).toEqual({ cube: "skipped", species_profile: "skipped", fake: "built" });
  });

  test("--only reuses the dependencies, and needs them built", async () => {
    const features = [cubeFeature, profileFeature, fake()];
    await expect(
      refreshRelease(db, p, REL, { features, only: "fake", cache: seeded() }),
    ).rejects.toThrow("run a full ebd:refresh first");
    await refreshRelease(db, p, REL, { features, cache: seeded() });
    const r = await refreshRelease(db, p, REL, {
      features,
      only: "fake",
      force: true,
      cache: seeded(),
    });
    expect(actions(r)).toEqual({ cube: "reused", species_profile: "reused", fake: "built" });
  });

  test("completeness fails when a species has no status", async () => {
    const r = await refreshRelease(db, p, REL, {
      features: [cubeFeature, profileFeature, fake({ skip: "pv3" })],
      cache: seeded(),
    });
    expect(r.ok).toBe(false);
    const c = r.checks.find((x) => x.id === "fake.status-complete");
    expect(c).toMatchObject({ ok: false });
    expect(c?.detail).toStartWith("1 species without a status");
  });

  test("a feature table holding a too_few row fails", async () => {
    const r = await refreshRelease(db, p, REL, {
      features: [cubeFeature, profileFeature, fake({ leak: true })],
      cache: seeded(),
    });
    expect(r.ok).toBe(false);
    expect(r.checks.filter((x) => !x.ok).map((x) => x.id)).toEqual([
      "fake.phenology.ok-or-limited",
      "fake.phenology.status-agrees",
    ]);
  });

  test("a step that throws is logged as failed and stops the refresh", async () => {
    const boom: Feature = { ...fake(), build: async () => Promise.reject(new Error("boom")) };
    await expect(
      refreshRelease(db, p, REL, {
        features: [cubeFeature, profileFeature, boom],
        cache: seeded(),
      }),
    ).rejects.toThrow("boom");
    expect(await db.value("SELECT status FROM feature_run WHERE feature = 'fake'")).toBe("failed");
  });
});

describe("completeness", () => {
  test("passes with no species-level features", async () => {
    await refreshRelease(db, p, REL, { features: [cubeFeature, profileFeature], cache: seeded() });
    const c = await completeness(db, REL, [cubeFeature, profileFeature]);
    expect(c).toEqual([
      {
        id: "profile.present",
        ok: true,
        detail: "3 species in species_profile; 0 species-level features registered",
      },
    ]);
  });
});

describe("report", () => {
  const OLD = "ebird-ebd-relJul-2026";

  test("with one release it says so and gives counts", async () => {
    const features = [cubeFeature, profileFeature, fake()];
    const r = await refreshRelease(db, p, REL, { features, cache: seeded() });
    expect(await previousRelease(db, REL)).toBeNull();
    const text = renderReport(
      await gatherReport(db, { releaseId: REL, previous: null, features, ...r }),
    );
    expect(text).toContain("Only one release in the database");
    expect(text).toContain("All checks passed.");
    expect(text).toContain("| species_profile | species_profile | 3 |");
    expect(text).toContain("| fake | too_few | 2 |");
  });

  test("compares with the previous release", async () => {
    const features = [cubeFeature, profileFeature, fake()];
    // The previous release: pv2 was ok, pv1 arrived 20 days later, more profile rows, an
    // unmatched name that is still unmatched
    await seedRelease(OLD, "2026-09-01 00:00:00");
    await refreshRelease(db, p, OLD, { features, cache: seeded() });
    await db.run(`UPDATE feature_status SET status = 'ok', reason = NULL
                  WHERE release_id = ${lit(OLD)} AND taxon_id = 'pv2'`);
    await db.run(`UPDATE feature_status SET status = 'too_few'
                  WHERE release_id = ${lit(OLD)} AND taxon_id = 'pv1'`);
    await db.run(`UPDATE phenology SET arrive_doy = 300 WHERE release_id = ${lit(OLD)}`);
    for (const t of ["pv4", "pv5"])
      await db.run(`INSERT INTO species_profile (release_id, taxon_id, data_tier, n_records, n_states)
                    VALUES (${lit(OLD)}, ${lit(t)}, 'none', 0, 0)`);
    await db.run(`INSERT INTO ebd_unmatched VALUES
      (${lit(OLD)}, 'Myophonus flavirostris', 'species', '', 100),
      (${lit(REL)}, 'Myophonus flavirostris', 'species', '', 120),
      (${lit(REL)}, 'Nannus novus', 'species', '', 7),
      (${lit(REL)}, 'Aves sp.', 'spuh', '', 9)`);

    const r = await refreshRelease(db, p, REL, { features, cache: seeded() });
    expect(await previousRelease(db, REL)).toBe(OLD);
    const d = await gatherReport(db, { releaseId: REL, previous: OLD, features, ...r });
    expect(d.statusChanges).toEqual([
      {
        feature: "fake",
        gained: [{ taxonId: "pv1", name: "Fixtura una" }],
        lost: [{ taxonId: "pv2", name: "Fixtura dua" }],
      },
    ]);
    expect(d.arrivalMoves).toEqual([
      {
        taxonId: "pv1",
        name: "Fixtura una",
        scope: "IN-KL",
        previous: 300,
        current: 280,
        days: 20,
      },
    ]);
    expect(d.tables.find((t) => t.table === "species_profile")).toMatchObject({
      current: 3,
      previous: 5,
    });
    expect(d.unmatched).toEqual({
      current: 2,
      previousKept: true,
      added: [{ sciName: "Nannus novus", nRows: 7 }],
    });
    const text = renderReport(d);
    expect(text).toContain(`Compared with ${OLD}.`);
    expect(text).toContain("| species_profile | species_profile | 3 | 5 | -40.0% **DROP** |");
    expect(text).toContain("- fake: 1 gained 'ok': Fixtura una");
    expect(text).toContain("- fake: 1 lost 'ok': Fixtura dua");
    expect(text).toContain("| Fixtura una | IN-KL | 300 | 280 | 20 |");
    expect(text).toContain("New since ebird-ebd-relJul-2026: Nannus novus (7 rows).");
  });

  test("helpers", () => {
    expect(doyGap(360, 5)).toBe(10);
    expect(doyGap(100, 93)).toBe(7);
    expect(dropped(89, 100)).toBe(true);
    expect(dropped(90, 100)).toBe(false);
    expect(dropped(5, null)).toBe(false);
  });
});

describe("pruneReleases", () => {
  test("keeps the current release and one other", async () => {
    const features = [cubeFeature, profileFeature];
    await seedRelease("ebird-ebd-relA", "2026-01-01 00:00:00");
    await seedRelease("ebird-ebd-relB", "2026-06-01 00:00:00");
    for (const rel of ["ebird-ebd-relA", "ebird-ebd-relB", REL])
      await refreshRelease(db, p, rel, { features, cache: seeded() });
    expect(await pruneReleases(db, REL, features)).toEqual(["ebird-ebd-relA"]);
    expect(await db.rows("SELECT DISTINCT release_id FROM species_profile ORDER BY 1")).toEqual([
      { release_id: "ebird-ebd-relB" },
      { release_id: REL },
    ]);
    expect(await pruneReleases(db, REL, features)).toEqual([]);
  });
});

describe("publish", () => {
  test("writes a bundle per species, makes it live, and rolls back", async () => {
    const features = [cubeFeature, profileFeature, fake()];
    await refreshRelease(db, p, REL, { features, cache: seeded() });
    const ctx: FeatureContext = { db, paths: p, releaseId: REL, log: () => {}, cache: seeded() };
    const slugs = new Map([
      ["pv1", "fix1"],
      ["pv2", "fix2"],
    ]);
    expect(await writeBundles(ctx, features, slugs)).toBe(3);
    const pub = join(root, "public");
    expect(await setLive(db, p, REL, pub, "publish")).toBe(3);
    expect(readLive(p)).toBe(REL);

    const b = JSON.parse(
      readFileSync(join(pub, "ebd", "species", "fix1.json"), "utf8"),
    ) as EbdSpeciesBundle;
    expect(b.stamp.release).toBe(REL);
    expect(b.stamp.models).toEqual({
      cube: "cube-1",
      species_profile: "profile-1",
      fake: "fake-1",
    });
    expect(b.profile).toMatchObject({
      dataTier: "C",
      nRecords: 2,
      firstYear: 2020,
      lastYear: 2021,
    });
    expect(b.features.fake).toEqual({
      status: "ok",
      reason: null,
      modelVersion: "fake-1",
      result: { arriveDoy: 280 },
    });
    // No eBird code: the taxon id names the file
    const none = JSON.parse(
      readFileSync(join(pub, "ebd", "species", "pv3.json"), "utf8"),
    ) as EbdSpeciesBundle;
    expect(none.features.fake).toEqual({
      status: "too_few",
      reason: "below the minimum",
      modelVersion: "fake-1",
    });
    const index = JSON.parse(
      readFileSync(join(pub, "ebd", "index.json"), "utf8"),
    ) as EbdPublishIndex;
    expect(index.features).toEqual(["fake"]);
    expect(index.species).toHaveLength(3);

    // db:export-site clears the public folder; copyEbd puts the live release back
    rmSync(pub, { recursive: true, force: true });
    expect(copyEbd(p, pub)).toBe(3);

    // Roll back to an older release whose files are gone but whose rows remain
    const OLD = "ebird-ebd-relJul-2026";
    await seedRelease(OLD, "2026-09-01 00:00:00");
    await refreshRelease(db, p, OLD, { features, cache: seeded() });
    expect(existsSync(releaseDir(p, OLD))).toBe(false);
    const old: FeatureContext = { ...ctx, releaseId: OLD };
    expect(await rollbackRelease(old, { features, slugs, publicDir: pub })).toBe(3);
    expect(readLive(p)).toBe(OLD);
    expect(
      (JSON.parse(readFileSync(join(pub, "ebd", "index.json"), "utf8")) as EbdPublishIndex).stamp
        .release,
    ).toBe(OLD);
    expect(
      await db.rows("SELECT release_id, action FROM ebd_publish ORDER BY published_at"),
    ).toEqual([
      { release_id: REL, action: "publish" },
      { release_id: OLD, action: "rollback" },
    ]);
    await expect(
      rollbackRelease(
        { ...ctx, releaseId: "ebird-ebd-relNone" },
        { features, slugs, publicDir: pub },
      ),
    ).rejects.toThrow("can't be rolled back to");
  });
});

describe("publish safety", () => {
  const slugs = new Map([["pv1", "fix1"]]);
  const logRefresh = (id: string, at: string, only: string | null, status: string) =>
    db.run(`INSERT INTO pipeline_run (run_id, started_at, kind, release_id, only_feature, status)
      VALUES (${lit(id)}, ${lit(at)}::TIMESTAMP, 'ebd-refresh', ${lit(REL)}, ${only ? lit(only) : "NULL"}, ${lit(status)})`);

  test("refuses a failed --only run and stale steps", async () => {
    const features = [cubeFeature, profileFeature, fake()];
    await refreshRelease(db, p, REL, { features, cache: seeded() });
    const ctx: FeatureContext = { db, paths: p, releaseId: REL, log: () => {}, cache: seeded() };
    const o = { features, slugs, publicDir: join(root, "public"), reportExists: true };
    await logRefresh("r1", "2026-12-01 00:00:00", null, "ok");
    await logRefresh("r2", "2026-12-02 00:00:00", "fake", "failed");
    await expect(publishRelease(ctx, o)).rejects.toThrow("--only fake is 'failed'");

    await logRefresh("r3", "2026-12-03 00:00:00", null, "ok");
    const bumped = [cubeFeature, profileFeature, fake({ version: "fake-2" })];
    await expect(publishRelease(ctx, { ...o, features: bumped })).rejects.toThrow(
      "isn't current: fake",
    );
    expect(await publishRelease(ctx, o)).toBe(3);
    expect(readLive(p)).toBe(REL);
  });

  test("a failed copy leaves the live site folder and live.json alone", async () => {
    const features = [cubeFeature, profileFeature, fake()];
    await refreshRelease(db, p, REL, { features, cache: seeded() });
    const ctx: FeatureContext = { db, paths: p, releaseId: REL, log: () => {}, cache: seeded() };
    await writeBundles(ctx, features, slugs);
    const pub = join(root, "public");
    expect(await setLive(db, p, REL, pub, "publish")).toBe(3);

    // No saved bundles: refused before anything changes
    await expect(setLive(db, p, "ebird-ebd-relNone-2026", pub, "publish")).rejects.toThrow(
      "no saved bundles",
    );
    // Saved bundles that can't be read: the copy fails, the old folder stays live
    const BAD = "ebird-ebd-relBad-2026";
    mkdirSync(join(releaseDir(p, BAD), "species"), { recursive: true });
    writeFileSync(join(releaseDir(p, BAD), "index.json"), "{}");
    const locked = join(releaseDir(p, BAD), "species", "x.json");
    writeFileSync(locked, "{}");
    chmodSync(locked, 0o000);
    try {
      if (process.getuid?.() !== 0)
        await expect(setLive(db, p, BAD, pub, "publish")).rejects.toThrow();
    } finally {
      chmodSync(locked, 0o644);
    }
    expect(readLive(p)).toBe(REL);
    expect(existsSync(join(pub, "ebd", "species", "fix1.json"))).toBe(true);
    expect(existsSync(join(pub, "ebd.tmp"))).toBe(false);
  });
});
