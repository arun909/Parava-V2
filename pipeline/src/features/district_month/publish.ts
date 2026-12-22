/**
 * District calendar → L4 (docs/Parava — eBird data plan.md, "Published files"):
 *  - speciesResults: each species' part of species/<slug>.json (DmSpeciesResult)
 *  - districtFiles / writeDistrictFiles: one districts/<code>.json per district (DmDistrictFile)
 *    and districts/index.json. The runner's publish (features/publish.ts) writes species bundles
 *    only so far; the integration step calls writeDistrictFiles next to them.
 * Shapes are in shared/src/district_month.ts. Only derived shares are written, never records.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { EbdStamp, SensitiveRule } from "@parava/shared";
import {
  DM_RULES,
  type DmDistrictFile,
  type DmDistrictSpecies,
  type DmLocalStatus,
  type DmMonth,
  type DmSpeciesDistrict,
  type DmSpeciesResult,
} from "../../../../shared/src/district_month.ts";
import { type Db, lit } from "../../db/duck.ts";
import { hiddenMonthsByTaxon, lastFullYear } from "./build.ts";
import { windowOf } from "./rules.ts";

/** Shares to four decimals: enough for a chart, small files. */
export const round4 = (x: number): number => Math.round(x * 1e4) / 1e4;

const months = (v: unknown): number[] =>
  Array.isArray(v) ? v.map(Number).sort((a, b) => a - b) : [];

/** Taxon id → its district_month result, for species with rows (ok and limited). */
export async function speciesResults(
  db: Db,
  releaseId: string,
  sensitive: Map<string, SensitiveRule[]>,
): Promise<Map<string, DmSpeciesResult>> {
  const hidden = hiddenMonthsByTaxon(sensitive);
  const years = windowOf(await lastFullYear(db, releaseId));
  const rows = await db.rows<{
    taxon_id: string;
    scope_code: string;
    local: DmLocalStatus;
    best: number[] | null;
    peak: number;
    months: number;
    limited: boolean;
  }>(`
    SELECT taxon_id, scope_code, any_value(local_status) AS local,
           list(month ORDER BY month) FILTER (best_month) AS best,
           coalesce(max(freq) FILTER (n_hits >= ${DM_RULES.bestMinHits}), max(freq)) AS peak,
           count(*)::INTEGER AS months, bool_and(status = 'limited') AS limited
    FROM district_month WHERE release_id = ${lit(releaseId)}
    GROUP BY taxon_id, scope_code`);
  const by = new Map<string, DmSpeciesDistrict[]>();
  for (const r of rows) {
    const list = by.get(r.taxon_id) ?? [];
    list.push({
      code: r.scope_code,
      local: r.local,
      best: months(r.best),
      peak: round4(Number(r.peak)),
      months: Number(r.months),
      limited: Boolean(r.limited),
    });
    by.set(r.taxon_id, list);
  }
  const out = new Map<string, DmSpeciesResult>();
  for (const [taxon, list] of by) {
    // Well-counted districts first, then the highest share
    list.sort(
      (a, b) =>
        Number(a.limited) - Number(b.limited) || b.peak - a.peak || a.code.localeCompare(b.code),
    );
    out.set(taxon, {
      years,
      nDistricts: list.length,
      nResident: list.filter((d) => d.local === "resident").length,
      nVisitor: list.filter((d) => d.local === "visitor").length,
      hiddenMonths: hidden.get(taxon) ?? [],
      districts: list.slice(0, DM_RULES.publishTopDistricts),
    });
  }
  return out;
}

/** District code → its calendar, for every district with one. */
export async function districtFiles(
  db: Db,
  releaseId: string,
  stamp: EbdStamp,
  sensitive: Map<string, SensitiveRule[]>,
): Promise<Map<string, DmDistrictFile>> {
  const hidden = hiddenMonthsByTaxon(sensitive);
  const rel = lit(releaseId);
  const years = windowOf(await lastFullYear(db, releaseId));
  const out = new Map<string, DmDistrictFile>();
  const blank = (month: number): DmMonth => ({
    month,
    nLists: null,
    nSpecies: null,
    nResident: null,
    nVisitor: null,
    visitorShare: null,
    limited: false,
  });
  for (const s of await db.rows<{
    scope_code: string;
    month: number;
    n_lists: number;
    n_species: number;
    n_resident: number;
    n_visitor: number;
    visitor_share: number | null;
    status: string;
  }>(`
    SELECT scope_code, month, n_lists, n_species, n_resident, n_visitor, visitor_share, status
    FROM district_month_summary WHERE release_id = ${rel} ORDER BY scope_code, month`)) {
    let f = out.get(s.scope_code);
    if (!f) {
      f = {
        stamp,
        code: s.scope_code,
        years,
        months: Array.from({ length: 12 }, (_, i) => blank(i + 1)),
        species: [],
      };
      out.set(s.scope_code, f);
    }
    f.months[s.month - 1] = {
      month: s.month,
      nLists: Number(s.n_lists),
      nSpecies: Number(s.n_species),
      nResident: Number(s.n_resident),
      nVisitor: Number(s.n_visitor),
      visitorShare: s.visitor_share === null ? null : round4(Number(s.visitor_share)),
      limited: s.status === "limited",
    };
  }
  const species = await db.rows<{
    scope_code: string;
    taxon_id: string;
    local: DmLocalStatus;
    month: number[];
    freq: number[];
    best: number[] | null;
    peak: number;
  }>(`
    SELECT scope_code, taxon_id, any_value(local_status) AS local,
           list(month ORDER BY month) AS month, list(freq ORDER BY month) AS freq,
           list(month ORDER BY month) FILTER (best_month) AS best,
           coalesce(max(freq) FILTER (n_hits >= ${DM_RULES.bestMinHits}), max(freq)) AS peak
    FROM district_month WHERE release_id = ${rel}
    GROUP BY scope_code, taxon_id
    ORDER BY scope_code, peak DESC, taxon_id`);
  for (const r of species) {
    const f = out.get(r.scope_code);
    if (!f) throw new Error(`district_month has ${r.scope_code} but its summary doesn't`);
    const share: (number | null)[] = f.months.map((m) => (m.nLists === null ? null : 0));
    r.month.forEach((m, i) => {
      share[Number(m) - 1] = round4(Number(r.freq[i]));
    });
    for (const m of hidden.get(r.taxon_id) ?? []) share[m - 1] = null;
    const sp: DmDistrictSpecies = {
      taxonId: r.taxon_id,
      local: r.local,
      best: months(r.best),
      share,
    };
    f.species.push(sp);
  }
  return out;
}

/** Write districts/<code>.json and districts/index.json under `dir`; returns the files written. */
export function writeDistrictFiles(dir: string, files: Map<string, DmDistrictFile>): number {
  const to = join(dir, "districts");
  mkdirSync(to, { recursive: true });
  const index: { code: string; nSpecies: number }[] = [];
  let stamp: EbdStamp | null = null;
  for (const [code, f] of files) {
    writeFileSync(join(to, `${code}.json`), JSON.stringify(f));
    index.push({ code, nSpecies: f.species.length });
    stamp = f.stamp;
  }
  writeFileSync(join(to, "index.json"), JSON.stringify({ stamp, districts: index }));
  return files.size;
}
