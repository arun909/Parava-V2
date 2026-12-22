/**
 * "Two grounds and the route" on a picked bird's card on the Migration page
 * (islands/MigrationMap.svelte): where it breeds, where it winters and how it travels between
 * them, with dates. From eBird Status & Trends (the whole range, PathFile) when the bird is
 * modelled; otherwise from its winter and summer sightings in India (range_season), which says
 * nothing about places outside India. Pure functions.
 */
import {
  cellBox,
  distanceKm,
  inSeason,
  meanPoint,
  type PathFile,
  type PathRange,
  type PathSeasonName,
  type RangeSeasonPlace,
  type RangeSeasonResult,
  seasonDates,
  sharePct,
} from "@parava/shared";

/** What can be switched on and off on the map. */
export type HomePart = "breeding" | "nonbreeding" | "resident" | "route";

export interface HomeRow {
  part: HomePart;
  name: string;
  /** Its dates, or the distance for the route; null when not known. */
  when: string | null;
  notes: string[];
}

export interface Homes {
  /** The whole range from eBird's model, or sightings in India only. */
  source: "model" | "sightings";
  rows: HomeRow[];
  ranges: PathRange[];
  /** Why there is no route; null when there is one. */
  noRoute: string | null;
  /** How alike its winter and summer places in India are; null when not known. */
  overlap: string | null;
}

const NAME = { breeding: "Breeding ground", nonbreeding: "Winter ground", resident: "All year" };

const trips = (n: number) => `${n.toLocaleString("en-IN")} bird ${n === 1 ? "trip" : "trips"}`;
const breedingNote = (r: RangeSeasonResult | null) =>
  r?.summer.nBreeding ? [`Signs of breeding in India on ${trips(r.summer.nBreeding)}`] : [];

/** India's part of the world's birds in a season, in words; none when the file doesn't say. */
function indiaNote(file: PathFile, season: PathSeasonName): string[] {
  if (!file.india.length) return [];
  const share = file.india.find((s) => s.season === season)?.share ?? 0;
  return [
    share < 0.005
      ? "Hardly any are in India then"
      : `${sharePct(share)} of the world's birds are in India then`,
  ];
}

/** About how far apart the two grounds are, along the weekly path, in km. */
export function groundsApart(file: Pick<PathFile, "weeks" | "seasons">): number | null {
  const centre = (name: PathSeasonName) => {
    const s = file.seasons.find((x) => x.season === name && x.pass);
    return s ? meanPoint(file.weeks.filter(([w]) => inSeason(w, s))) : null;
  };
  const [b, n] = [centre("breeding"), centre("nonbreeding")];
  return b && n ? distanceKm(b[0], b[1], n[0], n[1]) : null;
}

function overlapWords(r: RangeSeasonResult | null): string | null {
  if (!r) return null;
  const alike = r.distinct
    ? "mostly different"
    : r.overlap < 0.8
      ? "partly the same"
      : "much the same";
  return `In India, its winter and summer places are ${alike} (${sharePct(r.overlap)} overlap).`;
}

/** Squares where it was reported, or showed signs of breeding. */
const squares = (places: RangeSeasonPlace[]): PathRange["coords"] =>
  places
    .filter(([, , hits, breeding]) => hits > 0 || breeding > 0)
    .map(([cell]) => {
      const [w, s, e, n] = cellBox(cell);
      return [
        [
          [w, s],
          [e, s],
          [e, n],
          [w, n],
          [w, s],
        ],
      ];
    });

/** The bird's grounds and route; null when neither source has any. */
export function homesOf(
  file: PathFile | null,
  sightings: RangeSeasonResult | null,
  noPath: string | null,
): Homes | null {
  const overlap = overlapWords(sightings);
  const parts = ["breeding", "nonbreeding", "resident"] as const;
  const ranges = parts.flatMap((p) => file?.ranges.filter((r) => r.season === p) ?? []);
  if (file && ranges.length) {
    const passed = (name: PathSeasonName) => file.seasons.find((s) => s.season === name && s.pass);
    const rows = ranges.map((r): HomeRow => {
      const part = r.season as "breeding" | "nonbreeding" | "resident";
      const s = passed(part);
      return {
        part,
        name: NAME[part],
        when: part === "resident" ? null : s ? seasonDates(s) : null,
        notes: [...indiaNote(file, part), ...(part === "breeding" ? breedingNote(sightings) : [])],
      };
    });
    if (file.trust.ok) {
      const km = groundsApart(file);
      const spring = passed("prebreeding_migration");
      const autumn = passed("postbreeding_migration");
      rows.push({
        part: "route",
        name: "Route",
        when: km ? `About ${(Math.round(km / 100) * 100).toLocaleString("en-IN")} km` : null,
        notes: [
          ...(spring ? [`To breed: ${seasonDates(spring)}`] : []),
          ...(autumn ? [`Back for winter: ${seasonDates(autumn)}`] : []),
          "The average of all the birds, not one bird's flight",
        ],
      });
    }
    return {
      source: "model",
      rows,
      ranges,
      noRoute: file.trust.ok ? null : file.trust.reason,
      overlap,
    };
  }
  if (!sightings) return null;
  const row = (part: "breeding" | "nonbreeding"): HomeRow => {
    const summer = part === "breeding";
    const s = summer ? sightings.summer : sightings.winter;
    return {
      part,
      name: summer ? "Summer in India" : "Winter in India",
      when: summer ? "May – Aug" : "Dec – Feb",
      notes: [
        `Seen on ${sharePct(s.freq)} of bird trips`,
        ...(summer ? breedingNote(sightings) : []),
      ],
    };
  };
  return {
    source: "sightings",
    rows: [row("breeding"), row("nonbreeding")],
    ranges: [
      { season: "breeding", coords: squares(sightings.cells.summer) },
      { season: "nonbreeding", coords: squares(sightings.cells.winter) },
    ],
    noRoute: noPath,
    overlap,
  };
}

/** [[west, south], [east, north]] around some ranges; null when they are empty. */
export function rangesFrame(ranges: PathRange[]): [[number, number], [number, number]] | null {
  let [w, s, e, n] = [180, 90, -180, -90];
  for (const [x, y] of ranges.flatMap((r) => r.coords.flat(2)) as [number, number][]) {
    w = Math.min(w, x);
    e = Math.max(e, x);
    s = Math.min(s, y);
    n = Math.max(n, y);
  }
  return e < w
    ? null
    : [
        [w, s],
        [e, n],
      ];
}
