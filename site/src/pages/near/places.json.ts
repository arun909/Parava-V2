/**
 * /near/places.json: [district, lat, lon] for the middle of each district's hotspots. "Show birds
 * near me" picks the closest one to find the visitor's state; the location never leaves the browser.
 */
import type { APIRoute } from "astro";
import { districtPoints } from "../../lib/near-data";

export const GET: APIRoute = () =>
  new Response(JSON.stringify(districtPoints()), {
    headers: { "Content-Type": "application/json" },
  });
