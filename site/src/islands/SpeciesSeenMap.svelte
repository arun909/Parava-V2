<script lang="ts">
/**
 * "Where and when", the map's second view (the switch at its foot): where the bird was reported
 * lately, on the full basemap with towns, roads, rivers and parks, as on the Migration page.
 * A dot at each place, from eBird through our Worker (/api/recent/{code}, the latest report at
 * each place in the last 30 days), in India or the state picked. A dot opens the place: when it
 * was seen, where, and its checklist on eBird.
 */
import type { BirdRecent } from "@parava/shared";
import type { GeoJSONSource, Map as MapLibreMap } from "maplibre-gl";
import { onMount } from "svelte";
import { BASEMAP_STYLE, MAP_OPTIONS, tuneBasemap } from "../lib/basemap";
import { addBorders, BORDERS_ATTRIBUTION } from "../lib/borders";
import { INDIA_BOUNDS } from "../lib/ww-map";
import Loader from "./Loader.svelte";

let {
  code,
  name,
  region = "",
  bounds = null,
}: {
  code: string;
  name: string;
  /** The state picked ('IN-KL'), or "" for all of India. */
  region?: string;
  /** What to frame: the place picked, or India. */
  bounds?: [[number, number], [number, number]] | null;
} = $props();

let container = $state<HTMLDivElement>();
let map: MapLibreMap | undefined;
let ready = $state(false);
let recent = $state<BirdRecent | null>(null);
let status = $state<"loading" | "ok" | "error" | "nomap">("loading");

const DATE = new Intl.DateTimeFormat("en-IN", {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});
/** '2026-12-14 07:10' → '14 Dec 2026, 7:10 am' */
function when(at: string): string {
  const [d, t] = at.split(" ");
  const date = DATE.format(new Date(`${d}T00:00:00Z`));
  if (!t) return date;
  const [h, m] = t.split(":").map(Number) as [number, number];
  return `${date}, ${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "am" : "pm"}`;
}

// The bird's reports, asked again when the state changes
$effect(() => {
  const at = region || "IN";
  let current = true;
  status = status === "nomap" ? status : "loading";
  fetch(`/api/recent/${code}?region=${at}`)
    .then((r) => (r.ok ? (r.json() as Promise<BirdRecent>) : null))
    .catch(() => null)
    .then((d) => {
      if (!current) return;
      recent = d;
      if (status !== "nomap") status = d ? "ok" : "error";
    });
  return () => {
    current = false;
  };
});

// The dots
$effect(() => {
  const rows = recent?.rows ?? [];
  if (!ready || !map) return;
  (map.getSource("seen") as GeoJSONSource | undefined)?.setData({
    type: "FeatureCollection",
    features: rows.map(([lon, lat, at, where, list]) => ({
      type: "Feature",
      geometry: { type: "Point", coordinates: [lon, lat] },
      properties: { at, where: where ?? "", list },
    })),
  });
});

// Frame the place picked
$effect(() => {
  const b = bounds ?? INDIA_BOUNDS;
  if (!ready || !map) return;
  map.fitBounds(b, { padding: 24, maxZoom: 10 });
});

onMount(() => {
  let gone = false;
  (async () => {
    const ml = await Promise.all([
      import("maplibre-gl"),
      import("maplibre-gl/dist/maplibre-gl-worker.mjs?url"),
      import("maplibre-gl/dist/maplibre-gl.css"),
    ]).catch(() => null);
    if (gone) return;
    if (!ml || !document.createElement("canvas").getContext("webgl2") || !container) {
      status = "nomap";
      return;
    }
    const [{ Map: MapLibre, NavigationControl, Popup, setWorkerUrl }, worker] = ml;
    setWorkerUrl(worker.default);
    const m = new MapLibre({
      ...MAP_OPTIONS,
      container,
      style: BASEMAP_STYLE,
      bounds: bounds ?? INDIA_BOUNDS,
      fitBoundsOptions: { padding: 24, maxZoom: 10 },
      attributionControl: {
        compact: true,
        customAttribution: `Sightings: eBird · ${BORDERS_ATTRIBUTION}`,
      },
    });
    map = m;
    m.addControl(new NavigationControl({ showCompass: false }), "top-right");
    m.once("style.load", () => {
      tuneBasemap(m);
      addBorders(m);
      m.addSource("seen", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
      // Under the basemap's place names, so they stay readable; the map's deep green
      const names = m.getStyle().layers?.find((l) => l.type === "symbol")?.id;
      m.addLayer(
        {
          id: "seen",
          type: "circle",
          source: "seen",
          paint: {
            "circle-color": "#1f7a4d", // the map's deep green
            "circle-radius": ["interpolate", ["linear"], ["zoom"], 4, 4, 8, 6, 12, 9],
            "circle-stroke-width": 1.5,
            "circle-stroke-color": "#ffffff",
          },
        },
        names,
      );
      // A dot opens the place: when, where, and the checklist on eBird
      const tip = new Popup({ offset: 10, className: "seen-tip", maxWidth: "18rem" });
      m.on("click", "seen", (e) => {
        const f = e.features?.[0];
        if (!f) return;
        const p = f.properties as { at: string; where: string; list: string };
        const el = document.createElement("div");
        el.className = "seen-card";
        const title = document.createElement("div");
        title.className = "seen-name";
        title.textContent = p.where || "A private location";
        el.append(title);
        const row = (k: string, v: string) => {
          const r = document.createElement("div");
          r.className = "seen-row";
          const a = document.createElement("span");
          a.className = "seen-k";
          a.textContent = k;
          const b = document.createElement("span");
          b.textContent = v;
          r.append(a, b);
          el.append(r);
        };
        row("Bird", name);
        row("Seen", when(p.at));
        if (p.list) {
          const link = document.createElement("a");
          link.className = "seen-link";
          link.href = `https://ebird.org/checklist/${encodeURIComponent(p.list)}`;
          link.target = "_blank";
          link.rel = "noopener";
          link.textContent = "See the checklist on eBird";
          el.append(link);
        }
        tip
          .setLngLat((f.geometry as { coordinates: [number, number] }).coordinates)
          .setDOMContent(el)
          .addTo(m);
      });
      m.on("mouseenter", "seen", () => {
        m.getCanvas().style.cursor = "pointer";
      });
      m.on("mouseleave", "seen", () => {
        m.getCanvas().style.cursor = "";
      });
      ready = true;
    });
  })();
  return () => {
    gone = true;
    map?.remove();
    map = undefined;
  };
});

const count = $derived(recent?.rows.length ?? 0);
</script>

<div class="seen">
  <div class="seen-canvas" bind:this={container}></div>
  <p class="seen-badge" role="status">
    {#if status === "nomap"}
      This browser can't draw the map (it needs WebGL).
    {:else if status === "loading"}
      <Loader size="sm" label="Loading recent sightings…" />
    {:else if status === "error"}
      Couldn't reach eBird. Try again later.
    {:else if count}
      <span class="seen-dot"></span>{count} {count === 1 ? "place" : "places"} · last {recent?.back ?? 30} days
    {:else}
      Not reported in the last {recent?.back ?? 30} days
    {/if}
  </p>
</div>

<style>
  .seen {
    position: absolute;
    inset: 0;
  }
  .seen-canvas {
    position: absolute;
    inset: 0;
  }
  /* What the dots are, top left, on a white pill */
  .seen-badge {
    position: absolute;
    z-index: 2;
    top: 10px;
    left: 10px;
    display: flex;
    align-items: center;
    gap: 0.4rem;
    max-width: calc(100% - 70px);
    margin: 0;
    padding: 0.3rem 0.65rem;
    border: 1px solid var(--color-border);
    border-radius: 1rem;
    background: var(--color-background);
    color: var(--color-text);
    font-size: 0.8rem;
    line-height: 1.3;
  }
  .seen-dot {
    flex: none;
    width: 0.6rem;
    height: 0.6rem;
    border: 1.5px solid #fff;
    border-radius: 50%;
    background: #1f7a4d; /* the map's deep green */
    box-shadow: 0 0 0 1px var(--color-border);
  }
  .seen-canvas :global(.maplibregl-ctrl-group) {
    border: 1px solid var(--color-border);
    border-radius: var(--radius);
    box-shadow: none;
  }
  :global(.seen-tip .maplibregl-popup-content) {
    padding: 0.6rem 1.6rem 0.6rem 0.75rem;
    border-radius: var(--radius);
    background: var(--white);
    color: var(--ink);
    font: 0.82rem/1.35 var(--font-text);
    box-shadow: 0 2px 8px rgb(0 0 0 / 0.2);
  }
  :global(.seen-card) {
    display: flex;
    flex-direction: column;
    gap: 0.2rem;
  }
  :global(.seen-name) {
    margin-bottom: 0.15rem;
    font-size: 0.92rem;
    font-weight: 700;
    line-height: 1.25;
  }
  :global(.seen-row) {
    display: grid;
    grid-template-columns: 2.6rem 1fr;
    column-gap: 0.5rem;
    align-items: baseline;
  }
  :global(.seen-k) {
    color: var(--ink-muted);
    font-size: 0.7rem;
    font-weight: 600;
    letter-spacing: 0.04em;
    text-transform: uppercase;
  }
  :global(.seen-link) {
    margin-top: 0.3rem;
    color: var(--green);
    font-weight: 600;
  }
</style>
