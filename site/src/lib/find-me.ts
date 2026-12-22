/** The sums behind the species page's "Can you find me?" widget (SpeciesFindMe.astro). */

export const MONTH_NAMES =
  "January February March April May June July August September October November December".split(
    " ",
  );

/** Fewer reports than this, split over twelve months, say more about luck than about the bird. */
export const MIN_REPORTS = 100;

/** Two significant figures, with Indian digit grouping: 1234 → 1,200; 17.9 → 18. */
const round2 = (n: number): string =>
  Number(n.toPrecision(2)).toLocaleString("en-IN", { maximumFractionDigits: 1 });

/**
 * Each month's share of outings reporting the bird, from 48 weekly counts of each (week.ts).
 * Null for a month with no outings that could show it (eBird hides the bird then).
 */
export function monthShares(reporting: number[], outings: number[]): (number | null)[] {
  const sum = (a: number[], m: number) =>
    a.slice(m * 4, m * 4 + 4).reduce((total, n) => total + n, 0);
  return MONTH_NAMES.map((_, m) => {
    const all = sum(outings, m);
    return all > 0 ? sum(reporting, m) / all : null;
  });
}

/** A share as odds: 0.083 → "1 in 12"; 0.7 → "7 in 10". */
export function odds(share: number): string {
  // Above 4 in 10, "1 in 1" and "1 in 2" would be too coarse
  if (share > 0.4) return `${Math.min(9, Math.round(share * 10))} in 10`;
  const n = 1 / share;
  return `1 in ${n < 10 ? Math.round(n) : round2(n)}`;
}

/** How easy the bird is to find, in a word and in birding trips. */
export function chance(share: number | null): { word: string; detail: string } {
  if (share === null) return { word: "Secret", detail: "hidden to protect me" };
  if (share <= 0) return { word: "Not seen", detail: "no one has met me" };
  const word =
    share >= 0.2 ? "Easy" : share >= 0.05 ? "Fair" : share >= 0.01 ? "Hard" : "Very hard";
  return { word, detail: `${odds(share)} bird trips` };
}

/** The month the bird is easiest to find; "Any month" when the year is nearly flat. */
export function bestMonth(shares: (number | null)[]): string | null {
  const known = shares.filter((s) => s !== null);
  const best = Math.max(0, ...known);
  if (best === 0) return null;
  if (known.length === 12 && best < 1.5 * Math.min(...known)) return "Any month";
  return MONTH_NAMES[shares.indexOf(best)] ?? null;
}

/** Body weight against a House Sparrow's, which most people in India know. */
export function weightWords(g: number, sparrowG: number): string {
  const own = g >= 995 ? `${round2(g / 1000)} kg` : `${round2(g)} g`;
  const n = g / sparrowG;
  if (n < 0.9) return `${own}, lighter than a sparrow`;
  if (n < 1.15) return `${own}, same as a sparrow`;
  if (n < 1.75) return `${own}, heavier than a sparrow`;
  return `${own}, same as ${round2(Math.round(n))} sparrows`;
}

/** 115.8 mm → "12 cm when folded" (AVONET measures it from the bend to the tip). */
export const wingWords = (mm: number): string => `${round2(mm / 10)} cm when folded`;

/** A birding week (week48, four a month) in plain words: 37 → "early Oct". */
function partOfMonth(week: number): string {
  const part = ["early", "mid", "mid", "late"][(week - 1) % 4];
  return `${part} ${MONTH_NAMES[Math.floor((week - 1) / 4)]?.slice(0, 3)}`;
}

/** When a migrant is mostly in India: "Early Oct to mid Mar". Null when either end is unknown. */
export function stayWords(arrive: number | null, depart: number | null): string | null {
  if (arrive === null || depart === null) return null;
  const text = `${partOfMonth(arrive)} to ${partOfMonth(depart)}`;
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** The states and union territories a bird is regular in: all, the only one by name, or a count. */
export function statesWords(names: string[], all: number): string | null {
  if (names.length === 0) return null;
  if (names.length === all) return "Every state";
  return names.length === 1 ? (names[0] ?? null) : `${names.length} states and UTs`;
}

/** State of India's Birds trend codes in plain words: the yearly change since 2015, and numbers
 * now against before 2000. */
const LATELY: Record<string, string> = {
  "rapid-decline": "▼ Going down fast",
  decline: "▼ Going down",
  stable: "● Staying the same",
  increase: "▲ Going up",
  "rapid-increase": "▲ Going up fast",
};
const SINCE_2000: Record<string, string> = {
  "rapid-decline": "▼ Much smaller than before 2000",
  decline: "▼ Smaller than before 2000",
  stable: "● Same as before 2000",
  increase: "▲ Bigger than before 2000",
  "rapid-increase": "▲ Much bigger than before 2000",
};

/** Whether the bird is growing or falling in number: lately if known, else over the long term. */
export const trendWords = (since: string | null, lately: string | null): string | null =>
  LATELY[lately ?? ""] ?? SINCE_2000[since ?? ""] ?? null;
