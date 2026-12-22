/**
 * eBird data plan features (docs/Parava — eBird data plan.md): the status every feature gives
 * every species, and the shape of the published bundles the site reads.
 */

/**
 * What a feature could say about a species:
 *   ok              passed the thresholds: full result
 *   limited         passed only at a coarse level (state, not district): result, "limited data"
 *   too_few         below the thresholds: "not enough sightings yet", with the record count
 *   not_applicable  the feature doesn't fit the species: something suitable instead
 */
export type FeatureStatus = "ok" | "limited" | "too_few" | "not_applicable";

export const FEATURE_STATUSES: readonly FeatureStatus[] = [
  "ok",
  "limited",
  "too_few",
  "not_applicable",
];

/** Statuses that come with a result in the feature's table; the others have none. */
export const RESULT_STATUSES: readonly FeatureStatus[] = ["ok", "limited"];

export const hasResult = (s: FeatureStatus): boolean => RESULT_STATUSES.includes(s);

/** On every published file: which release and models made it. */
export interface EbdStamp {
  /** 'ebird-ebd-relOct-2026' */
  release: string;
  /** ISO time the files were written. */
  builtAt: string;
  /** Registry name → model version, for every step that fed the files. */
  models: Record<string, string>;
}

/** species_profile as published: how much eBird data the species has. */
export interface EbdProfile {
  dataTier: "A" | "B" | "C" | "none";
  /** SoIB migratory status, e.g. 'resident', 'winter-migrant'. */
  movement: string | null;
  /** Approved species-on-checklist records since 2000. */
  nRecords: number;
  firstYear: number | null;
  lastYear: number | null;
  nStates: number;
}

/** One feature's answer for one species. */
export interface EbdFeatureResult {
  status: FeatureStatus;
  reason: string | null;
  modelVersion: string;
  /** The feature's own result shape, present for ok and limited. */
  result?: unknown;
}

/** species/<slug>.json under the published eBird folder (site/public/data/ebd/). */
export interface EbdSpeciesBundle {
  stamp: EbdStamp;
  taxonId: string;
  slug: string;
  profile: EbdProfile;
  /** Registry name → result, for every species-level feature. */
  features: Record<string, EbdFeatureResult>;
}

/** index.json under the published eBird folder. */
export interface EbdPublishIndex {
  stamp: EbdStamp;
  /** Species-level features, in registry order. */
  features: string[];
  species: { slug: string; taxonId: string; dataTier: EbdProfile["dataTier"] }[];
}
