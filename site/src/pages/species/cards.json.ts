/**
 * Every species as a card row for the /species/ filters and the Districts page's
 * birds, built once at build time and fetched only when needed. Rows keep checklist order.
 */
import { LOOKUP_SCHEME as S } from "@parava/shared";
import type { APIRoute } from "astro";
import { label, photoCredit, photoUrl, speciesIndex, speciesPhoto } from "../../lib/data";
import { type CardRow, filterFacts } from "../../lib/species-filter";

export function cardRows(): CardRow[] {
  return speciesIndex().map((s) => {
    const photo = speciesPhoto(s.slug);
    return {
      id: s.id,
      s: s.slug,
      n: s.enName,
      f: s.sciName,
      t: label(S.migratoryStatus, s.migratoryStatus),
      ...filterFacts(s),
      img: photo
        ? [photoUrl(photo.sm.src), photo.sm.width, photo.sm.height, photoCredit(s.enName, photo)]
        : null,
    };
  });
}

export const GET: APIRoute = () =>
  new Response(JSON.stringify(cardRows()), { headers: { "Content-Type": "application/json" } });
