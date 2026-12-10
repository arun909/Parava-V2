/**
 * Compact species index for the header search, built once at build time.
 * Each row is [slug, English name, scientific name, English family name].
 * Fetched by the search dialog only when someone opens it.
 */
import type { APIRoute } from "astro";
import { speciesIndex } from "../lib/data";

export type SearchRow = [slug: string, en: string, sci: string, family: string];

export const GET: APIRoute = () => {
  const rows: SearchRow[] = speciesIndex().map((s) => [s.slug, s.enName, s.sciName, s.familyEn ?? s.familySci]);
  return new Response(JSON.stringify(rows), { headers: { "Content-Type": "application/json" } });
};
