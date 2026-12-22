/**
 * /near/{state}.json: the home page's "Near you this week" cards for one state, built at build
 * time from the recent-sightings file. Fetched only once a visitor has a place.
 */
import type { APIRoute, GetStaticPaths } from "astro";
import { nearFile, nearStates } from "../../lib/near-data";

export const getStaticPaths: GetStaticPaths = () =>
  nearStates().map((s) => ({ params: { state: s.code } }));

export const GET: APIRoute = ({ params }) => {
  const file = nearFile(params.state ?? "");
  if (!file) return new Response("Not found", { status: 404 });
  return new Response(JSON.stringify(file), { headers: { "Content-Type": "application/json" } });
};
