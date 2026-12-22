/**
 * /near/arriving/{district}.json: the visiting birds of one district for the Migration page's
 * "Arriving near me". Fetched only once a visitor has a district.
 */
import type { APIRoute, GetStaticPaths } from "astro";
import { arrivingFile } from "../../../lib/arriving-data";
import { ebdDistricts } from "../../../lib/data";

export const getStaticPaths: GetStaticPaths = () =>
  ebdDistricts()
    .map((d) => d.code)
    .sort()
    .map((district) => ({ params: { district } }));

export const GET: APIRoute = ({ params }) => {
  const file = arrivingFile(params.district ?? "");
  if (!file) return new Response("Not found", { status: 404 });
  return new Response(JSON.stringify(file), { headers: { "Content-Type": "application/json" } });
};
