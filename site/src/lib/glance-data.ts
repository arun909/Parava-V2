/**
 * The fact tiles under the cards on the species page: when a migrant arrives, and how far its
 * summer and winter homes are apart, all from the eBird Basic Dataset. Nothing here is from
 * State of India's Birds. What isn't known well enough is left out; most birds have no tiles.
 */
import {
  hasResult,
  type PhenologyResult,
  type RangeSeasonResult,
  type SpeciesDetail,
} from "@parava/shared";
import { ebdBundle } from "./data";
import { dayWords, northWords } from "./glance";

export interface Tile {
  label: string;
  value: string;
  detail: string;
  /** The tab with more about it (SpeciesEbd.astro). */
  tab: "arrival" | "homes";
}

/** Degrees of latitude between the two homes worth a tile (about 220 km). */
const MIN_MOVE = 2;

export function glance(sp: SpeciesDetail): Tile[] {
  const features = ebdBundle(sp.slug)?.features;
  function result<T>(key: string): T | null {
    const f = features?.[key];
    return f && hasResult(f.status) && f.result ? (f.result as T) : null;
  }
  const tiles: Tile[] = [];

  const stay = result<PhenologyResult>("phenology")?.regions.find((r) => r.kind === "national");
  // With birds here all year, the date is when numbers rise, not when the bird arrives
  if (
    stay?.status === "ok" &&
    stay.arriveDoy !== null &&
    stay.arriveSdDays !== null &&
    !stay.flags.includes("year_round_base")
  ) {
    const days = Math.max(1, Math.round(stay.arriveSdDays));
    tiles.push({
      label: "I arrive around",
      value: dayWords(stay.arriveDoy),
      detail: `give or take ${days} ${days === 1 ? "day" : "days"} from year to year`,
      tab: "arrival",
    });
  }

  const homes = result<RangeSeasonResult>("range_season");
  const [winter, summer] = [homes?.winter.lat ?? null, homes?.summer.lat ?? null];
  if (
    homes?.distinct &&
    winter !== null &&
    summer !== null &&
    Math.abs(summer - winter) >= MIN_MOVE
  ) {
    tiles.push({
      label: "In summer I'm seen",
      value: northWords(winter, summer),
      detail: "of where I'm seen in winter, on average",
      tab: "homes",
    });
  }

  return tiles;
}
