import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cell25, cellShares, weekShares } from "@parava/shared";
import { Db, lit } from "../db/duck.ts";
import { defaultPaths } from "../db/paths.ts";
import { hiddenSql, sharedEffort, speciesFile, stage, type WwOptions } from "./compute.ts";

const REL = "ebird-ebd-test";
const KOCHI = { lat: 10.1, lon: 76.3, state: "IN-KL" };
const DELHI = { lat: 28.6, lon: 77.2, state: "IN-DL" };

let dir: string;
let db: Db;

interface List {
  id: string;
  at: { lat: number; lon: number; state: string };
  date: string;
  complete?: boolean;
  protocol?: string;
  minutes?: number;
  km?: number;
  group?: string;
}

async function addLists(lists: List[]) {
  for (const l of lists) {
    const d = new Date(`${l.date}T00:00:00Z`);
    const week = d.getUTCMonth() * 4 + Math.min(Math.floor((d.getUTCDate() - 1) / 7), 3) + 1;
    await db.run(`INSERT INTO ebd_checklist (list_id, group_id, obs_date, year, week48, state_code,
      scope_code, lat, lon, cell25, protocol, duration_min, distance_km, complete, release_id) VALUES (
      ${lit(l.id)}, ${l.group ? lit(l.group) : "NULL"}, DATE ${lit(l.date)}, ${d.getUTCFullYear()}, ${week},
      ${lit(l.at.state)}, ${lit(l.at.state)}, ${l.at.lat}, ${l.at.lon}, ${lit(cell25(l.at.lat, l.at.lon))},
      ${lit(l.protocol ?? "Traveling")}, ${l.minutes ?? 60}, ${l.km ?? 2}, ${l.complete ?? true}, ${lit(REL)})`);
  }
}
async function addObs(rows: [string, string, boolean?][]) {
  for (const [list, taxon, approved = true] of rows)
    await db.run(
      `INSERT INTO ebd_observation (list_id, taxon_id, how_many, approved, release_id) VALUES (${lit(list)}, ${lit(taxon)}, 1, ${approved}, ${lit(REL)})`,
    );
}

const opts = (extra: Partial<WwOptions> = {}): WwOptions => ({
  release: "test",
  years: [2016, 2025],
  built: "2026-12-15",
  sensitive: new Map(),
  ...extra,
});

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "parava-ww-"));
  db = await Db.open(join(dir, "derived.duckdb"));
  const sql = join(defaultPaths().sqlDir, "derived");
  await db.run(readFileSync(join(sql, "001_tables.sql"), "utf8"));
  await db.run(readFileSync(join(sql, "002_ebird.sql"), "utf8"));
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("which checklists count", () => {
  test("complete, timed, short, in the years; shared outings once; accepted records only", async () => {
    await addLists([
      { id: "S1", at: KOCHI, date: "2024-01-10", group: "G1" },
      { id: "S2", at: KOCHI, date: "2024-01-10", group: "G1" }, // copy of S1
      { id: "S3", at: KOCHI, date: "2024-01-11", complete: false },
      { id: "S4", at: KOCHI, date: "2024-01-12", protocol: "Incidental" },
      { id: "S5", at: KOCHI, date: "2024-01-13", minutes: 400 },
      { id: "S6", at: KOCHI, date: "2024-01-14", km: 25 },
      { id: "S7", at: KOCHI, date: "2015-12-31" }, // before the years
      { id: "S8", at: KOCHI, date: "2024-01-15", protocol: "Stationary" },
      { id: "S9", at: DELHI, date: "2024-06-01", protocol: "Area" },
    ]);
    await addObs([
      ["S2", "pv1"], // only on the copy: the outing still reports it
      ["S3", "pv1"],
      ["S8", "pv1", false], // not accepted
      ["S9", "pv1"],
    ]);
    expect(await stage(db, REL, [2016, 2025])).toBe(3); // G1, S8, S9
    const shared = await sharedEffort(db);
    expect(shared.total).toBe(3);
    const f = await speciesFile(
      db,
      { taxonId: "pv1", code: "sp1", status: "resident" },
      shared,
      opts(),
    );
    expect(f?.total).toBe(2);
    const kochi = cell25(KOCHI.lat, KOCHI.lon);
    expect(f?.cells.find((c) => c[0] === kochi)).toEqual([kochi, 1, 1, 0, 0, 0]); // January
    expect(f?.weeks[1]).toBe(1); // 10 Jan: week 2
    expect(f?.weeks[20]).toBe(1); // 1 Jun: week 21
    expect(f?.states["IN-DL"]?.[5]).toBe(1);
    expect(shared.cells.find((c) => c[0] === kochi)).toEqual([kochi, 2, 2, 0, 0, 0]);
  });

  test("no file for a bird no counted checklist reports", async () => {
    await addLists([{ id: "S1", at: KOCHI, date: "2024-01-10" }]);
    await stage(db, REL, [2016, 2025]);
    const shared = await sharedEffort(db);
    expect(
      await speciesFile(db, { taxonId: "pv9", code: "sp9", status: null }, shared, opts()),
    ).toBeNull();
  });
});

describe("shares from the files", () => {
  test("a winter visitor: reported Dec-Feb only", async () => {
    const lists: List[] = [];
    const obs: [string, string][] = [];
    for (let m = 1; m <= 12; m++)
      for (let i = 0; i < 60; i++) {
        const id = `L${m}_${i}`;
        lists.push({
          id,
          at: KOCHI,
          date: `2023-${String(m).padStart(2, "0")}-${String((i % 28) + 1).padStart(2, "0")}`,
        });
        if ((m === 12 || m <= 2) && i % 3 === 0) obs.push([id, "pv1"]);
      }
    await addLists(lists);
    await addObs(obs);
    await stage(db, REL, [2016, 2025]);
    const shared = await sharedEffort(db);
    const f = await speciesFile(
      db,
      { taxonId: "pv1", code: "sp1", status: "winter-migrant" },
      shared,
      opts(),
    );
    if (!f) throw new Error("no file");
    const weeks = weekShares(f, shared);
    // Each week has 15 checklists, below the 50 needed: too thin to show
    expect(weeks.every((w) => w.status === "thin")).toBe(true);
    const cells = cellShares(f, shared);
    expect(cells.shown).toHaveLength(1);
    expect(cells.shown[0]?.share).toBeCloseTo(60 / 720, 5);
    const winter = cellShares(f, shared, "winter");
    expect(winter.shown[0]?.share).toBeCloseTo(1 / 3, 5);
    expect(cellShares(f, shared, "monsoon").shown[0]?.share).toBe(0);
  });
});

describe("sensitive species", () => {
  test("hidden places and dates are left out of the bird's own checklists", async () => {
    await addLists([
      { id: "K1", at: KOCHI, date: "2024-03-01" },
      { id: "K2", at: KOCHI, date: "2024-09-01" },
      { id: "D1", at: DELHI, date: "2024-03-01" },
      { id: "D2", at: DELHI, date: "2024-09-01" },
    ]);
    await addObs([
      ["D1", "pv1"],
      ["D2", "pv1"],
    ]);
    await stage(db, REL, [2016, 2025]);
    const shared = await sharedEffort(db);
    const o = opts({
      sensitive: new Map([
        ["sp1", [{ states: ["IN-KL"] }, { states: "all" as const, from: "02-01", to: "07-31" }]],
      ]),
    });
    const f = await speciesFile(db, { taxonId: "pv1", code: "sp1", status: null }, shared, o);
    expect(f?.total).toBe(1); // D2 only: D1 falls in the hidden months
    expect(f?.effort?.total).toBe(1); // D2: Kerala and Feb-Jul are out
    expect(f?.hidden?.states).toEqual(["IN-KL"]);
    expect(f?.hidden?.weeks[0]).toBe(5);
    expect(f?.hidden?.note).toContain("eBird hides its sightings");
    expect(shared.total).toBe(4); // other birds keep every checklist
  });

  test("hiddenSql", () => {
    expect(hiddenSql([])).toBe("FALSE");
    expect(hiddenSql([{ states: ["IN-GJ"], from: "11-01", to: "03-31" }])).toBe(
      "(q.state IN ('IN-GJ') AND (q.md >= '11-01' OR q.md <= '03-31'))",
    );
  });
});
