/**
 * Draws India's forest, grassland, parks, wetlands and water as one image, for maps of the whole
 * country: site/public/map/greenery.webp. The basemap's tiles only have forests from about
 * zoom 8, so zoomed out it is nearly blank. This renders the same layers of our own style
 * (public/map/style.json) at zoom 8 in headless Chrome and shrinks the result, so the green is
 * the same data at every zoom. Run again when the style's habitat colours change.
 *
 * Run: bun site/scripts/greenery.ts   (needs google-chrome and the network; about a minute)
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GREENERY_BOUNDS } from "../src/lib/greenery.ts";

const site = new URL("..", import.meta.url).pathname;
const gl = join(site, "node_modules/maplibre-gl/dist");
const LAYERS = /^(park|landcover_(wood|grass|ice|wetland_fill|sand)|water)$/;
const ZOOM = 8;
/** Image pixels per screen pixel at ZOOM. */
const SCALE = 0.16;

const style = await Bun.file(join(site, "public/map/style.json")).json();
style.layers = style.layers.filter((l: { id: string }) => LAYERS.test(l.id));
// Shrunk to a small map, scattered forest thins out to a tint: drawn stronger to still read
for (const l of style.layers) {
  if (l.id === "landcover_wood")
    Object.assign(l.paint, { "fill-color": "#6fb85c", "fill-opacity": 1 });
  if (l.id === "landcover_grass") l.paint["fill-opacity"] = 0.8;
}
const tiles = await (await fetch(style.sources.openmaptiles.url)).json();
// The tiles come through this script's server, a few at a time (see tile() below)
style.sources = {
  openmaptiles: { type: "vector", tiles: ["TILES/{z}/{x}/{y}"], maxzoom: tiles.maxzoom },
};

let free = 6;
const waiting: (() => void)[] = [];
/** One tile, at most six at a time and tried four times: the tile service is free and shared. */
async function tile(path: string): Promise<Response> {
  if (free > 0) free--;
  else await new Promise<void>((go) => waiting.push(go));
  try {
    const [z, x, y] = path.split("/");
    const url = tiles.tiles[0].replace("{z}", z).replace("{x}", x).replace("{y}", y);
    for (let i = 0; i < 4; i++) {
      const res = await fetch(url).catch(() => null);
      if (res?.ok) return new Response(await res.arrayBuffer());
      await Bun.sleep(1000 * 2 ** i);
    }
    return new Response(null, { status: 502 });
  } finally {
    const next = waiting.shift();
    if (next) next();
    else free++;
  }
}

const [w, s, e, n] = GREENERY_BOUNDS;
const world = 512 * 2 ** ZOOM;
const my = (lat: number) =>
  (0.5 - Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) / (2 * Math.PI)) * world;
const width = Math.round(((e - w) / 360) * world);
const height = Math.round(my(s) - my(n));

const html = `<!doctype html><div id="m" style="width:${width}px;height:${height}px"></div>
<script type="module">
import * as ml from "/gl/maplibre-gl.mjs";
ml.setWorkerUrl("/gl/maplibre-gl-worker.mjs");
const map = new ml.Map({ container: "m", style: JSON.parse(${JSON.stringify(JSON.stringify(style))}.replace("TILES", location.origin + "/tile")), bounds: ${JSON.stringify(GREENERY_BOUNDS)},
  fitBoundsOptions: { padding: 0 }, pixelRatio: ${SCALE}, interactive: false, attributionControl: false,
  fadeDuration: 0, canvasContextAttributes: { preserveDrawingBuffer: true } });
map.on("error", (e) => fetch("/fail", { method: "POST", body: String(e.error) }));
map.once("idle", () => map.getCanvas().toBlob((b) => fetch("/done", { method: "POST", body: b }), "image/webp", 0.8));
</script>`;

const { promise, resolve, reject } = Promise.withResolvers<ArrayBuffer>();
const server = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  idleTimeout: 120,
  async fetch(req) {
    const { pathname } = new URL(req.url);
    if (pathname === "/done") resolve(await req.arrayBuffer());
    else if (pathname === "/fail") reject(new Error(await req.text()));
    else if (pathname.startsWith("/gl/"))
      return new Response(Bun.file(join(gl, pathname.slice(4))));
    else if (pathname.startsWith("/tile/")) return tile(pathname.slice(6));
    else if (pathname === "/")
      return new Response(html, { headers: { "Content-Type": "text/html" } });
    else return new Response(null, { status: 404 });
    return new Response("ok");
  },
});
const profile = mkdtempSync(join(tmpdir(), "greenery-"));
const chrome = Bun.spawn(
  [
    "google-chrome",
    "--headless=new",
    "--no-first-run",
    "--remote-debugging-port=0", // keeps it open until it is stopped below
    "--enable-unsafe-swiftshader",
    `--user-data-dir=${profile}`,
    `http://127.0.0.1:${server.port}/`,
  ],
  { stderr: "ignore", stdout: "ignore" },
);
const timer = setTimeout(() => reject(new Error("Timed out after 4 minutes")), 240_000);
try {
  const image = await promise;
  await Bun.write(join(site, "public/map/greenery.webp"), image);
  console.log(`greenery.webp: ${Math.round(image.byteLength / 1024)} KB, map ${width}×${height}`);
} finally {
  clearTimeout(timer);
  chrome.kill();
  await chrome.exited;
  server.stop(true);
  rmSync(profile, { recursive: true, force: true });
}
