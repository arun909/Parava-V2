/** /species/districts.json: every district, by state, for the species page's place picker. */
import type { APIRoute } from "astro";
import { placeStates } from "../../lib/places-data";

export const GET: APIRoute = () =>
  new Response(JSON.stringify(placeStates()), {
    headers: { "Content-Type": "application/json" },
  });
