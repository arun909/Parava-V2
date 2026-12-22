/** The sums and words behind the species page's fact tiles (SpeciesGlance.astro). */
import { MONTHS } from "./weeks";

/** A day of the year (1-365) as a date: 265 → "22 Sep". */
export function dayWords(doy: number): string {
  const d = new Date(Date.UTC(2025, 0, doy));
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
}

/** Kilometres in a degree of latitude. */
const KM_PER_DEGREE = 111;

/** How far apart two latitudes are, to the nearest 50 km: 22.6 → 32 is "1,050 km north". */
export function northWords(from: number, to: number): string {
  const km = Math.round((Math.abs(to - from) * KM_PER_DEGREE) / 50) * 50;
  return `${km.toLocaleString("en-IN")} km ${to > from ? "north" : "south"}`;
}
