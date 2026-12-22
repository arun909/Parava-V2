/** "Where to find it" on the species page: what its list shows (islands/SpeciesPlaces.svelte). */
import type { StateOccurrence } from "@parava/shared";

export interface StateRow {
  code: string;
  occurrence: StateOccurrence;
  /** Share of bird trips that see it; null when there are too few trips. */
  share: number | null;
  /** Years it was recorded in, of those watched well enough to judge. */
  years: number;
  of: number;
  last: number;
}
/** [code, name, best months 1-12, share in the top month, 1 when that rests on few trips] */
export type DistrictRow = [string, string, number[], number, 0 | 1];
export interface BirdPlaces {
  states: StateRow[];
  districts: DistrictRow[];
}

/** /species/districts.json: a state and all its districts, for the place picker. */
export interface PlaceState {
  code: string;
  name: string;
  districts: [code: string, name: string][];
  /** Those with too few bird trips for a calendar, so nothing can be said about any bird. */
  thin: string[];
}

export const OCCURRENCE: Record<StateOccurrence, { name: string; note: string }> = {
  regular: { name: "Regular", note: "most years" },
  irregular: { name: "Irregular", note: "some years" },
  vagrant: { name: "Rare visitor", note: "one or two years" },
  historical: { name: "Not seen lately", note: "earlier years only" },
  uncertain: { name: "Not sure", note: "too few trips to tell" },
};

export const stateOf = (district: string) => district.split("-").slice(0, 2).join("-");

/** The bird's districts in a state, or all of them. */
export const districtsFor = (places: BirdPlaces, state: string): DistrictRow[] =>
  state ? places.districts.filter((d) => stateOf(d[0]) === state) : places.districts;

/** The states worth listing as best: where it turns up most or some years, if there are any. */
export function bestStates(states: StateRow[]): StateRow[] {
  const good = states.filter((s) => s.occurrence === "regular" || s.occurrence === "irregular");
  return good.length ? good : states;
}

/** Why a place has no prediction, as a short heading and a line under it. */
export function noPrediction(p: {
  kind: "state" | "district";
  /** eBird hides the bird there. */
  hidden: boolean;
  /** The district has too few bird trips to say anything. */
  thin: boolean;
  /** Reported in or right beside the district; null when not known. */
  seenNear: boolean | null;
  years: [number, number] | null;
}): { title: string; note: string } {
  const oops = "Oops! Not enough data to predict";
  const none = "No sighting history here";
  if (p.hidden)
    return { title: "Kept hidden here", note: "eBird hides its sightings here, to protect it." };
  if (p.kind === "state") return { title: none, note: "Not recorded in this state since 2000." };
  if (p.thin) return { title: oops, note: "Too few bird trips have been logged in this district." };
  if (p.seenNear === null) return { title: oops, note: "Not regularly seen in this district." };
  if (p.seenNear)
    return {
      title: oops,
      note: "It has been seen in or near this district, but too rarely to say.",
    };
  const when = p.years ? ` from ${p.years[0]} to ${p.years[1]}` : "";
  return { title: none, note: `No bird trip reported it in this district${when}.` };
}

const plain = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();

/** The places whose name has the words searched for; those starting with them first. */
export function findPlaces<T extends { name: string }>(all: T[], search: string): T[] {
  const want = plain(search.trim());
  const starts = (p: T) => Number(plain(p.name).startsWith(want));
  return all
    .filter((p) => plain(p.name).includes(want))
    .sort((a, b) => starts(b) - starts(a) || a.name.localeCompare(b.name));
}
