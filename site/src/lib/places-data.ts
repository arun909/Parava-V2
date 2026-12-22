/**
 * Build-time data for "Where to find it" on the species page: a bird's states, and every
 * district with it on its calendar. A species bundle lists only its top districts in India, so
 * these are read from the district calendars (public/data/ebd/districts/), by the same rules
 * (pipeline/src/features/district_month/publish.ts).
 */
import { DM_RULES, type StateSpeciesResult } from "@parava/shared";
import { districtNames, ebdBundle, ebdDistrict, ebdDistricts, indiaStates } from "./data";
import { type BirdPlaces, type DistrictRow, type PlaceState, stateOf } from "./places";

let byBird: Map<string, DistrictRow[]> | undefined;
/** Bird id → its districts, well-counted first, then the highest share. */
function districtsByBird(): Map<string, DistrictRow[]> {
  if (byBird) return byBird;
  byBird = new Map();
  const names = districtNames();
  for (const { code } of ebdDistricts()) {
    const file = ebdDistrict(code);
    if (!file) continue;
    const name = names.get(code) ?? code;
    for (const s of file.species) {
      const seen = s.share.flatMap((share, i) => (share ? [{ share, month: file.months[i] }] : []));
      // The peak is over months with enough reports, so one lucky trip can't top the list
      const firm = seen.filter(
        (m) => Math.round(m.share * (m.month?.nLists ?? 0)) >= DM_RULES.bestMinHits,
      );
      const peak = Math.max(0, ...(firm.length ? firm : seen).map((m) => m.share));
      const few = seen.every((m) => m.month?.limited);
      const list = byBird.get(s.taxonId) ?? [];
      list.push([code, name, s.best, Math.round(peak * 1000) / 1000, few ? 1 : 0]);
      byBird.set(s.taxonId, list);
    }
  }
  for (const list of byBird.values()) {
    list.sort((a, b) => a[4] - b[4] || b[3] - a[3] || a[0].localeCompare(b[0]));
  }
  return byBird;
}

/** Every district, by state, and which have too few bird trips for a calendar. */
export function placeStates(): PlaceState[] {
  const counted = new Set(ebdDistricts().map((d) => d.code));
  const all = [...districtNames()].sort((a, b) => a[1].localeCompare(b[1]));
  return indiaStates().map(({ code, name }) => {
    const districts = all.filter(([d]) => stateOf(d) === code);
    return {
      code,
      name,
      districts,
      thin: districts.map(([d]) => d).filter((d) => !counted.has(d)),
    };
  });
}

/** Where a bird is found, by state and district; null when neither is known. */
export function birdPlaces(slug: string, taxonId: string): BirdPlaces | null {
  const result = ebdBundle(slug)?.features.state_species?.result as StateSpeciesResult | null;
  const states = (result?.states ?? [])
    .map((s) => ({
      code: s.state,
      occurrence: s.occurrence,
      share: s.freq,
      years: s.yearsRecorded,
      of: s.yearsJudged,
      last: s.lastYear,
    }))
    .sort((a, b) => (b.share ?? 0) - (a.share ?? 0));
  const districts = districtsByBird().get(taxonId) ?? [];
  return states.length || districts.length ? { states, districts } : null;
}
