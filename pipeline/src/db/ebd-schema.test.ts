import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Db } from "./duck.ts";
import { migrateAll, migrationFiles } from "./migrate.ts";
import { dbFile, defaultPaths, type Paths } from "./paths.ts";

// Schema for the eBird data plan (sql/derived/004_ebd_layers.sql)
setDefaultTimeout(60_000);

const quiet = () => {};
const MIGRATION = "004_ebd_layers.sql";
const STATUS_TABLES = [
  "region_week",
  "cell_week",
  "region_year_week",
  "phenology",
  "state_species",
  "arrival_shift",
  "range_season",
  "district_month",
  "gathering",
  "coverage",
  "year_vs_normal",
];

let root: string;
let p: Paths;

/** A copy of the migrations, with derived cut off before 004, so the upgrade can be tested. */
function pathsBefore004(): Paths {
  const real = defaultPaths().sqlDir;
  const sqlDir = join(root, "sql");
  for (const name of ["base", "content"])
    cpSync(join(real, name), join(sqlDir, name), { recursive: true });
  mkdirSync(join(sqlDir, "derived"));
  for (const f of migrationFiles({ ...defaultPaths(), sqlDir: real }, "derived")) {
    if (f >= MIGRATION) break;
    cpSync(join(real, "derived", f), join(sqlDir, "derived", f));
  }
  return { ...defaultPaths(), dataDir: join(root, "data"), sqlDir };
}
const add004 = () =>
  cpSync(join(defaultPaths().sqlDir, "derived", MIGRATION), join(p.sqlDir, "derived", MIGRATION));

async function derived<T>(fn: (db: Db) => Promise<T>): Promise<T> {
  const db = await Db.open(dbFile(p, "derived"));
  try {
    return await fn(db);
  } finally {
    db.close();
  }
}
const columns = (db: Db, table: string) =>
  db
    .rows<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns WHERE table_name = '${table}' ORDER BY ordinal_position`,
    )
    .then((r) => r.map((c) => c.column_name));
const tables = (db: Db) =>
  db
    .rows<{ table_name: string }>("SELECT table_name FROM information_schema.tables")
    .then((r) => new Set(r.map((t) => t.table_name)));

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "parava-ebd-schema-"));
  p = pathsBefore004();
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("004 on a fresh database", () => {
  beforeEach(async () => {
    add004();
    await migrateAll(p, quiet);
  });

  test("adds the L1 columns", async () => {
    await derived(async (db) => {
      expect(await columns(db, "ebd_checklist")).toEqual(
        expect.arrayContaining(["group_key", "era", "rate_ok"]),
      );
      expect(await columns(db, "ebd_observation")).toEqual(
        expect.arrayContaining(["how_many", "breeding_code", "reviewed"]),
      );
    });
  });

  test("creates the cube and new tables, and drops effort and effort_cell", async () => {
    await derived(async (db) => {
      const have = await tables(db);
      for (const t of [
        "species_profile",
        "effort_cube",
        "detect_cube",
        "feature_run",
        ...STATUS_TABLES,
      ])
        expect(have.has(t)).toBe(true);
      expect(have.has("effort")).toBe(false);
      expect(have.has("effort_cell")).toBe(false);
      expect(await columns(db, "detect_cube")).toEqual([
        "release_id",
        "scope_code",
        "cell25",
        "year",
        "week48",
        "taxon_id",
        "hits_rate",
        "hits_all",
        "max_count",
        "n_breeding",
        "first_date",
        "last_date",
      ]);
    });
  });

  test("every feature table has release_id, model_version and a checked status", async () => {
    await derived(async (db) => {
      for (const t of [...STATUS_TABLES, "phenology_flag"]) {
        const cols = await columns(db, t);
        expect(cols[0]).toBe("release_id");
        expect(cols).toContain("model_version");
        if (t !== "phenology_flag") expect(cols).toContain("status");
      }
      await db.run(
        "INSERT INTO phenology (release_id, taxon_id, scope_code, model_version, status) VALUES ('r1', 'pv00001', 'IN-KL', '1', 'too_few')",
      );
      await expect(
        db.run(
          "INSERT INTO phenology (release_id, taxon_id, scope_code, model_version, status) VALUES ('r1', 'pv00002', 'IN-KL', '1', 'unknown')",
        ),
      ).rejects.toThrow(/CHECK/i);
    });
  });

  test("keeps the current and previous release side by side", async () => {
    await derived(async (db) => {
      for (const rel of ["ebird-ebd-2026-07", "ebird-ebd-2026-10"]) {
        await db.run(
          `INSERT INTO region_week (release_id, taxon_id, scope_code, week48, model_version, status) VALUES ('${rel}', 'pv00001', 'IN-KL', 1, '1', 'ok')`,
        );
        await db.run(
          `INSERT INTO effort_cube VALUES ('${rel}', 'IN-KL-TV', '8.25_76.75', 2025, 1, 3, 4)`,
        );
        await db.run(
          `INSERT INTO species_profile (release_id, taxon_id, data_tier, n_records, n_states) VALUES ('${rel}', 'pv00001', 'A', 1200, 3)`,
        );
      }
      expect(await db.count("SELECT count(*) FROM region_week")).toBe(2);
      expect(await db.count("SELECT count(*) FROM effort_cube")).toBe(2);
      await expect(
        db.run(
          "INSERT INTO species_profile (release_id, taxon_id, data_tier, n_records, n_states) VALUES ('r', 'pv00002', 'D', 0, 0)",
        ),
      ).rejects.toThrow(/CHECK/i);
    });
  });
});

describe("004 on a database already at 003", () => {
  test("keeps loaded checklists and observations, with the new columns empty", async () => {
    await migrateAll(p, quiet);
    await derived(async (db) => {
      await db.run(`INSERT INTO ebd_checklist (list_id, obs_date, year, week48, state_code, scope_code, complete, release_id)
        VALUES ('S1', DATE '2025-01-02', 2025, 1, 'IN-KL', 'IN-KL', TRUE, 'ebird-ebd-2026-10')`);
      await db.run(
        "INSERT INTO ebd_observation VALUES ('S1', 'pv00001', 3, TRUE, 'ebird-ebd-2026-10')",
      );
    });
    add004();
    await migrateAll(p, quiet);
    await derived(async (db) => {
      expect(await db.rows("SELECT list_id, group_key, era, rate_ok FROM ebd_checklist")).toEqual([
        { list_id: "S1", group_key: null, era: null, rate_ok: null },
      ]);
      expect(
        await db.rows("SELECT taxon_id, how_many, breeding_code, reviewed FROM ebd_observation"),
      ).toEqual([{ taxon_id: "pv00001", how_many: 3, breeding_code: null, reviewed: null }]);
    });
  });

  test("refuses to drop a table that has rows, and leaves the database at 003", async () => {
    await migrateAll(p, quiet);
    await derived((db) => db.run("INSERT INTO effort VALUES ('IN-KL', 2025, 1, 10)"));
    add004();
    await expect(migrateAll(p, quiet)).rejects.toThrow(/effort has rows/);
    await derived(async (db) => {
      expect(await db.count("SELECT count(*) FROM effort")).toBe(1);
      expect(
        await db.count(`SELECT count(*) FROM schema_migrations WHERE version = '${MIGRATION}'`),
      ).toBe(0);
      expect(await columns(db, "ebd_checklist")).not.toContain("group_key");
    });
  });
});
