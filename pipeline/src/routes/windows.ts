/**
 * The window around the population of a species that reaches India: hand-drawn for the
 * species in content/flyways/routes.json, otherwise a broad default for its kind of migrant.
 * Data outside the window is left out, so populations elsewhere (Europe-Africa, East Asia,
 * the Americas) don't pull a route's centre. Used by routes:build (GBIF) and paths:build
 * (eBird Status & Trends).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { BBox, MigrantKind } from "@parava/shared";

export interface RouteSpec {
  code: string;
  population: string;
  window: BBox;
  gbifName?: string;
}

/**
 * Windows for species without a hand-drawn one. Migrants: the Central Asian Flyway, from
 * Arabia to Myanmar and from the Indian Ocean to Siberia, leaving out Europe–Africa and
 * East Asian birds. Movers within India: South Asia.
 */
export const DEFAULT_WINDOW: Record<MigrantKind, { population: string; window: BBox }> = {
  winter: { population: "Central Asian Flyway", window: [40, -15, 110, 75] },
  summer: { population: "Central Asian Flyway", window: [40, -15, 110, 75] },
  passage: { population: "Central Asian Flyway", window: [40, -15, 110, 75] },
  within: { population: "South Asia", window: [60, 0, 100, 38] },
};

export interface RoutesFile {
  species: RouteSpec[];
  /** GBIF names for species on the default window. */
  gbifNames?: Record<string, string>;
}

export function readRoutesFile(): RoutesFile {
  const repo = new URL("../../..", import.meta.url).pathname;
  return JSON.parse(
    readFileSync(join(repo, "content", "flyways", "routes.json"), "utf8"),
  ) as RoutesFile;
}
