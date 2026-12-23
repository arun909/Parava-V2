<script lang="ts">
/**
 * Not used for now: the Districts page shows DistrictPicker.svelte, without a map (2026-12-17).
 *
 * The Districts page's map: pick a district on it, by state and name or by location, and see its birds.
 *
 * It is the Migration page's basemap and borders showing India alone: everything outside India's
 * boundary is painted over in the page's colour, and the view is locked to the country
 * (lib/india-only.ts). Forests and water are drawn in from the start (lib/greenery.ts). Districts with too few birding trips have no page, so they are greyed.
 *
 * The page lays it out (pages/districts/index.astro): the map on the left, the
 * state and district fields and the picked district's birds (DistrictBirds.svelte) on the right. Picking a state takes the map
 * there and fills the district field with its districts. With no district picked, the birds are
 * the state's, or all of India's.
 *
 * The visitor's location is matched to a district here in the browser and goes nowhere.
 */
import type { GeoJSONSource, Map as MapLibreMap } from "maplibre-gl";
import { onMount } from "svelte";
import { BASEMAP_STYLE, MAP_OPTIONS, tuneBasemap } from "../lib/basemap";
import { addBorders } from "../lib/borders";
import { boundsOf, coarse, type DistrictShape, districtAt, labelOf } from "../lib/district-shapes";
import { addGreenery } from "../lib/greenery";
import { loadIndiaRings, lockToIndia } from "../lib/india-only";
import { INDIA_BOUNDS } from "../lib/ww-map";
import DistrictBirds from "./DistrictBirds.svelte";
import Loader from "./Loader.svelte";

let shapes = $state.raw<DistrictShape[]>([]);
let picked = $state.raw<DistrictShape | null>(null);
/** The picked state's name; "" for none. */
let inState = $state("");
const states = $derived([...new Set(shapes.map((d) => d.state))].filter(Boolean).sort());
const choices = $derived(shapes.filter((d) => d.state === inState));
const stateCode = $derived(choices[0]?.code.split("-").slice(0, 2).join("-") ?? "");
/** What the map is zoomed to: the picked district, else the state; empty for all of India. */
const shownArea = $derived(picked ? (picked.area ?? []) : choices.flatMap((d) => d.area ?? []));
/** Whether the state has any birds to show: it needs a district with enough birding trips. */
const stateHasBirds = $derived(!inState || choices.some((d) => d.n));
let locating = $state(false);
/** What went wrong with the last location or the loading, in words. */
let problem = $state("");
let mapState = $state<"loading" | "ok" | "nomap" | "error">("loading");
let container: HTMLDivElement;
let map: MapLibreMap | undefined;
let ready = $state(false);

function pick(d: DistrictShape | null) {
  picked = d;
  inState = d?.state ?? "";
  problem = "";
  remember();
}
/** Keeps the pick in the address, so it can be shared and Back from a bird returns to it. */
function remember() {
  const at = picked
    ? `?district=${picked.code}`
    : stateCode
      ? `?state=${stateCode}`
      : location.pathname;
  history.replaceState(history.state, "", at);
}

function pickState(name: string) {
  picked = null;
  inState = name;
  problem = "";
  remember();
}

function locate() {
  if (!("geolocation" in navigator)) {
    problem = "Location isn't available in this browser. Choose your state and district instead.";
    return;
  }
  problem = "";
  locating = true;
  navigator.geolocation.getCurrentPosition(
    ({ coords }) => {
      locating = false;
      const d = districtAt(shapes, coords.longitude, coords.latitude);
      if (d) pick(d);
      else problem = "You don't seem to be in India. Pick a district on the map.";
    },
    (e) => {
      locating = false;
      problem =
        e.code === e.PERMISSION_DENIED
          ? "Location is turned off for this site. Choose your state and district instead."
          : "Your device couldn't give a location. Choose your state and district instead.";
    },
    { maximumAge: 600_000, timeout: 15_000 },
  );
}

// The picked district: outlined, and the map goes to it, or to the picked state; back to all of India with none
let framed = false;
$effect(() => {
  const d = picked;
  if (!ready || !map) return;
  map.setFilter("pick-edge", ["==", ["get", "code"], d?.code ?? ""]);
  map.setFilter("pick-fill", ["==", ["get", "code"], d?.code ?? ""]);
  const area = shownArea;
  if (area.length) {
    map.fitBounds(boundsOf(area), {
      padding: d ? 50 : 24,
      maxZoom: 8,
      duration: 700,
    });
    framed = true;
  } else if (framed) {
    map.fitBounds(INDIA_BOUNDS, { padding: 12, duration: 700 });
    framed = false;
  }
});

async function draw() {
  const ml = await Promise.all([
    import("maplibre-gl"),
    import("maplibre-gl/dist/maplibre-gl-worker.mjs?url"),
    import("maplibre-gl/dist/maplibre-gl.css"),
  ]).catch(() => null);
  if (!ml || !document.createElement("canvas").getContext("webgl2")) {
    mapState = "nomap";
    return;
  }
  const india = await loadIndiaRings();
  // Without India's outline the map would show the rest of the world
  if (!india || !container) {
    mapState = "error";
    return;
  }
  const [{ Map: MapLibre, NavigationControl, Popup, setWorkerUrl }, worker] = ml;
  setWorkerUrl(worker.default);
  const m = new MapLibre({
    ...MAP_OPTIONS,
    container,
    style: BASEMAP_STYLE,
    bounds: INDIA_BOUNDS,
    maxZoom: 10,
    // Behind the "i" button: the map's licences ask for credits, so they can't go altogether
    attributionControl: {
      compact: true,
      customAttribution: "Borders: Survey of India",
    },
  });
  map = m;
  m.addControl(new NavigationControl({ showCompass: false }), "top-right");
  // MapLibre opens the credits at first; here they start folded away. And the map stays hidden
  // until everything outside India is painted over, so the neighbours never flash up.
  const reveal = () => {
    if (mapState === "ok" || !m.getSource("not-india") || !m.isSourceLoaded("not-india")) return;
    const credits = container?.querySelector(".maplibregl-ctrl-attrib");
    credits?.classList.remove("maplibregl-compact-show");
    credits?.removeAttribute("open");
    mapState = "ok";
  };
  m.on("render", reveal);
  lockToIndia(m, INDIA_BOUNDS);
  m.on("resize", () => {
    lockToIndia(m, INDIA_BOUNDS);
    if (shownArea.length)
      m.fitBounds(boundsOf(shownArea), {
        padding: picked ? 50 : 24,
        maxZoom: 8,
        animate: false,
      });
  });
  m.once("style.load", () => {
    tuneBasemap(m);
    addBorders(m, { indiaOnly: true });
    addGreenery(m);
    const css = getComputedStyle(document.documentElement);
    const colour = (name: string, or: string) => css.getPropertyValue(name).trim() || or;
    const ink = colour("--color-text", "#0e1b16");
    const none = ["==", ["get", "code"], ""] as never;
    // Under the state lines and the place names
    const under = "borders-states";
    m.addSource("districts", {
      type: "geojson",
      data: { type: "FeatureCollection", features: [] },
    });
    m.addLayer(
      {
        id: "district-area",
        type: "fill",
        source: "districts",
        paint: {
          "fill-color": ["case", [">", ["get", "n"], 0], "#ffffff", "#6b7280"] as never,
          "fill-opacity": ["case", [">", ["get", "n"], 0], 0, 0.35] as never,
        },
      },
      under,
    );
    m.addLayer(
      {
        id: "pick-fill",
        type: "fill",
        source: "districts",
        filter: none,
        paint: { "fill-color": colour("--color-accent", "#ffd23f"), "fill-opacity": 0.6 },
      },
      under,
    );
    m.addLayer(
      {
        id: "district-lines",
        type: "line",
        source: "districts",
        paint: {
          "line-color": "#7a828c",
          "line-opacity": ["interpolate", ["linear"], ["zoom"], 4, 0.25, 7, 0.6] as never,
          "line-width": ["interpolate", ["linear"], ["zoom"], 3, 0.3, 8, 1] as never,
        },
      },
      under,
    );
    // Everything that isn't India, painted over: the world with India's land as holes
    m.addSource("not-india", {
      type: "geojson",
      data: {
        type: "Feature",
        properties: {},
        geometry: {
          type: "Polygon",
          coordinates: [
            [
              [-180, -85],
              [180, -85],
              [180, 85],
              [-180, 85],
              [-180, -85],
            ],
            ...india,
          ],
        },
      },
    });
    // Under the place names, so a coastal city's name can run out to sea uncut; names of places
    // outside India go altogether
    const names = m.getStyle().layers.filter((l) => l.type === "symbol");
    m.addLayer(
      {
        id: "not-india",
        type: "fill",
        source: "not-india",
        paint: { "fill-color": colour("--color-background", "#ffffff"), "fill-antialias": false },
      },
      names[0]?.id,
    );
    m.moveLayer("borders-india", names[0]?.id);
    const land = coarse(india.map((ring) => [ring]) as never, 0.02);
    const inIndia = ["within", { type: "MultiPolygon", coordinates: land }];
    for (const l of names) {
      const own = "filter" in l ? l.filter : undefined;
      m.setFilter(l.id, (own ? ["all", own, inIndia] : inIndia) as never);
    }
    m.addLayer({
      id: "pick-edge",
      type: "line",
      source: "districts",
      filter: none,
      layout: { "line-join": "round" },
      paint: { "line-color": ink, "line-width": 2.2 },
    });

    const byCode = (code: unknown) => shapes.find((d) => d.code === code) ?? null;
    m.on("click", "district-area", (e) => pick(byCode(e.features?.[0]?.properties.code)));
    if (matchMedia("(hover: hover)").matches) {
      const tip = new Popup({ closeButton: false, closeOnClick: false, offset: 10 });
      m.on("mousemove", "district-area", (e) => {
        const d = byCode(e.features?.[0]?.properties.code);
        if (!d) return;
        m.getCanvas().style.cursor = "pointer";
        tip.setLngLat(e.lngLat).setText(labelOf(d)).addTo(m);
      });
      m.on("mouseleave", "district-area", () => {
        m.getCanvas().style.cursor = "";
        tip.remove();
      });
    }
    ready = true;
  });
}

// The shapes go in once both they and the map are here
$effect(() => {
  if (!ready || !map || !shapes.length) return;
  map.getSource<GeoJSONSource>("districts")?.setData({
    type: "FeatureCollection",
    features: shapes.flatMap((d) =>
      d.area
        ? [
            {
              type: "Feature" as const,
              properties: { code: d.code, n: d.n },
              geometry: { type: "MultiPolygon" as const, coordinates: d.area as never },
            },
          ]
        : [],
    ),
  });
});

onMount(() => {
  fetch("/districts/shapes.json")
    .then((r) => (r.ok ? (r.json() as Promise<DistrictShape[]>) : Promise.reject()))
    .then((d) => {
      shapes = d;
      const asked = new URLSearchParams(location.search);
      const district = d.find((s) => s.code === asked.get("district"));
      const state = d.find((s) => s.code.startsWith(`${asked.get("state")}-`))?.state;
      if (district) pick(district);
      else if (state) pickState(state);
    })
    .catch(() => {
      problem = "Couldn't load the districts. Reload the page to try again.";
    });
  draw();
  return () => {
    map?.remove();
    map = undefined;
  };
});
</script>

<div class="dm-view">
  <div class="dm-frame">
    <div class="dm-map" class:dm-map--on={mapState === "ok"} bind:this={container} role="region" aria-label="Map of India's districts"></div>
    {#if mapState !== "ok"}
      <p class="dm-msg" role="status">
        {#if mapState === "loading"}
          <Loader label="Loading the map…" />
        {:else}
          {mapState === "nomap"
            ? "This browser can't draw the map (it needs WebGL). Choose your state and district instead."
            : "Couldn't load the map. Choose your state and district instead."}
        {/if}
      </p>
    {/if}
  </div>
</div>
<div class="dm-side">
  <DistrictBirds
    code={!shapes.length ? "" : (picked ? picked.n : stateHasBirds) ? (picked?.code ?? (stateCode || "IN")) : null}
    name={picked?.name || inState || "India"}
  >
    {#snippet picker()}
      <div class="dm-pick">
        <label class="dm-field">
          <span>State</span>
          <select
            disabled={!shapes.length}
            value={inState}
            onchange={(e) => pickState(e.currentTarget.value)}
          >
            <option value="">All of India</option>
            {#each states as s (s)}<option value={s}>{s}</option>{/each}
          </select>
        </label>
        <label class="dm-field">
          <span>District</span>
          <select
            disabled={!inState}
            value={picked?.code ?? ""}
            onchange={(e) => {
              const code = e.currentTarget.value;
              if (code) pick(shapes.find((d) => d.code === code) ?? null);
              else pickState(inState);
            }}
          >
            <option value="">{inState ? "All districts" : "Pick a state first"}</option>
            {#each choices as d (d.code)}<option value={d.code}>{d.name}</option>{/each}
          </select>
        </label>
        <button
          type="button"
          class="dm-locate"
          class:is-busy={locating}
          aria-label={locating ? "Finding your district" : "Use my location"}
          title="Use my location"
          disabled={locating || !shapes.length}
          onclick={locate}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <circle cx="12" cy="12" r="6.5" />
            <circle class="dot" cx="12" cy="12" r="2.5" />
            <path d="M12 2v3.5M12 18.5V22M2 12h3.5M18.5 12H22" />
          </svg>
          <span>My location</span>
        </button>
      </div>
      <p class="dm-problem" role="status">{problem}</p>
    {/snippet}
  </DistrictBirds>
</div>

<style>
  .dm-view {
    grid-area: map;
    min-width: 0;
  }
  .dm-problem:empty {
    display: none;
  }
  /* State, district and location as one field, split by thin lines */
  .dm-pick {
    display: flex;
    border: 1px solid var(--color-border-strong);
    border-radius: 10px;
    background: var(--color-background);
  }
  .dm-field {
    position: relative;
    flex: 1 1 0;
    min-width: 0;
    border-right: 1px solid var(--color-border);
  }
  .dm-field span {
    position: absolute;
    top: 0.45rem;
    left: 0.85rem;
    color: var(--color-text-muted);
    font-size: 0.6875rem;
    font-weight: 600;
    letter-spacing: 0.05em;
    line-height: 1;
    text-transform: uppercase;
    pointer-events: none;
  }
  .dm-field::after {
    content: "";
    position: absolute;
    top: 50%;
    right: 0.9rem;
    width: 0.45rem;
    height: 0.45rem;
    border: solid var(--color-text-muted);
    border-width: 0 2px 2px 0;
    transform: translateY(-70%) rotate(45deg);
    pointer-events: none;
  }
  .dm-field select {
    appearance: none;
    display: block;
    width: 100%;
    height: 3.1rem;
    padding: 1.05rem 1.9rem 0 0.85rem;
    border: 0;
    border-radius: 10px;
    background: transparent;
    color: var(--color-text);
    font: 600 0.95rem/1.2 var(--font-text);
    text-overflow: ellipsis;
    cursor: pointer;
  }
  .dm-field option {
    background: var(--color-background);
  }
  .dm-field select:disabled {
    color: var(--color-text-muted);
    font-weight: 400;
    opacity: 1;
    cursor: default;
  }
  .dm-locate {
    flex: none;
    display: flex;
    align-items: center;
    gap: 0.45rem;
    padding: 0 0.9rem;
    border: 0;
    border-radius: 0 9px 9px 0;
    background: transparent;
    color: var(--color-brand);
    font: 600 0.875rem/1 var(--font-text);
    cursor: pointer;
  }
  .dm-locate:hover:enabled {
    background: var(--color-surface-hover);
  }
  .dm-locate:disabled {
    cursor: default;
  }
  .dm-locate svg {
    width: 1.35rem;
    height: 1.35rem;
    fill: none;
    stroke: currentColor;
    stroke-width: 2;
    stroke-linecap: round;
  }
  .dm-locate .dot {
    fill: currentColor;
    stroke: none;
  }
  .dm-locate.is-busy .dot {
    animation: dm-blink 0.8s ease-in-out infinite alternate;
  }
  @keyframes dm-blink {
    to {
      opacity: 0.15;
    }
  }
  @container (max-width: 34rem) {
    .dm-locate span {
      display: none;
    }
  }
  .dm-problem {
    margin: var(--space-2) 0 0;
    font-size: 0.9rem;
  }
  /* On a phone the map sits between the bar and the birds (pages/districts/index.astro) */
  .dm-side {
    display: contents;
  }
  .dm-frame {
    position: relative;
    height: 25rem;
    border: 1px solid var(--color-border);
    border-radius: var(--radius);
    overflow: hidden;
  }
  /* Beside the list: the whole left side, as tall as the screen allows with a gap all round */
  @media (min-width: 56rem) {
    .dm-side {
      display: block;
      grid-area: side;
      min-width: 0;
    }
    .dm-frame {
      height: calc(100dvh - var(--header-h) - 2 * var(--space-3));
      min-height: 25rem;
    }
  }
  .dm-map {
    position: absolute;
    inset: 0;
    opacity: 0;
  }
  .dm-map--on {
    opacity: 1;
    transition: opacity 0.25s;
  }
  .dm-msg {
    position: absolute;
    top: 0;
    left: 0;
    margin: 0;
    padding: var(--space-3);
  }
  .dm-field select:focus-visible,
  .dm-locate:focus-visible {
    outline: 3px solid var(--color-focus);
    outline-offset: 0;
  }
  .dm-map :global(.maplibregl-popup-content) {
    padding: 0.35rem 0.6rem;
    color: #0e1b16;
    font: 600 0.85rem/1.3 var(--font-text);
  }
  .dm-map :global(.maplibregl-popup) {
    pointer-events: none;
  }
</style>
