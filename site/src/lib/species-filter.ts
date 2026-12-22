/**
 * Filters for the /species/ list: when a bird is in India (status), endemic, threatened
 * (IUCN) and State of India's Birds 2023 high priority. Shared by the build (cards.json and
 * the chip counts) and the page's script, so both agree on who matches.
 */

import type { SpeciesSummary } from "@parava/shared";

export type StatusTag = "resident" | "winter" | "summer" | "passage" | "within";

export const STATUS_TAGS: StatusTag[] = ["resident", "winter", "summer", "passage", "within"];

export const STATUS_TAG_LABEL: Record<StatusTag, string> = {
  resident: "Resident",
  winter: "Winter visitor",
  summer: "Summer visitor",
  passage: "Passage",
  within: "Moves within India",
};

/** IUCN categories counted as threatened. */
export const THREATENED_IUCN = ["CR", "EN", "VU"];

/**
 * The status tags of an India Checklist migratory status, such as
 * 'resident-and-winter-migrant' (resident and winter). A bird can have several. Local and
 * altitudinal movers stay in India all year, so they count as resident. Parts marked
 * extirpated and 'uncertain' give no tag.
 */
export function statusTags(status: string | null | undefined): StatusTag[] {
  if (!status) return [];
  const tags = new Set<StatusTag>();
  for (const part of status.split("-and-")) {
    if (part.includes("extirpated")) continue;
    if (/^(resident|local-migrant|altitudinal)/.test(part)) tags.add("resident");
    else if (part.startsWith("within-india")) tags.add("within");
    else if (part.includes("winter")) tags.add("winter");
    else if (part.includes("summer")) tags.add("summer");
    else if (part.startsWith("passage")) tags.add("passage");
  }
  return STATUS_TAGS.filter((t) => tags.has(t));
}

/** One species as the filter needs it: cards.json rows carry these fields. */
export interface FilterFacts {
  /** Status tags (statusTags). */
  k: StatusTag[];
  /** Endemic to India. */
  e: boolean;
  /** Threatened: IUCN CR, EN or VU. */
  th: boolean;
  /** SoIB 2023 high priority. */
  hp: boolean;
}

/** A species' filter facts, from its index row. */
export const filterFacts = (s: SpeciesSummary): FilterFacts => ({
  k: statusTags(s.migratoryStatus),
  e: s.endemicIndia === true,
  th: THREATENED_IUCN.includes(s.iucn ?? ""),
  hp: s.priority === "high",
});

/** One species card in cards.json: the filter facts plus what the card shows. */
export interface CardRow extends FilterFacts {
  /** Taxon id, as in the districts' calendars. */
  id: string;
  /** Slug. */
  s: string;
  /** English name. */
  n: string;
  /** Scientific name. */
  f: string;
  /** Status label for the card's tag line. */
  t: string | null;
  /** Photo: [url, width, height, credit], or null. */
  img: [string, number, number, string] | null;
}

export interface SpeciesFilter {
  status: StatusTag | null;
  endemic: boolean;
  threatened: boolean;
  priority: boolean;
}

export const NO_FILTER: SpeciesFilter = {
  status: null,
  endemic: false,
  threatened: false,
  priority: false,
};

export const isFiltering = (f: SpeciesFilter): boolean =>
  f.status !== null || f.endemic || f.threatened || f.priority;

/** True when a species passes every filter that is on. */
export const matches = (s: FilterFacts, f: SpeciesFilter): boolean =>
  (f.status === null || s.k.includes(f.status)) &&
  (!f.endemic || s.e) &&
  (!f.threatened || s.th) &&
  (!f.priority || s.hp);

/** The filter in a URL query: ?status=winter&endemic&threatened&priority. */
export function filterFromQuery(q: URLSearchParams): SpeciesFilter {
  const status = q.get("status");
  return {
    status: STATUS_TAGS.includes(status as StatusTag) ? (status as StatusTag) : null,
    endemic: q.has("endemic"),
    threatened: q.has("threatened"),
    priority: q.has("priority"),
  };
}

export function filterToQuery(f: SpeciesFilter): string {
  const parts: string[] = [];
  if (f.status) parts.push(`status=${f.status}`);
  if (f.endemic) parts.push("endemic");
  if (f.threatened) parts.push("threatened");
  if (f.priority) parts.push("priority");
  return parts.length ? `?${parts.join("&")}` : "";
}
