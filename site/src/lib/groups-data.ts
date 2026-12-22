/**
 * Build-time: the India checklist sorted into bird groups (shared/src/groups.ts), for the
 * species pages. Groups keep the order in BIRD_GROUPS; species inside keep checklist order.
 */
import {
  BIRD_GROUPS,
  type BirdGroup,
  groupOfFamily,
  OTHER_GROUP,
  type SpeciesSummary,
} from "@parava/shared";
import { speciesIndex, speciesPhoto } from "./data";

export interface GroupBlock {
  group: BirdGroup;
  species: SpeciesSummary[];
  /** The species whose photo covers the group card: the chosen one, or the first with a photo. */
  cover: SpeciesSummary | undefined;
}

let groups: GroupBlock[] | undefined;

/** The chosen cover bird if it has a photo, else the first bird in the group that does. */
const pickCover = (group: BirdGroup, all: SpeciesSummary[]) =>
  all.find((s) => s.slug === group.cover && speciesPhoto(s.slug)) ??
  all.find((s) => speciesPhoto(s.slug)) ??
  all[0];

/** Every group with at least one species. */
export function speciesGroups(): GroupBlock[] {
  if (groups) return groups;
  const byGroup = new Map<string, SpeciesSummary[]>();
  for (const s of speciesIndex()) {
    const id = groupOfFamily(s.familySci).id;
    const list = byGroup.get(id) ?? [];
    byGroup.set(id, list);
    list.push(s);
  }
  groups = [...BIRD_GROUPS, OTHER_GROUP].flatMap((group) => {
    const species = byGroup.get(group.id);
    return species ? [{ group, species, cover: pickCover(group, species) }] : [];
  });
  return groups;
}
