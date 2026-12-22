/**
 * Rules for reading the eBird Basic Dataset, shared by the pipeline (which applies them in SQL)
 * and the site (which explains them). See docs/Parava — eBird data plan.md.
 */

/** How much eBird data there is in a year: features set their thresholds with this in mind. */
export type EbdEra = "sparse" | "growing" | "dense";

/** Each era and its first year, oldest first. Years before the first era count as its own. */
export const EBD_ERAS: readonly { era: EbdEra; from: number }[] = [
  { era: "sparse", from: 2000 }, // 2K-21K checklists a year
  { era: "growing", from: 2014 }, // 45K-280K
  { era: "dense", from: 2020 }, // 340K-820K
];

export function ebdEra(year: number): EbdEra {
  let era: EbdEra = EBD_ERAS[0]?.era ?? "sparse";
  for (const e of EBD_ERAS) if (year >= e.from) era = e.era;
  return era;
}

/**
 * Which checklists can give a reporting rate (the share of outings that report a bird):
 * complete, so a bird not on it wasn't seen; a travelling, stationary or area count, short
 * and small enough to pin the bird to a 25 km cell and a week; and with a position.
 * Incidental and historical lists count towards presence only.
 */
export const RATE_RULE = {
  /** Matched against the protocol name in lower case, as eBird has named them over the years. */
  protocols: ["travel", "stationary", "area"],
  /** A missing duration or distance passes (a stationary count has no distance). */
  maxMinutes: 300,
  maxKm: 10,
} as const;

/** How much eBird data a species has: A, B, C, or none (no record since 2000). */
export type EbdTier = "A" | "B" | "C" | "none";

/**
 * The least species-on-checklist records (approved, since 2000) for each tier, highest first.
 * Features read the tier from species_profile to decide what they can produce.
 */
export const EBD_TIERS: readonly { tier: Exclude<EbdTier, "none">; min: number }[] = [
  { tier: "A", min: 1000 },
  { tier: "B", min: 100 },
  { tier: "C", min: 1 },
];

export function ebdTier(records: number): EbdTier {
  for (const t of EBD_TIERS) if (records >= t.min) return t.tier;
  return "none";
}

/**
 * Breeding codes that are not breeding evidence: 'F' (flyover) is eBird's "observed" category.
 * Every other code (possible, probable, confirmed) counts as breeding evidence.
 */
export const EBD_NOT_BREEDING_CODES: readonly string[] = ["F"];
