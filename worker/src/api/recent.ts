/**
 * GET /api/recent/{species}?region=IN-KL: where one bird was reported in the last 30 days, in
 * India or one state, asked of eBird only when a visitor picks the bird and kept for CACHE_S,
 * so eBird sees at most one call per bird and region in that time however many people look.
 *
 * eBird's data/obs/{region}/recent/{species} gives the latest report at each place, with its
 * date and time. eBird already withholds sensitive species; a private location keeps its
 * coordinates but not its name.
 */
import type { BirdRecent, EbirdObs } from "@parava/shared";
import type { Env } from "../env.ts";

const EBIRD_API = "https://api.ebird.org/v2";
export const RECENT_BACK_DAYS = 30;
/** How long one answer is kept: eBird's recent data changes through the day, not by the minute. */
const CACHE_S = 3 * 60 * 60;

const SPECIES = /^[a-z0-9]{3,12}$/;
const REGION = /^IN(-[A-Z]{2})?$/;

const json = (body: unknown, status = 200, maxAge = 0): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": maxAge ? `public, max-age=${maxAge}` : "no-store",
    },
  });

const round5 = (x: number): number => Math.round(x * 1e5) / 1e5;

export async function recentForBird(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  species: string,
): Promise<Response> {
  const url = new URL(request.url);
  const region = url.searchParams.get("region") ?? "IN";
  if (!SPECIES.test(species) || !REGION.test(region)) return json({ error: "bad request" }, 400);
  if (!env.EBIRD_API_KEY) return json({ error: "EBIRD_API_KEY is not set" }, 500);

  // One cache entry per bird and region, whatever else is in the visitor's URL
  const cache = caches.default;
  const key = new Request(`${url.origin}/api/recent/${species}?region=${region}`);
  const hit = await cache.match(key);
  if (hit) return hit;

  const res = await fetch(
    `${EBIRD_API}/data/obs/${region}/recent/${species}?back=${RECENT_BACK_DAYS}&includeProvisional=true&maxResults=10000`,
    { headers: { "X-eBirdApiToken": env.EBIRD_API_KEY } },
  );
  if (res.status === 429) return json({ error: "eBird is busy, try again shortly" }, 503);
  if (!res.ok) return json({ error: `eBird answered ${res.status}` }, 502);

  const list = (await res.json()) as EbirdObs[];
  const body: BirdRecent = {
    species,
    region,
    fetchedAt: new Date().toISOString(),
    back: RECENT_BACK_DAYS,
    rows: list.map((o) => [
      round5(o.lng),
      round5(o.lat),
      o.obsDt,
      o.locationPrivate ? null : o.locName,
      o.subId,
    ]),
  };
  const out = json(body, 200, CACHE_S);
  ctx.waitUntil(cache.put(key, out.clone()));
  return out;
}
