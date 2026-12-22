/**
 * Arrival and departure for the "When" side of the species page: a bird's usual weeks in India
 * and in each state (phenology), and whether it now comes earlier or later (arrival_shift).
 * Cut down from the species' published bundle at build time. Pure, so it can be unit-tested.
 */
import {
  type ArrivalShiftResult,
  hasResult,
  NATIONAL_SCOPE,
  type PhenologyConfidence,
  type PhenologyResult,
  type PhenologySeason,
} from "@parava/shared";

export interface ArrivalPlace {
  /** One season, or two; empty when the bird is reported there all year. */
  seasons: PhenologySeason[];
  /** How far the main season's arrival and departure usually differ from year to year, in days. */
  arriveDays: number | null;
  departDays: number | null;
  confidence: PhenologyConfidence;
  /** Whether arrival is changing, in words; null when there are too few years to tell. */
  shift: string | null;
}

/** Place code ("IN" for all of India, or a state) → its arrival. */
export type Arrivals = Record<string, ArrivalPlace>;

interface Feature {
  status: Parameters<typeof hasResult>[0];
  result?: unknown;
}

function resultOf<T>(f: Feature | undefined): T | null {
  return f && hasResult(f.status) && f.result ? (f.result as T) : null;
}

/**
 * For each month, whether the bird is in season: at least two of its four weeks fall between an
 * arrival and the departure after it (a season can run across the year end).
 */
export function seasonMonths(seasons: PhenologySeason[]): boolean[] {
  const inSeason = (week: number) =>
    seasons.some((s) => (week - s.arriveWeek + 48) % 48 <= (s.departWeek - s.arriveWeek + 48) % 48);
  return Array.from(
    { length: 12 },
    (_, m) => [1, 2, 3, 4].filter((q) => inSeason(m * 4 + q)).length >= 2,
  );
}

/** The bird's arrival in India and each state; null when nowhere has one. */
export function arrivalsOf(features: Record<string, Feature> | undefined): Arrivals | null {
  const phenology = resultOf<PhenologyResult>(features?.phenology);
  if (!phenology) return null;
  // Only trends with enough years, for the main season
  const trends = (resultOf<ArrivalShiftResult>(features?.arrival_shift)?.regions ?? []).filter(
    (r) => r.kind === "state" && r.status === "ok" && r.season === "main",
  );

  const shiftIn = (scope: string): string | null => {
    if (scope === NATIONAL_SCOPE) {
      // India as a whole has no trend of its own, so count the states
      const parts = (["earlier", "later"] as const).flatMap((d) => {
        const n = trends.filter((r) => r.direction === d).length;
        return n ? [`${d} in ${n}`] : [];
      });
      return parts.length
        ? `${parts.join(", ").replace(/^./, (c) => c.toUpperCase())} of ${trends.length} ${trends.length === 1 ? "state" : "states"} measured`
        : trends.length
          ? "No clear change"
          : null;
    }
    const t = trends.find((r) => r.scope === scope);
    if (!t) return null;
    if (t.direction === "no_clear_change") return "No clear change";
    return `About ${Math.abs(Math.round(t.daysPerDecade))} days ${t.direction} each decade`;
  };

  const out: Arrivals = {};
  for (const r of phenology.regions) {
    if (r.kind !== "national" && r.kind !== "state") continue;
    const { arriveWeek, departWeek, peakWeek } = r;
    const seasons =
      arriveWeek === null || departWeek === null
        ? []
        : [{ arriveWeek, peakWeek, departWeek }, ...(r.second ? [r.second] : [])];
    out[r.scope] = {
      seasons,
      arriveDays: r.arriveSdDays,
      departDays: r.departSdDays,
      confidence: r.confidence,
      shift: seasons.length > 0 || r.scope === NATIONAL_SCOPE ? shiftIn(r.scope) : null,
    };
  }
  return Object.keys(out).length ? out : null;
}
