/**
 * The birds of the district, state or country shown on the Districts page, and their filters
 * (islands/DistrictBirds.svelte). Pure helpers: district calendars pooled for a state or India,
 * a calendar joined to the species cards, then filtered.
 */
import type { DmDistrictFile, DmDistrictSpecies } from "@parava/shared";
import type { CardRow } from "./species-filter";

export interface DistrictBird extends CardRow {
  /** How it lives in this place. */
  local: DmDistrictSpecies["local"];
  /** Share of outings it was on, by month, January first; null when not known. */
  share: (number | null)[];
}

export interface DistrictFilter {
  local: DmDistrictSpecies["local"] | null;
  /** 1 to 12, or 0 for any month. */
  month: number;
  endemic: boolean;
  threatened: boolean;
}

/** Everything shows until a filter is turned on. */
export const ALL_BIRDS: DistrictFilter = {
  local: null,
  month: 0,
  endemic: false,
  threatened: false,
};

/** The place's species as cards, in the calendar's order (most often reported first). */
export function districtBirds(species: BirdCalendar["species"], cards: CardRow[]): DistrictBird[] {
  const card = new Map(cards.map((c) => [c.id, c]));
  return species.flatMap((s) => {
    const c = card.get(s.taxonId);
    return c ? [{ ...c, local: s.local, share: s.share }] : [];
  });
}

/** The birds that pass every filter; with a month, those reported in it, most often first. */
export function filterBirds(birds: DistrictBird[], f: DistrictFilter): DistrictBird[] {
  const inMonth = (b: DistrictBird) => b.share[f.month - 1] ?? 0;
  const out = birds.filter(
    (b) =>
      (!f.local || b.local === f.local) &&
      (!f.endemic || b.e) &&
      (!f.threatened || b.th) &&
      (!f.month || inMonth(b) > 0),
  );
  return f.month ? out.sort((a, b) => inMonth(b) - inMonth(a)) : out;
}

/** What the page reads of a calendar: a district's file has it, and poolDistricts makes it. */
export interface BirdCalendar {
  /** Outings by month; null when too few to count. */
  months: { month: number; nLists: number | null }[];
  species: Pick<DmDistrictSpecies, "taxonId" | "local" | "share">[];
}

/**
 * Several districts as one place: every bird on any of their calendars. Its share in a month is
 * over all their outings that month, with a district it isn't listed in counting as none; a
 * district that can't tell (not counted, or hidden by eBird) is left out. It is a resident when
 * it is one in at least half of the districts that list it. Highest peak share first.
 */
export function poolDistricts(files: Pick<DmDistrictFile, "months" | "species">[]): BirdCalendar {
  const total = Array<number>(12).fill(0);
  const birds = new Map<
    string,
    { resident: number; n: number; hits: number[]; unknown: number[] }
  >();
  for (const f of files) {
    const lists = Array<number>(12).fill(0);
    for (const m of f.months) lists[m.month - 1] = m.nLists ?? 0;
    lists.forEach((n, i) => {
      total[i] = (total[i] as number) + n;
    });
    for (const s of f.species) {
      let b = birds.get(s.taxonId);
      if (!b) {
        b = { resident: 0, n: 0, hits: Array(12).fill(0), unknown: Array(12).fill(0) };
        birds.set(s.taxonId, b);
      }
      b.n++;
      if (s.local === "resident") b.resident++;
      for (let i = 0; i < 12; i++) {
        const share = s.share[i] ?? null;
        const n = lists[i] as number;
        if (share === null) b.unknown[i] = (b.unknown[i] as number) + n;
        else b.hits[i] = (b.hits[i] as number) + share * n;
      }
    }
  }
  const species = [...birds].map(([taxonId, b]) => ({
    taxonId,
    local: b.resident * 2 >= b.n ? ("resident" as const) : ("visitor" as const),
    share: total.map((n, i) => {
      const known = n - (b.unknown[i] as number);
      return known > 0 ? Number(((b.hits[i] as number) / known).toPrecision(3)) : null;
    }),
  }));
  const peak = new Map(species.map((s) => [s.taxonId, Math.max(...s.share.map((x) => x ?? 0))]));
  species.sort((a, b) => (peak.get(b.taxonId) ?? 0) - (peak.get(a.taxonId) ?? 0));
  return { months: total.map((n, i) => ({ month: i + 1, nLists: n || null })), species };
}
