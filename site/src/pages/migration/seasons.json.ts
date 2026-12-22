/**
 * When each migrant usually arrives and leaves, by state, for the Migration map's "Moving"
 * filter. Built once at build time and fetched by the map after it loads.
 */
import type { APIRoute } from "astro";
import { migrantBirds, migrantSeasons } from "../../lib/migration-data";

export const GET: APIRoute = () =>
  new Response(JSON.stringify(migrantSeasons(migrantBirds())), {
    headers: { "Content-Type": "application/json" },
  });
