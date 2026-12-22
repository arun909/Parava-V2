/** The best months and hours for birding in a place, in words (islands/BirdingTimes.svelte). */

export const MONTH_NAMES =
  "January February March April May June July August September October November December".split(
    " ",
  );

type Values = (number | null)[];

/** The hours of daylight trips start in: 5 am to 6 pm. */
export const DAY_HOURS = Array.from({ length: 14 }, (_, i) => i + 5);

/** A month or hour is "best" from this much above the average, and "low" from this much below. */
const APART = 10;

/**
 * Each value as a whole percentage above (+) or below (-) the average of them all; all null when
 * fewer than `min` are known, too few for a fair average.
 */
export function vsAverage(values: Values, min = 6): Values {
  const known = values.filter((v) => v !== null);
  const mean = known.reduce((sum, v) => sum + v, 0) / known.length;
  if (known.length < min || !mean) return values.map(() => null);
  return values.map((v) => (v === null ? null : Math.round((100 * v) / mean) - 100));
}

export type Grade = "best" | "good" | "low";

/** vsAverage's values as grades; null where not known. */
export const grades = (diffs: Values): (Grade | null)[] =>
  diffs.map((v) => (v === null ? null : v >= APART ? "best" : v > -APART ? "good" : "low"));

/** Where the best ones are; none when they are all much the same. */
export const bestOf = (g: (Grade | null)[]): number[] =>
  g.flatMap((v, i) => (v === "best" ? [i] : []));

/** Neighbouring numbers as [first, last] runs. */
function runs(at: number[]): [number, number][] {
  const out: [number, number][] = [];
  for (const i of at) {
    const last = out.at(-1);
    if (last && last[1] === i - 1) last[1] = i;
    else out.push([i, i]);
  }
  return out;
}

/** "a", "a and b", "a, b and c". */
const list = (words: string[]): string =>
  words.length < 2 ? (words[0] ?? "") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;

/** "December, January and March" from months 0 to 11; three or more in a row are a range. */
export function monthWords(at: number[]): string {
  const r = runs(at);
  const first = r[0];
  const last = r.at(-1);
  // December runs on into January
  if (first && last && first !== last && first[0] === 0 && last[1] === 11) {
    r.pop();
    r[0] = [last[0] - 12, first[1]];
  }
  const name = (m: number) => MONTH_NAMES[(m + 12) % 12] as string;
  return list(
    r.flatMap(([a, b]) =>
      b - a > 1 ? [`${name(a)} to ${name(b)}`] : a === b ? [name(a)] : [name(a), name(b)],
    ),
  );
}

const clock = (h: number) => `${h % 12 || 12}`;
const half = (h: number) => (h < 12 ? "am" : "pm");

function partOfDay(from: number, to: number): string {
  if (to <= 9) return "Early morning";
  if (to <= 12) return "Morning";
  if (from >= 17) return "Evening";
  if (from >= 15) return "Late afternoon";
  return from >= 12 ? "Afternoon" : "Daytime";
}

/** [{ part: "Early morning", time: "6–9 am" }] from starting hours: each runs to the next. */
export const dayParts = (at: number[]): { part: string; time: string }[] =>
  runs(at).map(([from, last]) => {
    const to = last + 1;
    const am = half(from) === half(to) ? "" : ` ${half(from)}`;
    return { part: partOfDay(from, to), time: `${clock(from)}${am}–${clock(to)} ${half(to)}` };
  });
