/**
 * How well a district is birded, by season, from the monthly outings in its published calendar
 * (the pipeline's coverage table isn't in the district files). Same rule and thresholds as
 * shared/src/coverage.ts. A month under DM_RULES.minMonthLists outings has no count, so it adds
 * nothing here: totals are "at least", and an undecided band falls to the lower one.
 */
import {
  COVERAGE_SEASONS,
  type CoverageBand,
  type CoverageSeason,
  coverageBand,
  type DmDistrictFile,
} from "@parava/shared";

export interface DistrictCoverage {
  season: CoverageSeason;
  label: string;
  /** Outings over the window, in the months that have a count. */
  outings: number;
  /** Months of the season with too few outings to have a count. */
  uncounted: number;
  /** Never 'none': without a count, no outings and a few can't be told apart. */
  band: Exclude<CoverageBand, "none">;
}

export function districtCoverage(d: Pick<DmDistrictFile, "years" | "months">): DistrictCoverage[] {
  const nYears = d.years[1] - d.years[0] + 1;
  return COVERAGE_SEASONS.map(({ season, label, months }) => {
    const lists = months.map((m) => d.months[m - 1]?.nLists ?? null);
    const outings = lists.reduce<number>((sum, n) => sum + (n ?? 0), 0);
    const band = coverageBand(outings / (months.length * nYears));
    return {
      season,
      label,
      outings,
      uncounted: lists.filter((n) => n === null).length,
      band: band === "none" ? "thin" : band,
    };
  });
}
