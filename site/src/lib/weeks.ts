/** Birding weeks (week48: four a month, shared/src/week.ts) as dates in words. */

export const MONTHS = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");

const month = (w: number) => Math.floor((w - 1) / 4);
const firstDay = (w: number) => 7 * ((w - 1) % 4) + 1;
function lastDay(w: number): number {
  const m = month(w);
  const q = (w - 1) % 4;
  return q < 3 ? 7 * q + 7 : m === 1 ? 28 : [3, 5, 8, 10].includes(m) ? 30 : 31;
}

/** A run of weeks as dates: 40 → "22–31 Oct"; 38 to 41 → "8 Oct–7 Nov". */
export function weekDates(from: number, to: number = from): string {
  return month(from) === month(to)
    ? `${firstDay(from)}–${lastDay(to)} ${MONTHS[month(to)]}`
    : `${firstDay(from)} ${MONTHS[month(from)]}–${lastDay(to)} ${MONTHS[month(to)]}`;
}

/** Weeks in order, joined into runs of consecutive ones: [4, 5, 6, 9] → [[4, 6], [9, 9]]. */
export function weekRuns(weeks: number[]): [number, number][] {
  const runs: [number, number][] = [];
  for (const w of weeks) {
    const last = runs.at(-1);
    if (last && last[1] === w - 1) last[1] = w;
    else runs.push([w, w]);
  }
  return runs;
}
