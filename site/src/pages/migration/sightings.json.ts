/**
 * Where the Migration page's birds were seen recently, built once at build time and fetched
 * by the map after it loads (it is too big to inline in the page).
 */
import type { APIRoute } from "astro";
import { migrantBirds, migrantSightings } from "../../lib/migration-data";

export const GET: APIRoute = () =>
  new Response(JSON.stringify(migrantSightings(migrantBirds())), {
    headers: { "Content-Type": "application/json" },
  });
