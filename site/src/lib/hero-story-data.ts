/**
 * Build-time data for the landing hero (HeroStory.astro): how many birds live in India all year
 * and how many visit, how many visitors are here each month, which of the collage's birds are,
 * and the photo credits. Months come from each bird's national season in the eBird data.
 */
import {
  hasResult,
  PHOTO_SOURCE_NAME,
  type PhenologyResult,
  type SpeciesPhoto,
} from "@parava/shared";
import { ebdBundle, speciesIndex, speciesPhoto } from "./data";
import { seasonMonths } from "./hero-season";
import { RESIDENTS, STARS, VISITORS } from "./hero-tiles";
import { statusTags } from "./species-filter";

/** Twelve flags, January first: the months a bird is in season in India; null if not known. */
function monthsHere(slug: string): boolean[] | null {
  const f = ebdBundle(slug)?.features.phenology;
  if (!f || !hasResult(f.status) || !f.result) return null;
  const india = (f.result as PhenologyResult).regions.find((r) => r.kind === "national");
  if (india?.status !== "ok" || india.arriveWeek === null || india.departWeek === null) return null;
  return seasonMonths([
    { arriveWeek: india.arriveWeek, departWeek: india.departWeek },
    ...(india.second ? [india.second] : []),
  ]);
}

export interface HeroCredit {
  name: string;
  photo: SpeciesPhoto;
  source: string;
}

export function heroStory() {
  const all = speciesIndex();
  const tags = all.map((s) => ({ slug: s.slug, tags: statusTags(s.migratoryStatus) }));
  const visitors = tags.filter((s) =>
    s.tags.some((t) => t === "winter" || t === "summer" || t === "passage"),
  );
  const seasons = visitors.flatMap((s) => monthsHere(s.slug) ?? []);
  const name = new Map(all.map((s) => [s.slug, s.enName]));
  const slugs = [...new Set([...RESIDENTS, ...VISITORS, ...STARS].map((c) => c.slug))];
  return {
    residents: tags.filter((s) => s.tags.includes("resident")).length,
    visitors: visitors.length,
    /** Visitors with a known season, and how many of them are here in each month. */
    known: seasons.length / 12,
    byMonth: Array.from({ length: 12 }, (_, m) =>
      seasons.reduce((n, here, i) => n + (here && i % 12 === m ? 1 : 0), 0),
    ),
    /** For each visitor tile, the months its bird is here. */
    tileMonths: VISITORS.map((c) => monthsHere(c.slug)),
    /** The last scene's birds; one with no known season has no best months, so it is left out. */
    stars: STARS.flatMap(({ slug }) => {
      const months = monthsHere(slug);
      return months ? [{ slug, name: name.get(slug) ?? slug, months }] : [];
    }),
    credits: slugs
      .flatMap((slug): HeroCredit[] => {
        const photo = speciesPhoto(slug);
        return photo
          ? [{ name: name.get(slug) ?? slug, photo, source: PHOTO_SOURCE_NAME[photo.source] }]
          : [];
      })
      .sort((a, b) => a.name.localeCompare(b.name)),
  };
}
