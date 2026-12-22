/**
 * state_species for the species bundles (features.state_species.result): the recent window,
 * the count of states per word, and every state with a record since 2000. Only ok and limited
 * species have a result; the bundle carries the status and reason for the rest.
 *
 * No district part: the words are per state. The district calendar (district_month) covers
 * districts. Only derived results go out, never raw eBird records.
 */

import {
  STATE_OCCURRENCES,
  type StateOccurrence,
  type StateSpeciesEntry,
  type StateSpeciesResult,
} from "../../../../shared/src/state_species.ts";
import { type Db, lit } from "../../db/duck.ts";
import type { PublishedResults } from "../feature.ts";
import { STATE_SPECIES_FEATURE } from "./rules.ts";

/** Shares are rounded to this many significant digits in the files. */
const round = (x: number | null): number | null => (x === null ? null : Number(x.toPrecision(3)));

export async function publishStateSpecies(db: Db, releaseId: string): Promise<PublishedResults> {
  const rel = lit(releaseId);
  const rows = await db.rows<{
    taxon_id: string;
    scope_code: string;
    occurrence: StateOccurrence;
    status: string;
    first_year: number;
    last_year: number;
    years_recorded: number;
    years_judged: number;
    n_records: number | string;
    freq: number | null;
    year_from: number;
    year_to: number;
  }>(`
    SELECT s.taxon_id, s.scope_code, s.occurrence, s.status, s.first_year, s.last_year,
           s.years_recorded, s.years_judged, s.n_records, s.freq, s.year_from, s.year_to
    FROM state_species s
    JOIN feature_status f ON f.release_id = s.release_id AND f.taxon_id = s.taxon_id
      AND f.feature = ${lit(STATE_SPECIES_FEATURE)} AND f.status IN ('ok', 'limited')
    WHERE s.release_id = ${rel}
    ORDER BY s.taxon_id, s.scope_code`);
  const order = new Map(STATE_OCCURRENCES.map((w, i) => [w, i]));
  const out: PublishedResults = new Map();
  const byTaxon = new Map<string, typeof rows>();
  for (const r of rows) {
    if (!byTaxon.has(r.taxon_id)) byTaxon.set(r.taxon_id, []);
    byTaxon.get(r.taxon_id)?.push(r);
  }
  for (const [taxon, rs] of byTaxon) {
    const counts = Object.fromEntries(STATE_OCCURRENCES.map((w) => [w, 0])) as Record<
      StateOccurrence,
      number
    >;
    const states: StateSpeciesEntry[] = rs.map((r) => {
      counts[r.occurrence] += 1;
      return {
        state: r.scope_code,
        occurrence: r.occurrence,
        limited: r.status === "limited",
        firstYear: Number(r.first_year),
        lastYear: Number(r.last_year),
        yearsRecorded: Number(r.years_recorded),
        yearsJudged: Number(r.years_judged),
        nRecords: Number(r.n_records),
        freq: round(r.freq === null ? null : Number(r.freq)),
      };
    });
    states.sort(
      (a, b) =>
        (order.get(a.occurrence) ?? 0) - (order.get(b.occurrence) ?? 0) ||
        (a.state < b.state ? -1 : a.state > b.state ? 1 : 0),
    );
    const first = rs[0];
    const result: StateSpeciesResult = {
      window: { from: Number(first?.year_from), to: Number(first?.year_to) },
      counts,
      states,
    };
    out.set(taxon, result);
  }
  return out;
}
