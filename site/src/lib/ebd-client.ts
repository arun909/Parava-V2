/**
 * eBird files in the browser, each fetched once: a species' bundle for the islands in
 * SpeciesEbd.astro, and a place's bird calendar and the species cards for the Districts page.
 */
import type { BirdingTimesFile, EbdSpeciesBundle } from "@parava/shared";
import type { BirdCalendar } from "./district-birds";
import type { CardRow } from "./species-filter";

const base = (import.meta.env.PUBLIC_DATA_URL || "/data").replace(/\/$/, "");
const bundles = new Map<string, Promise<EbdSpeciesBundle | null>>();

export function loadEbd(slug: string): Promise<EbdSpeciesBundle | null> {
  let b = bundles.get(slug);
  if (!b) {
    b = fetch(`${base}/ebd/species/${slug}.json`)
      .then((r) => (r.ok ? (r.json() as Promise<EbdSpeciesBundle>) : null))
      .catch(() => null);
    bundles.set(slug, b);
    // A failed load can be tried again
    b.then((v) => v ?? bundles.delete(slug));
  }
  return b;
}

const files = new Map<string, Promise<unknown>>();

/** A JSON file, or null when it can't load (then the next call tries again). */
function loadOnce<T>(url: string): Promise<T | null> {
  let f = files.get(url) as Promise<T | null> | undefined;
  if (!f) {
    f = fetch(url)
      .then((r) => (r.ok ? (r.json() as Promise<T>) : null))
      .catch(() => null);
    files.set(url, f);
    f.then((v) => v ?? files.delete(url));
  }
  return f;
}
/** The bird calendar of a district (IN-KL-WA), a state (IN-KL) or India (IN). */
export const loadCalendar = (code: string): Promise<BirdCalendar | null> =>
  loadOnce(
    code.split("-").length > 2
      ? `${base}/ebd/districts/${code}.json`
      : `/districts/birds/${code}.json`,
  );
export const loadCards = (): Promise<CardRow[] | null> => loadOnce("/species/cards.json");
/** When birding is best in each place (bun run db:export-times). */
export const loadTimes = (): Promise<BirdingTimesFile | null> =>
  loadOnce(`${base}/birding-times.json`);
