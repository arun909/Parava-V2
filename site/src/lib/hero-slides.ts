/**
 * Numbers for the hero's map slides (index.astro). Pure functions, so they can be unit-tested;
 * hero-map-data.ts does the file reading.
 *
 * eBird's recent feed gives the latest report of each species in each district, so the honest
 * measures are per district: which visiting migrants a district reported, and how many districts
 * reported a species. Counts per hotspot would be incomplete and are not used. Reports are placed
 * in districts by where they are, so the counts match the district shapes on the map.
 */
import { daysAgo, type RecentFile } from "@parava/shared";

/**
 * A visitor: a species that comes to India for a season or passes through. Leaves out residents
 * with a migratory part ("resident-and-winter-migrant"), whose reports say little about migration.
 */
export function isVisitor(status: string | null | undefined): boolean {
  return (
    !!status && /^(winter|summer|passage)-migrant/.test(status) && !status.includes("extirpated")
  );
}

export interface VisitorTally {
  /** district code → visiting species reported there in the window */
  byDistrict: Map<string, Set<string>>;
  /** species code → districts that reported it in the window */
  bySpecies: Map<string, Set<string>>;
}

/**
 * Visiting migrants reported in the last `days` days of each file (counted back from its fetch).
 * `districtOf` places a report by its place's latitude and longitude; null leaves it out.
 */
export function tallyVisitors(
  files: RecentFile[],
  statusOf: (code: string) => string | null | undefined,
  days: number,
  districtOf: (lat: number, lon: number) => string | null,
): VisitorTally {
  const byDistrict = new Map<string, Set<string>>();
  const bySpecies = new Map<string, Set<string>>();
  const add = (m: Map<string, Set<string>>, k: string, v: string) => {
    const s = m.get(k) ?? new Set<string>();
    s.add(v);
    m.set(k, s);
  };
  for (const file of files) {
    const now = new Date(file.fetchedAt);
    // Places repeat across rows: find each one's district once.
    const placed = new Map<number, string | null>();
    for (const [code, i, at] of file.rows) {
      if (daysAgo(at, now) >= days || !isVisitor(statusOf(code))) continue;
      const loc = file.locs[i];
      if (!loc) continue;
      if (!placed.has(i)) placed.set(i, districtOf(loc[2], loc[3]));
      const district = placed.get(i);
      if (!district) continue;
      add(byDistrict, district, code);
      add(bySpecies, code, district);
    }
  }
  return { byDistrict, bySpecies };
}

/** Keys of a tally, the biggest set first; ties by key so the order is stable. */
export function ranked(m: Map<string, Set<string>>): [string, number][] {
  return [...m]
    .map(([k, s]) => [k, s.size] as [string, number])
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
}

/** Shade steps for a district's number of visiting species: 0 for none, then 1–4. */
export const LEVEL_STEPS = [1, 10, 25, 45];
export const levelOf = (n: number): number => LEVEL_STEPS.filter((s) => n >= s).length;

/** True when [lon, lat] lies inside a ring of [lon, lat] points (even–odd rule). */
export function inRing(ring: [number, number][], lon: number, lat: number): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
