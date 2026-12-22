/** Twelve flags, January first: the months that seasons (weeks 1–48, four a month) touch. */
export function seasonMonths(seasons: { arriveWeek: number; departWeek: number }[]): boolean[] {
  const months = Array<boolean>(12).fill(false);
  for (const { arriveWeek, departWeek } of seasons) {
    const weeks = ((departWeek - arriveWeek + 48) % 48) + 1;
    for (let i = 0; i < weeks; i++) months[Math.floor(((arriveWeek - 1 + i) % 48) / 4)] = true;
  }
  return months;
}

/** A month's full name, from 0 for January. */
export const monthName = (m: number): string =>
  new Date(2000, m, 1).toLocaleString("en", { month: "long" });
