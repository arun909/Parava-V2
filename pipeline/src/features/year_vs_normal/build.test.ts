import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { wilson, type YvnResult, yvnLabel } from "../../../../shared/src/year_vs_normal.ts";
import { Db, lit } from "../../db/duck.ts";
import { migrateAll } from "../../db/migrate.ts";
import { dbFile, defaultPaths, type Paths } from "../../db/paths.ts";
import type { FeatureContext } from "../feature.ts";
import { completeness, resultRows } from "../runner.ts";
import { yearVsNormalFeature as f } from "./register.ts";
import { applyYvnSchema } from "./schema.ts";

setDefaultTimeout(60_000);

describe("wilson and yvnLabel", () => {
  test("Wilson's interval", () => {
    const [lo, hi] = wilson(20, 100);
    expect(lo).toBeCloseTo(0.1334, 3);
    expect(hi).toBeCloseTo(0.2888, 3);
    expect(wilson(0, 50)[0]).toBe(0);
    expect(wilson(0, 0)).toEqual([0, 1]);
  });
  test("labels need the whole interval outside the range, a few reports and a real gap", () => {
    expect(yvnLabel(50, 100, 0.1, 0.3)).toBe("above");
    expect(yvnLabel(35, 100, 0.1, 0.3)).toBe("within"); // interval reaches into the range
    expect(yvnLabel(0, 100, 0.1, 0.3)).toBe("below");
    expect(yvnLabel(2, 50, 0, 0)).toBe("within"); // too few reports to be "above"
    expect(yvnLabel(3, 10_000, 0, 0)).toBe("within"); // 0.03% of outings: gap under minDiff
    expect(yvnLabel(30, 10_000, 0, 0)).toBe("above");
  });
});

const REL = "ebird-ebd-relFix-2026";
const KL = { scope: "IN-KL-TV", cell: "g25_400_1000" };
const KA = { scope: "IN-KA-BN", cell: "g25_450_1010" };
const CURRENT = 2026;
const WEEKS = [1, 2, 3, 4, 5];

let root: string;
let p: Paths;
let db: Db;
let ctx: FeatureContext;

/**
 * Outings per district, year and week: 100, but week 4 is thin before 2022 (4 normal years),
 * and Karnataka had half as many before this year (so India's mix of states changed).
 */
const lists = (d: typeof KL, year: number, week: number) =>
  week === 4 && year < 2022 ? 10 : d === KA && year < CURRENT ? 50 : 100;

/**
 * Reports per species, district, year and week:
 *   pvA  Kerala only: 20 in 100 (0.2) every normal week, week 2 rising 10..28 over 2016-2025;
 *        in 2026 week 1 is 50 (above), week 3 is 0 (below). 2015 is huge and must be ignored.
 *   pvL  1 a week in each state: 40 per state over the normal years (< 50), 80 for India.
 *   pvT  one report ever.
 */
function hits(taxon: string, d: typeof KL, year: number, week: number): number {
  if (taxon === "pvA") {
    if (d !== KL) return 0;
    if (year === 2015) return 90;
    if (year === CURRENT) return week === 1 ? 50 : week === 3 ? 0 : 20;
    if (week === 2) return 10 + 2 * (year - 2016);
    return week === 4 && year < 2022 ? 2 : 20;
  }
  if (taxon === "pvL") return week === 4 && year < 2022 ? 0 : 1;
  if (taxon === "pvT") return year === 2020 && week === 1 && d === KL ? 1 : 0;
  return 0;
}

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "parava-yvn-"));
  p = { ...defaultPaths(), dataDir: join(root, "data") };
  await migrateAll(p, () => {});
  db = await Db.open(dbFile(p, "derived"));
  await applyYvnSchema(db);
  ctx = { db, paths: p, releaseId: REL, log: () => {}, cache: new Map() };
  const eff: string[] = [];
  const det: string[] = [];
  for (let year = 2015; year <= CURRENT; year++)
    for (const week of WEEKS)
      for (const d of [KL, KA]) {
        eff.push(
          `(${lit(REL)}, ${lit(d.scope)}, ${lit(d.cell)}, ${year}, ${week}, ${lists(d, year, week)}, ${lists(d, year, week)})`,
        );
        for (const t of ["pvA", "pvL", "pvT"]) {
          const h = hits(t, d, year, week);
          if (h > 0)
            det.push(
              `(${lit(REL)}, ${lit(d.scope)}, ${lit(d.cell)}, ${year}, ${week}, ${lit(t)}, ${h}, ${h}, NULL, 0, NULL, NULL)`,
            );
        }
      }
  await db.run(`INSERT INTO effort_cube VALUES ${eff.join(", ")}`);
  await db.run(`INSERT INTO detect_cube VALUES ${det.join(", ")}`);
  await db.run(`
    INSERT INTO species_profile (release_id, taxon_id, ebd_name, data_tier, movement, n_records,
      first_year, last_year, n_states) VALUES
      (${lit(REL)}, 'pvA', 'Fixtura alpha', 'A', 'resident', 5000, 2015, 2026, 1),
      (${lit(REL)}, 'pvL', 'Fixtura lata', 'A', 'resident', 1200, 2015, 2026, 2),
      (${lit(REL)}, 'pvT', 'Fixtura tenuis', 'A', 'resident', 1000, 2020, 2020, 1),
      (${lit(REL)}, 'pvB', 'Fixtura beta', 'B', 'winter-migrant', 350, 2010, 2026, 3),
      (${lit(REL)}, 'pvN', NULL, 'none', NULL, 0, NULL, NULL, 0)`);
  await f.build(ctx);
});
afterAll(() => {
  db.close();
  rmSync(root, { recursive: true, force: true });
});

const statusOf = async () =>
  Object.fromEntries(
    (
      await db.rows<{ taxon_id: string; status: string; reason: string | null }>(
        `SELECT taxon_id, status, reason FROM feature_status WHERE feature = 'year_vs_normal'`,
      )
    ).map((r) => [r.taxon_id, [r.status, r.reason]]),
  );

type Row = {
  scope_code: string;
  week48: number;
  n_lists: number;
  n_hits: number;
  freq: number;
  normal_lo: number;
  normal_mid: number;
  normal_hi: number;
  label: string;
  n_years: number;
  year: number;
};
const rowsOf = (taxon: string) =>
  db.rows<Row>(`SELECT * FROM year_vs_normal WHERE taxon_id = ${lit(taxon)}
                ORDER BY scope_code, week48`);

describe("build", () => {
  test("a status for every species, with the reason", async () => {
    expect(await statusOf()).toEqual({
      pvA: ["ok", null],
      pvL: ["limited", "no state has enough outings reporting it"],
      pvT: ["too_few", "1 rate-usable outings reporting it in 2016-2025 < 50"],
      pvB: ["too_few", "tier B: 350 records; needs tier A (1,000+)"],
      pvN: ["too_few", "no eBird records since 2000"],
    });
  });

  test("India and Kerala for pvA; week 4 has too few normal years", async () => {
    const rows = await rowsOf("pvA");
    expect([...new Set(rows.map((r) => r.scope_code))]).toEqual(["IN", "IN-KL"]);
    expect(rows.filter((r) => r.scope_code === "IN").map((r) => Number(r.week48))).toEqual([
      1, 2, 3, 5,
    ]);
    expect(rows.every((r) => Number(r.year) === CURRENT)).toBe(true);
  });

  test("the normal range comes from 2016-2025 only, never 2015 or the current year", async () => {
    const rows = await rowsOf("pvA");
    const kl = (w: number) => rows.find((r) => r.scope_code === "IN-KL" && Number(r.week48) === w);
    // Week 1: 0.2 in every normal year, though 2015 had 0.9 and 2026 has 0.5
    expect(kl(1)?.normal_lo).toBeCloseTo(0.2, 9);
    expect(kl(1)?.normal_hi).toBeCloseTo(0.2, 9);
    expect(Number(kl(1)?.n_years)).toBe(10);
    // Week 2: 0.10, 0.12, ..., 0.28 -> 10th percentile 0.118, median 0.19, 90th 0.262
    expect(kl(2)?.normal_lo).toBeCloseTo(0.118, 9);
    expect(kl(2)?.normal_mid).toBeCloseTo(0.19, 9);
    expect(kl(2)?.normal_hi).toBeCloseTo(0.262, 9);
    // India adds Karnataka's outings with no reports. Normal years weigh Kerala and Karnataka
    // as this year (100 each): 0.1, though raw they'd give 20 / 150
    const in1 = rows.find((r) => r.scope_code === "IN" && Number(r.week48) === 1);
    expect(Number(in1?.n_lists)).toBe(200);
    expect(in1?.freq).toBeCloseTo(0.25, 9);
    expect(in1?.normal_mid).toBeCloseTo(0.1, 9);
  });

  test("labels: week 1 above, week 3 below, the rest within; SQL agrees with yvnLabel", async () => {
    const rows = await rowsOf("pvA");
    const kl = rows.filter((r) => r.scope_code === "IN-KL");
    expect(kl.map((r) => r.label)).toEqual(["above", "within", "below", "within"]);
    for (const r of rows)
      expect(r.label).toBe(
        yvnLabel(Number(r.n_hits), Number(r.n_lists), Number(r.normal_lo), Number(r.normal_hi)),
      );
  });

  test("limited species have India rows only; checks and runner checks pass", async () => {
    const rows = await rowsOf("pvL");
    expect([...new Set(rows.map((r) => r.scope_code))]).toEqual(["IN"]);
    expect(await rowsOf("pvT")).toEqual([]);
    const checks = [
      ...(await f.check(ctx)),
      ...(await completeness(db, REL, [f])),
      ...(await resultRows(db, REL, [f])),
    ];
    // The fixture has none of the well-known birds
    const failed = checks.filter((c) => !c.ok).map((c) => c.id);
    expect(failed).toEqual(["year_vs_normal.known-species"]);
  });

  test("a rebuild replaces the release's rows", async () => {
    const before = await db.count("SELECT count(*) FROM year_vs_normal");
    await f.build(ctx);
    expect(await db.count("SELECT count(*) FROM year_vs_normal")).toBe(before);
    expect(await db.count("SELECT count(*) FROM feature_status")).toBe(5);
  });

  test("a bad label fails the checks", async () => {
    await db.run(`UPDATE year_vs_normal SET label = 'above'
                  WHERE taxon_id = 'pvA' AND scope_code = 'IN-KL' AND week48 = 2`);
    const c = (await f.check(ctx)).find((x) => x.id === "year_vs_normal.labels");
    expect(c?.ok).toBe(false);
    await f.build(ctx);
  });
});

describe("publish", () => {
  test("ok and limited species, India first, with label counts", async () => {
    const out = (await f.publish?.(ctx)) ?? new Map();
    expect([...out.keys()].sort()).toEqual(["pvA", "pvL"]);
    const a = out.get("pvA") as YvnResult;
    expect(a.year).toBe(CURRENT);
    expect(a.normalYears).toEqual([2016, 2025]);
    expect(a.throughWeek).toBe(5);
    expect(a.regions.map((r) => r.scope)).toEqual(["IN", "IN-KL"]);
    const kl = a.regions[1];
    expect([kl?.above, kl?.within, kl?.below]).toEqual([1, 2, 1]);
    expect(kl?.weeks[0]).toEqual([1, 100, 50, 0.5, 0.2, 0.2, 0.2, "above"]);
  });
});

describe("India's normal years with a state that had too few outings", () => {
  test("the state counts at this year's share, so a new birding state doesn't move India", async () => {
    // Kerala: 100 outings a week every year, 10 report pvG. Goa: 5 a week before 2026 (too few
    // to count), 30 in 2026 with 9 reporting pvG. Raw, the normal years would give 10 / 105.
    const rel = "ebird-ebd-relFix2-2026";
    const GA = { scope: "IN-GA-NG", cell: "g25_420_1000" };
    const eff: string[] = [];
    const det: string[] = [];
    for (let year = 2016; year <= CURRENT; year++)
      for (const week of WEEKS) {
        const ga = year === CURRENT ? 30 : 5;
        eff.push(`(${lit(rel)}, ${lit(KL.scope)}, ${lit(KL.cell)}, ${year}, ${week}, 100, 100)`);
        eff.push(
          `(${lit(rel)}, ${lit(GA.scope)}, ${lit(GA.cell)}, ${year}, ${week}, ${ga}, ${ga})`,
        );
        det.push(
          `(${lit(rel)}, ${lit(KL.scope)}, ${lit(KL.cell)}, ${year}, ${week}, 'pvG', 10, 10, NULL, 0, NULL, NULL)`,
        );
        if (year === CURRENT)
          det.push(
            `(${lit(rel)}, ${lit(GA.scope)}, ${lit(GA.cell)}, ${year}, ${week}, 'pvG', 9, 9, NULL, 0, NULL, NULL)`,
          );
      }
    await db.run(`INSERT INTO effort_cube VALUES ${eff.join(", ")}`);
    await db.run(`INSERT INTO detect_cube VALUES ${det.join(", ")}`);
    await db.run(`
      INSERT INTO species_profile (release_id, taxon_id, ebd_name, data_tier, movement, n_records,
        first_year, last_year, n_states)
      VALUES (${lit(rel)}, 'pvG', 'Fixtura goana', 'A', 'resident', 2000, 2016, 2026, 2)`);
    const c2 = { ...ctx, releaseId: rel };
    await f.build(c2);
    const rows = await db.rows<Row>(`SELECT * FROM year_vs_normal WHERE release_id = ${lit(rel)}
      AND scope_code = 'IN' ORDER BY week48`);
    expect(rows.length).toBe(WEEKS.length);
    for (const r of rows) {
      expect(r.freq).toBeCloseTo(19 / 130, 9);
      expect(r.normal_mid).toBeCloseTo(19 / 130, 9);
      expect(r.label).toBe("within");
    }
    // Goa never had enough outings to show on its own; Kerala shows
    const scopes = await db.rows<{ s: string }>(`SELECT DISTINCT scope_code AS s
      FROM year_vs_normal WHERE release_id = ${lit(rel)} ORDER BY 1`);
    expect(scopes.map((x) => x.s)).toEqual(["IN", "IN-KL"]);
  });
});
