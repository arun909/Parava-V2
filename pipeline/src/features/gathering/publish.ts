/**
 * Gatherings for the L4 bundles: per species (GatheringResult, the feature's part of
 * species/<slug>.json) and per district (the largest counts, recurring places and hotspots in
 * it, for districts/<code>.json). Places and weeks only, never an observer or a checklist.
 */
import type {
  DistrictGathering,
  GatheringCount,
  GatheringHotspot,
  GatheringPlace,
  GatheringResult,
  GatheringWeek,
} from "../../../../shared/src/gathering.ts";
import { type Db, lit } from "../../db/duck.ts";

interface Row {
  taxon_id: string;
  kind: "max_count" | "place" | "week" | "hotspot";
  rank: number;
  how_many: number | null;
  scope_code: string | null;
  cell25: string | null;
  year: number | null;
  week48: number;
  week48_to: number | null;
  n_years: number | null;
  n_hits: number | null;
  share: number | null;
  lift: number | null;
  big_flock: number | null;
}

const num = (v: unknown): number => Number(v);
const opt = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));
const round = (v: number, places: number) => Math.round(v * 10 ** places) / 10 ** places;

/** Rows of one species, in kind and rank order, to its published result. */
export function toResult(rows: Row[]): GatheringResult {
  const res: GatheringResult = { bigFlock: null, largest: [], places: [], weeks: [], hotspots: [] };
  for (const r of [...rows].sort((a, b) => num(a.rank) - num(b.rank))) {
    if (r.big_flock !== null && res.bigFlock === null) res.bigFlock = num(r.big_flock);
    if (r.kind === "max_count")
      res.largest.push({
        count: num(r.how_many),
        scope: r.scope_code ?? "",
        cell: r.cell25 ?? "",
        year: num(r.year),
        week48: num(r.week48),
      } satisfies GatheringCount);
    else if (r.kind === "place")
      res.places.push({
        scope: r.scope_code ?? "",
        cell: r.cell25 ?? "",
        years: num(r.n_years),
        lastYear: num(r.year),
        week48: num(r.week48),
        maxCount: num(r.how_many),
      } satisfies GatheringPlace);
    else if (r.kind === "week")
      res.weeks.push({
        week48: num(r.week48),
        years: num(r.n_years),
        per1000: round(num(r.share), 3),
        maxCount: num(r.how_many),
      } satisfies GatheringWeek);
    else
      res.hotspots.push({
        scope: r.scope_code ?? "",
        cell: r.cell25 ?? "",
        from: num(r.week48),
        to: num(r.week48_to),
        years: num(r.n_years),
        share: round(num(r.share), 3),
        lift: round(num(r.lift), 1),
        maxCount: opt(r.how_many),
      } satisfies GatheringHotspot);
  }
  return res;
}

const SELECT = `SELECT taxon_id, kind, rank, how_many, scope_code, cell25, year, week48, week48_to,
  n_years, n_hits, share, lift, big_flock FROM gathering`;

/** taxon id → GatheringResult for every ok and limited species. */
export async function publishGathering(
  db: Db,
  releaseId: string,
): Promise<Map<string, GatheringResult>> {
  const rows = await db.rows<Row & Record<string, unknown>>(
    `${SELECT} WHERE release_id = ${lit(releaseId)} ORDER BY taxon_id, kind, rank`,
  );
  const by = new Map<string, Row[]>();
  for (const r of rows) {
    const list = by.get(r.taxon_id) ?? [];
    list.push(r);
    by.set(r.taxon_id, list);
  }
  return new Map([...by].map(([t, rs]) => [t, toResult(rs)]));
}

/**
 * District (or state) scope code → what gathers there: each species' best largest count, its
 * recurring-flock place and its hotspots in that district, biggest first.
 */
export async function districtGatherings(
  db: Db,
  releaseId: string,
): Promise<Map<string, DistrictGathering[]>> {
  const rows = await db.rows<{
    scope_code: string;
    taxon_id: string;
    kind: DistrictGathering["kind"];
    how_many: number | null;
    year: number | null;
    week48: number | null;
  }>(`
    SELECT scope_code, taxon_id, kind,
           max(how_many) AS how_many,
           first(year ORDER BY how_many DESC NULLS LAST, rank) AS year,
           first(week48 ORDER BY how_many DESC NULLS LAST, rank) AS week48
    FROM gathering WHERE release_id = ${lit(releaseId)} AND kind <> 'week'
    GROUP BY scope_code, taxon_id, kind
    ORDER BY scope_code, how_many DESC NULLS LAST, taxon_id, kind`);
  const out = new Map<string, DistrictGathering[]>();
  for (const r of rows) {
    const list = out.get(r.scope_code) ?? [];
    list.push({
      taxonId: r.taxon_id,
      kind: r.kind,
      count: opt(r.how_many),
      year: opt(r.year),
      week48: opt(r.week48),
    });
    out.set(r.scope_code, list);
  }
  return out;
}
