/** /near/districts.json: the districts "Arriving near me" can show, by state, for its picker. */
import type { APIRoute } from "astro";
import { arrivingStates } from "../../lib/arriving-data";

export const GET: APIRoute = () =>
  new Response(JSON.stringify(arrivingStates()), {
    headers: { "Content-Type": "application/json" },
  });
