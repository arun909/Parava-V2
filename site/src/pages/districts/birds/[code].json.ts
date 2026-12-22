/**
 * /districts/birds/{code}.json: the birds of a state (IN-KL) or of India (IN), put together from
 * the district calendars. The Districts page shows them until a district is picked.
 */
import type { APIRoute } from "astro";
import { ebdDistrict, ebdDistricts, indiaStates } from "../../../lib/data";
import { poolDistricts } from "../../../lib/district-birds";

export function getStaticPaths() {
  const districts = ebdDistricts();
  return [{ code: "IN" }, ...indiaStates()]
    .filter((s) => districts.some((d) => d.code.startsWith(`${s.code}-`)))
    .map((s) => ({ params: { code: s.code } }));
}

export const GET: APIRoute = ({ params }) => {
  const files = ebdDistricts()
    .filter((d) => d.code.startsWith(`${params.code}-`))
    .flatMap((d) => ebdDistrict(d.code) ?? []);
  return new Response(JSON.stringify(poolDistricts(files)), {
    headers: { "Content-Type": "application/json" },
  });
};
