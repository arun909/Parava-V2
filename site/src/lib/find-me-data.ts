/**
 * What the species page's "Can you find me?" says about a bird: each month's share of outings
 * reporting it, and short facts. The facts are the best month, its weight against a sparrow's
 * (AVONET), two of its stay in India, biggest flock and states, and whether it is growing or
 * falling in number. Birds with too few reports for monthly odds (shares null) get their wing and
 * family too, and the page lists their facts under "Who I am". What isn't known is left out.
 * The growing-or-falling facts are from State of India's Birds: pipeline/sources.json says to
 * publish nothing from it until its licence is confirmed. SHOW_TRENDS turns them off.
 */
import {
  type GatheringResult,
  hasResult,
  type PhenologyResult,
  type SpeciesDetail,
  type StateSpeciesResult,
} from "@parava/shared";
import { ebdBundle, indiaStates, speciesDetail, whereWhenEffort, whereWhenFile } from "./data";
import {
  bestMonth,
  MIN_REPORTS,
  monthShares,
  statesWords,
  stayWords,
  trendWords,
  weightWords,
  wingWords,
} from "./find-me";

const SHOW_TRENDS: boolean = true;

type Row = [label: string, text: string | false | null | undefined];
const known = (rows: Row[]) => rows.filter((r): r is [string, string] => !!r[1]);

export function findMe(sp: SpeciesDetail): {
  shares: (number | null)[] | null;
  facts: [label: string, text: string][];
} {
  const features = ebdBundle(sp.slug)?.features;

  // A bird eBird hides in some places or weeks has its own count of outings that could show it
  const seen = features?.wherewhen?.status === "ok" ? whereWhenFile(sp.slug) : null;
  const effort = seen?.effort ?? whereWhenEffort();
  const shares =
    seen && effort && seen.total >= MIN_REPORTS ? monthShares(seen.weeks, effort.weeks) : null;

  const { massG, wingMm } = sp.morphology;
  const sparrowG = speciesDetail("houspa").morphology.massG;
  /** A feature's result, when there was enough data for one. */
  function result<T>(key: string): T | null {
    const f = features?.[key];
    return f && hasResult(f.status) && f.result ? (f.result as T) : null;
  }
  const stay = result<PhenologyResult>("phenology")?.regions.find((r) => r.kind === "national");
  const flock = result<GatheringResult>("gathering")?.largest[0]?.count;
  const regular = (result<StateSpeciesResult>("state_species")?.states ?? [])
    .filter((s) => s.occurrence === "regular")
    .map((s) => indiaStates().find((x) => x.code === s.state)?.name ?? s.state);

  const soib = SHOW_TRENDS ? sp.assessments.find((a) => a.scope === "IN") : undefined;
  const trend = soib && trendWords(soib.longTerm.status, soib.current.status);

  const facts = known([
    ["Best month", shares && bestMonth(shares)],
    // How big a bird to look for; the rest of the page doesn't say
    ["My weight", massG && sparrowG ? weightWords(massG, sparrowG) : null],
    // The two most telling of these that the bird has
    ...known([
      ["Mostly in India", stay && stayWords(stay.arriveWeek, stay.departWeek)],
      ["Biggest flock seen", flock && `${flock.toLocaleString("en-IN")} birds`],
      ["Found in", statesWords(regular, indiaStates().length)],
    ] as Row[]).slice(0, 2),
    ["Our population", trend],
    // Without the ring there is little else to say about it
    ["My wing", !shares && wingMm ? wingWords(wingMm) : null],
    ["My family", !shares && sp.familyEn],
  ] as Row[]);
  return { shares, facts };
}
