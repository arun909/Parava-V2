<script lang="ts">
/**
 * "Where and when in India" on the species page: the long-term picture of the bird in India,
 * the same for every bird (shared/src/wherewhen.ts).
 *
 *  - Where: a map of India alone (lib/india-only.ts) with 25 km squares coloured by the share of complete eBird checklists there
 *    that report it (2016-2025), for the whole year or a season; squares with too few
 *    checklists as empty boxes, and a dot where birdwatchers looked but did not see it. eBird Status & Trends' modelled range as a dashed outline
 *    (modelled, not observed), cut at India's boundary. When the sightings show the bird moving within India, a line
 *    through the monthly centres.
 *    A state or district picked in the list shows on the map too: it zooms there and
 *    draws only that place's squares and range (lib/ww-place.ts).
 *  - When: the year as a dial, the chance in a month and the arrival details (SpeciesWhen.svelte).
 *  - Best states to see it: its states and districts as cards, under the dial (SpeciesPlaces.svelte).
 *  - The section stays minimal: counts, thresholds and data credits are not shown here (credits
 *    belong elsewhere on the site). Only a missing map or chart, or sightings eBird hides, is
 *    explained in words.
 *
 * Nothing is fetched until the section is near the screen (client:visible); the map library
 * loads only when there is something to draw.
 */
import {
  cellShares,
  type RangeFile,
  type RangeIndexEntry,
  rangeReason,
  type SensitiveRule,
  SHARE_STEPS,
  type SightingsInput,
  sensitiveEffect,
  sensitiveNote,
  sightingsReason,
  stepLabel,
  WW_SEASON_LABEL,
  WW_SEASONS,
  type WwEffortFile,
  type WwFile,
  type WwSeason,
  whereReason,
} from "@parava/shared";
import type { Map as MapLibreMap } from "maplibre-gl";
import { onMount, type Snippet, tick } from "svelte";
import type { Arrivals } from "../lib/arrival";
import { MAP_OPTIONS, tuneBasemap } from "../lib/basemap";
import {
  INDIA_LABELS,
  INDIA_LINES,
  indiaStyle,
  loadIndiaRings,
  lockToIndia,
  outlineInIndia,
} from "../lib/india-only";
import type { BirdPlaces, PlaceState } from "../lib/places";
import {
  addWwLayers,
  cellsGeoJson,
  currentTheme,
  hasRangeFor,
  INDIA_BOUNDS,
  loadEffort,
  loadRange,
  loadWw,
  movementGeoJson,
  NEUTRAL,
  rangeSeasonsFor,
  STEP_COLORS,
  setWwData,
  type Theme,
  WW_IDS,
} from "../lib/ww-map";
import {
  addPlaceLayers,
  loadArea,
  type Place,
  placeOf,
  setPlaceData,
  sharesIn,
  squaresIn,
} from "../lib/ww-place";
import Loader from "./Loader.svelte";
import SpeciesPlaces from "./SpeciesPlaces.svelte";
import SpeciesSeenMap from "./SpeciesSeenMap.svelte";
import SpeciesWhen from "./SpeciesWhen.svelte";

let {
  code,
  name,
  taxonId,
  status,
  loaded,
  years,
  total,
  sensitive,
  rangeEntry,
  rangesLoaded,
  states,
  arrivals,
  places,
  children,
}: {
  code: string;
  name: string;
  /** Our species id, to find the bird in a district's calendar. */
  taxonId: string;
  status: string | null;
  /** The EBD summaries exist (where-when/index.json). */
  loaded: boolean;
  years: [number, number] | null;
  /** Checklists reporting the bird (from the index; 0 none). */
  total: number;
  sensitive: SensitiveRule[] | undefined;
  rangeEntry: RangeIndexEntry | null;
  /** The S&T ranges have been built (ranges/index.json). */
  rangesLoaded: boolean;
  states: { code: string; name: string }[];
  /** Usual arrival and departure by place; null for birds with none (residents, few reports). */
  arrivals: Arrivals | null;
  /** Its states and districts, for the list under the dial; null when not known. */
  places: BirdPlaces | null;
  /** "Can you find me?" (birds with enough reports), under the chart or, without one, the notes. */
  children?: Snippet;
} = $props();

const input: SightingsInput = $derived({ loaded, years, total, status, sensitive });
const baseReason = $derived(sightingsReason(input));
const rangeWhy = $derived(
  rangeReason(rangesLoaded ? (rangeEntry ? { [code]: rangeEntry } : {}) : null, code),
);
const hasSightings = $derived(baseReason === null);
/** A friendly title for the notice box that holds baseReason. */
const baseTitle = $derived.by(() => {
  if (sensitive && sensitiveEffect(sensitive).whole) return "Sorry, this bird is kept hidden";
  if (!loaded) return "Sorry, not here yet";
  return (total ?? 0) === 0 ? "Oops, no sightings to show" : "Oops, too few sightings";
});
const hasRange = $derived(rangeWhy === null);
const hiddenNote = $derived(
  sensitive ? sensitiveNote(sensitive, (c) => states.find((s) => s.code === c)?.name ?? c) : null,
);

let file = $state<WwFile | null>(null);
let effort = $state<WwEffortFile | null>(null);
let range = $state<RangeFile | null>(null);
let status_ = $state<"idle" | "loading" | "ok" | "error">("idle");
let mapState = $state<"none" | "loading" | "ok" | "nomap" | "error">("none");
let season = $state<WwSeason>("all");
let showRange = $state(true);
let showMove = $state(true);
/** The map's view, switched at its foot as on Google Maps: the long-term grid, or the places
 *  it was reported lately on the full basemap (SpeciesSeenMap.svelte). */
let view = $state<"grid" | "places">("grid");
/** The state and district picked in the list under the dial. */
let region = $state("");
let district = $state("");
/** Their shape on the map; null for all of India. Kept until the next one has loaded. */
let place = $state.raw<Place | null>(null);
let placeFailed = $state(false);
/** Every district, by state. */
let districtStates = $state.raw<PlaceState[]>([]);
let theme = $state<Theme>("light");
let card = $state<HTMLElement>();
let container: HTMLDivElement | undefined = $state();
let map: MapLibreMap | undefined;
/** The map's frame: it opens as a popover (top layer) for the full-screen view. */
let mapBox: HTMLDivElement | undefined = $state();
/** India's boundary: the map's land, and what the modelled range is cut to. */
let india = $state.raw<number[][][] | null>(null);

const shares = $derived(file && effort ? cellShares(file, effort, season) : null);
const whereWhy = $derived(hasSightings && shares ? whereReason(input, shares) : baseReason);
/** The squares in the place picked, and what is drawn in them. */
const squares = $derived(
  place && file && effort
    ? squaresIn(
        place.rings,
        (file.effort ?? effort).cells.map((c) => c[0]),
      )
    : null,
);
/** Whether any bird trip saw it in the district picked or the squares it shares; null: not known. */
const seenNear = $derived(
  district && place && !place.noShape && squares && file && effort
    ? cellShares(file, effort, "all", 1).shown.some((c) => c.det > 0 && squares.has(c.cell))
    : null,
);
const drawn = $derived(shares && squares ? sharesIn(shares, squares) : shares);

$effect(() => {
  const [state, dist] = [region, district];
  placeFailed = false;
  if (!state) {
    place = null;
    return;
  }
  let current = true;
  loadArea(state).then((f) => {
    if (!current) return;
    place = f && placeOf(f, dist);
    placeFailed = !f;
  });
  return () => {
    current = false;
  };
});
/** Zoom to the place picked, clear of the legend when that lies over the map. */
function focusPlace(animate: boolean) {
  if (!map) return;
  const legend = container?.parentElement?.querySelector<HTMLElement>(".ww-legend");
  const over = legend && getComputedStyle(legend).position === "absolute";
  const right = place && over ? legend.offsetWidth + 64 : 24;
  map.fitBounds(place?.bounds ?? INDIA_BOUNDS, {
    padding: place ? { top: 24, bottom: 24, left: 24, right } : 12,
    maxZoom: 9,
    animate,
  });
}
$effect(() => {
  void place;
  focusPlace(true);
});

onMount(() => {
  // Phones and tablets: no "How it moves" line or its switch (hidden in the CSS)
  if (matchMedia("(max-width: 59.99rem)").matches) showMove = false;
  // The map sits on a light (sage) card, so it takes the card's colours, not the page's
  theme = card && getComputedStyle(card).colorScheme === "light" ? "light" : currentTheme();
  // Opened from the Districts page with a place picked there: "?state=IN-KA&district=IN-KA-MY"
  const asked = new URLSearchParams(location.search);
  const askedState = asked.get("state") ?? "";
  if (hasSightings && /^[A-Z]{2}-[A-Z0-9]+$/.test(askedState)) {
    region = askedState;
    const d = asked.get("district") ?? "";
    district = d.startsWith(`${askedState}-`) ? d : "";
  }
  if (hasSightings)
    fetch("/species/districts.json")
      .then((r) => (r.ok ? r.json() : []))
      .then((d: PlaceState[]) => {
        districtStates = d;
      })
      .catch(() => {});
  if (!hasSightings && !hasRange) return;
  status_ = "loading";
  (async () => {
    const [f, e, r] = await Promise.all([
      hasSightings ? loadWw(code) : Promise.resolve(null),
      hasSightings ? loadEffort() : Promise.resolve(null),
      hasRange ? loadRange(code) : Promise.resolve(null),
    ]);
    if (hasSightings && (!f || !e)) {
      status_ = "error";
    } else status_ = "ok";
    file = f;
    effort = e;
    range = r;
    await drawMap();
  })();
  return () => map?.remove();
});

/** Draw India in the theme's colours, then the bird's layers. */
function applyStyle() {
  if (!map || !india) return;
  map.setStyle(indiaStyle(theme, india, states), { diff: false });
  map.once("style.load", () => {
    if (!map) return;
    addWwLayers(map, theme, INDIA_LABELS, { thin: "box" });
    // India's lines over the squares, under the range and the movement line
    for (const id of INDIA_LINES) map.moveLayer(id, `${WW_IDS.range}-halo`);
    addPlaceLayers(map, theme, INDIA_LINES[0]);
    update();
  });
}

async function drawMap() {
  if (!(file && effort) && !range) return;
  mapState = "loading";
  const rings = loadIndiaRings();
  const ml = await Promise.all([
    import("maplibre-gl"),
    import("maplibre-gl/dist/maplibre-gl-worker.mjs?url"),
    import("maplibre-gl/dist/maplibre-gl.css"),
  ]).catch(() => null);
  if (!ml || !document.createElement("canvas").getContext("webgl2")) {
    mapState = "nomap";
    return;
  }
  india = await rings;
  if (!india) {
    mapState = "error";
    return;
  }
  mapState = "ok";
  await tick();
  if (!container) return;
  const [{ Map: MapLibre, NavigationControl, setWorkerUrl }, worker] = ml;
  setWorkerUrl(worker.default);
  map = new MapLibre({
    ...MAP_OPTIONS,
    container,
    bounds: INDIA_BOUNDS,
    attributionControl: false, // credited under the map
  });
  map.addControl(new NavigationControl({ showCompass: false }), "top-right");
  addMapButtons();
  tuneBasemap(map);
  lockToIndia(map, INDIA_BOUNDS);
  map.on("resize", () => {
    if (!map) return;
    lockToIndia(map, INDIA_BOUNDS);
    if (place) focusPlace(false);
  });
  if (place) focusPlace(false);
  applyStyle();
}

const ICON = {
  fit: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="1.5" fill="currentColor"/><path d="M12 2v4M12 18v4M2 12h4M18 12h4"/></svg>',
  open: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/></svg>',
  close: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5"/></svg>',
};

/**
 * Two buttons in the zoom group: "fit" between + and − (back to the place picked, or all of
 * India, centred), and "full screen" under them. Full screen opens the map's frame as a popover
 * over the page, which is blurred behind it; Esc, a tap outside or the button closes it, and
 * the page stays where it was. Both are shown on phones only (CSS).
 */
function addMapButtons() {
  if (!container) return;
  const make = (cls: string, label: string, icon: string, onclick: () => void) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = `ww-ctrl ${cls}`;
    b.title = label;
    b.setAttribute("aria-label", label);
    b.innerHTML = icon;
    b.addEventListener("click", onclick);
    return b;
  };
  container
    .querySelector(".maplibregl-ctrl-zoom-in")
    ?.after(make("ww-ctrl--fit", "Fit the map", ICON.fit, () => focusPlace(true)));
  if (!mapBox || !("showPopover" in HTMLElement.prototype)) return;
  const box = mapBox;
  const full = make("ww-ctrl--full", "Full screen", ICON.open, () => {
    if (box.matches(":popover-open")) box.hidePopover();
    else {
      box.popover = "auto";
      box.showPopover();
    }
  });
  container.querySelector(".maplibregl-ctrl-zoom-out")?.after(full);
  box.addEventListener("toggle", (e) => {
    const open = (e as ToggleEvent).newState === "open";
    if (!open) box.removeAttribute("popover");
    document.documentElement.style.overflow = open ? "hidden" : "";
    const label = open ? "Exit full screen" : "Full screen";
    full.title = label;
    full.setAttribute("aria-label", label);
    full.setAttribute("aria-pressed", String(open));
    full.innerHTML = open ? ICON.close : ICON.open;
    requestAnimationFrame(() => {
      map?.resize();
      focusPlace(false);
    });
  });
}

function update() {
  if (!map?.getSource(WW_IDS.cells)) return;
  setWwData(map, {
    cells:
      drawn && !whereWhy
        ? cellsGeoJson(drawn, squares ?? undefined)
        : cellsGeoJson({ shown: [], thin: [], thinDet: 0, lists: 0, det: 0 }),
    range: {
      type: "FeatureCollection",
      features: (showRange ? rangeLines : []).map((coordinates) => ({
        type: "Feature",
        geometry: { type: "LineString", coordinates },
        properties: {},
      })),
    },
    movement: movementGeoJson(showMove && canMove ? (file?.movement ?? null) : null),
  });
  setPlaceData(map, place);
}

$effect(() => {
  // Redraw when the season, the place or the toggles change
  void [season, showRange, showMove, drawn, rangeLines, place, canMove];
  update();
});

/** The movement line is for the whole year and all of India. */
const canMove = $derived(Boolean(file?.movement.ok) && season === "all" && !place);
const stepColors = $derived(STEP_COLORS[theme]);
const neutral = $derived(NEUTRAL[theme]);
/** How far a line reaches, in degrees, the longer way. */
const extent = (line: number[][]) =>
  Math.max(
    ...[0, 1].map((k) => {
      let lo = Number.POSITIVE_INFINITY;
      let hi = Number.NEGATIVE_INFINITY;
      for (const p of line) {
        lo = Math.min(lo, p[k] as number);
        hi = Math.max(hi, p[k] as number);
      }
      return hi - lo;
    }),
  );
/** The season's modelled range as outlines, each season's cut to India, or to the place picked. */
const rangeLines = $derived.by(() => {
  const borders = place?.rings ?? india;
  if (!range || !borders) return [];
  const keep = rangeSeasonsFor(season);
  const lines = range.ranges
    .filter((r) => keep.includes(r.season))
    .flatMap((r) => outlineInIndia(r.coords, borders));
  if (place) return lines;
  // Dots round an islet run into a blot, so those go, unless they are all the range there is
  const big = lines.filter((l) => extent(l) > 0.6);
  return big.length ? big : lines;
});
// Until the map loads, the index says whether there is a range; then, whether any is in view
const rangeOnMap = $derived(
  hasRange && hasRangeFor(rangeEntry, season) && (!range || !india || rangeLines.length > 0),
);
</script>

<section class="ww" aria-labelledby="ww-title">
  <!-- The tab already names this section, so the heading is for screen readers only -->
  <h2 id="ww-title" class="visually-hidden">Where and when in India</h2>
  {#if baseReason}
    <div class="ww-notice" role="status">
      <svg class="ww-notice__icon" viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
        <circle cx="12" cy="12" r="10" fill="none" stroke="currentColor" stroke-width="2" />
        <path d="M12 7v6" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" />
        <circle cx="12" cy="16.8" r="1.3" fill="currentColor" />
      </svg>
      <div>
        <p class="ww-notice__title">{baseTitle}</p>
        <p class="ww-notice__text">{baseReason}</p>
      </div>
    </div>
  {/if}
  {#if !baseReason && hiddenNote}<p class="ww-note">{hiddenNote}</p>{/if}

  {#if hasSightings || hasRange}
    <div class="ww-grid" class:ww-grid--one={!hasSightings}>
      <div class="ww-card theme-light" bind:this={card}>
        <h3 class="visually-hidden">Where</h3>
        {#if hasSightings}
          <fieldset class="ww-seasons" disabled={view === "places"} title={view === "places" ? "Seasons are for the grid view" : undefined}>
            <legend class="visually-hidden">Season</legend>
            {#each ["all", ...WW_SEASONS] as const as s (s)}
              <label class:ww-on={season === s}>
                <input type="radio" name={`ww-season-${code}`} value={s} bind:group={season} />
                <span class="ww-season">{WW_SEASON_LABEL[s].name}</span>
                <span class="ww-months">{WW_SEASON_LABEL[s].months}</span>
              </label>
            {/each}
          </fieldset>
        {/if}
        {#snippet viewSwitch(where: string)}
          <button
            type="button"
            class="ww-view {where}"
            class:ww-view--grid={view === "places"}
            aria-pressed={view === "places"}
            aria-label={view === "grid" ? "Show the places it was seen lately" : "Show the grid of sightings"}
            onclick={() => (view = view === "grid" ? "places" : "grid")}
          >
            <span class="ww-view-pic" aria-hidden="true"></span>
            <span class="ww-view-name">{view === "grid" ? "Places" : "Grid"}</span>
          </button>
        {/snippet}
        <div class="ww-map" bind:this={mapBox}>
          {#if mapState === "ok"}
            <div class="ww-frame">
              <div class="ww-stage">
                <div class="ww-canvas" bind:this={container}></div>
                {#if view === "places"}
                  <SpeciesSeenMap {code} {name} {region} bounds={place?.bounds ?? null} />
                {/if}
                <!-- The other view, as a small picture of it, bottom left (as on Google Maps) -->
                {@render viewSwitch("ww-view--stage")}
              </div>
              {#if view === "grid" && ((hasSightings && !whereWhy) || hasRange || canMove)}
                <ul class="ww-legend">
                  {#if hasSightings && !whereWhy}
                  <!-- Phones, with the key as a strip under the map: the switch sits beside the
                       sightings scale here instead of over the map (the one there is hidden) -->
                  <li class="ww-view-li">{@render viewSwitch("ww-view--legend")}</li>
                  <li class="ww-scale">
                    <strong>Sightings</strong>
                    <span>Rarely</span>
                    <span class="ww-ramp">
                      {#each SHARE_STEPS as _, i (i)}
                        <span class="ww-swatch" style:background={stepColors[i]} title={`${stepLabel(i)} of checklists`}></span>
                      {/each}
                    </span>
                    <span>Often</span>
                  </li>
                  <li><span class="ww-swatch ww-swatch--zero" style:--dot={neutral.zero}></span>Not seen</li>
                  <li>
                    <span class="ww-swatch ww-swatch--box" style:border-color={neutral.box}></span>Not enough data
                  </li>
                  {/if}
                  {#if hasRange}
                    <li class="ww-toggle">
                      <label class="ww-check" title={rangeOnMap ? undefined : `No expected range in ${place ? "this place" : "India"} for this season`}>
                        <input type="checkbox" bind:checked={showRange} disabled={!rangeOnMap} />
                        Expected range<span class="ww-line ww-dash"></span>
                      </label>
                    </li>
                  {/if}
                  {#if canMove}
                    <li class="ww-toggle ww-toggle--move">
                      <label class="ww-check">
                        <input type="checkbox" bind:checked={showMove} />
                        How it moves<span class="ww-line"></span>
                      </label>
                    </li>
                  {/if}
                </ul>
              {/if}
            </div>
          {:else if mapState === "nomap"}
            <p class="ww-msg">This browser can't draw the map (it needs WebGL).</p>
          {:else if status_ === "error" || mapState === "error"}
            <p class="ww-msg">Couldn't load the map data. Try again later.</p>
          {:else}
            <p class="ww-msg" role="status"><Loader label="Loading the map…" /></p>
          {/if}
        </div>
        {#if hasSightings && whereWhy}
          <p class="ww-note">{whereWhy}</p>
        {/if}
        {#if placeFailed}
          <p class="ww-note">Couldn't load this place's outline, so the map shows all of India.</p>
        {:else if place?.noShape}
          <p class="ww-note">There is no outline for this district, so the map shows its state.</p>
        {/if}
      </div>

      {#if hasSightings}
        <div>
          <SpeciesWhen
            {name}
            {taxonId}
            {status}
            {input}
            {file}
            {effort}
            {states}
            {arrivals}
            failed={status_ === "error"}
            {region}
            {district}
            {theme}
            {districtStates}
          />
          <SpeciesPlaces places={places ?? { states: [], districts: [] }} {states} {districtStates} {file} {years} {seenNear} bind:region bind:district />
          {@render children?.()}
        </div>
      {/if}
    </div>
  {/if}
  {#if !hasSightings}{@render children?.()}{/if}
</section>

<style>
  .ww h3 {
    margin: 0;
    font-size: 1.05rem;
  }
  .ww-grid {
    display: grid;
    gap: var(--space-4);
  }
  @media (min-width: 64rem) {
    .ww-grid:not(.ww-grid--one) {
      grid-template-columns: var(--species-split); /* the same as "Meet the bird" (global.css) */
    }
  }
  .ww-seasons {
    display: grid;
    grid-template-columns: repeat(5, minmax(0, 1fr));
    flex: none;
    box-sizing: border-box;
    height: 2.875rem;
    border: 1px solid var(--color-border-strong);
    border-radius: var(--radius);
    min-width: 0;
    padding: 0;
    margin: 0 0 var(--space-2);
    overflow: hidden;
  }
  .ww-seasons label {
    position: relative;
    display: grid;
    align-content: center;
    padding: 0 0.2rem;
    text-align: center;
    line-height: 1.25;
    cursor: pointer;
  }
  .ww-seasons label + label {
    border-left: 1px solid var(--color-border);
  }
  .ww-season {
    font-size: 0.9rem;
    font-weight: 600;
  }
  .ww-months {
    font-size: 0.75rem;
    color: var(--color-text-muted);
  }
  @media (max-width: 30rem) {
    .ww-season {
      font-size: 0.8rem;
    }
    .ww-months {
      font-size: 0.7rem;
    }
  }
  .ww-on .ww-months {
    color: inherit;
  }
  .ww-seasons input {
    position: absolute;
    opacity: 0;
    pointer-events: none;
  }
  .ww-seasons label.ww-on {
    background: var(--color-text);
    color: var(--color-background);
  }
  .ww-seasons label:has(input:focus-visible) {
    outline: 2px solid var(--color-focus);
    outline-offset: -2px;
  }
  .ww-check input {
    margin: 0;
    accent-color: var(--color-text);
  }
  .ww-check {
    cursor: pointer;
    display: inline-flex;
    gap: 0.4rem;
    align-items: center;
  }
  .ww-check:has(:disabled) {
    opacity: 0.5;
  }
  .ww-map {
    position: relative;
    height: min(30rem, 70vw);
    min-height: 23rem;
    border: 1px solid var(--color-border);
    border-radius: var(--radius);
    overflow: hidden;
    container-type: size;
  }
  .ww-frame {
    position: relative;
    display: flex;
    flex-direction: column;
    height: 100%;
  }
  .ww-stage {
    position: relative;
    flex: 1;
    min-height: 0;
  }
  .ww-canvas {
    position: absolute;
    inset: 0;
  }
  /* The view switch: a small square picture of the other view with its name along the foot,
     white-edged and raised, at the map's bottom left, as on Google Maps */
  .ww-view {
    position: absolute;
    z-index: 3;
    left: 10px;
    bottom: 10px;
    display: flex;
    flex-direction: column;
    justify-content: flex-end;
    width: 4.25rem;
    height: 4.25rem;
    padding: 0;
    overflow: hidden;
    border: 2px solid var(--white);
    border-radius: var(--radius);
    background: none;
    box-shadow: 0 1px 4px rgb(0 0 0 / 0.35);
    cursor: pointer;
  }
  .ww-view:hover {
    box-shadow: 0 2px 8px rgb(0 0 0 / 0.45);
  }
  .ww-view:focus-visible {
    outline: 3px solid var(--color-focus);
    outline-offset: 1px;
  }
  /* The places view: land with a river, a road and the green dots */
  .ww-view-pic {
    position: absolute;
    inset: 0;
    background:
      radial-gradient(circle at 30% 35%, #1f7a4d 0 3px, #fff 3px 4.5px, transparent 4.5px),
      radial-gradient(circle at 68% 28%, #1f7a4d 0 3px, #fff 3px 4.5px, transparent 4.5px),
      radial-gradient(circle at 55% 58%, #1f7a4d 0 3px, #fff 3px 4.5px, transparent 4.5px),
      linear-gradient(115deg, transparent 46%, #fff 46% 52%, transparent 52%),
      linear-gradient(35deg, transparent 60%, #9cc8e8 60% 66%, transparent 66%),
      #e4ecd9;
  }
  /* The grid view: squares in the map's greens */
  .ww-view--grid .ww-view-pic {
    background:
      linear-gradient(#fff 0 0) 0 0 / 100% 1px,
      repeating-linear-gradient(90deg, transparent 0 13px, #fff 13px 14px),
      repeating-linear-gradient(0deg, transparent 0 13px, #fff 13px 14px),
      conic-gradient(from 90deg at 50% 50%, #3fae7a 25%, #1f7a4d 0 50%, #8fd3b0 0 75%, #2c9463 0);
  }
  .ww-view-name {
    position: relative;
    padding: 0.15rem 0;
    background: rgb(0 0 0 / 0.6);
    color: var(--white);
    font-size: 0.7rem;
    font-weight: 600;
    line-height: 1.2;
    text-align: center;
  }
  .ww-seasons:disabled {
    opacity: 0.5;
  }
  .ww-seasons:disabled label {
    cursor: default;
  }
  /* On a small map a strip along the foot of the frame, so it covers none of India */
  .ww-legend {
    list-style: none;
    margin: 0;
    padding: var(--space-2);
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    gap: 0.3rem var(--space-3);
    border-top: 1px solid var(--color-border);
    background: var(--color-background);
    font-size: 0.8rem;
    line-height: 1.3;
  }
  /* The heading, the bar, then its two ends named under it */
  .ww-legend .ww-scale {
    flex-basis: 100%;
    display: grid;
    grid-template-columns: auto auto;
    justify-content: space-between;
    gap: 0.2rem 1.5rem;
  }
  .ww-legend .ww-scale strong {
    grid-column: 1 / -1;
    text-align: center;
  }
  .ww-legend .ww-ramp {
    grid-row: 2;
    grid-column: 1 / -1;
  }
  .ww-legend .ww-ramp .ww-swatch {
    flex: 1;
  }
  /* With room, a box over the empty space north-east of India, beside the zoom buttons */
  @container (min-width: 28rem) and (min-height: 22rem) {
    .ww-legend {
      position: absolute;
      z-index: 2;
      top: 10px;
      right: 49px;
      display: grid;
      gap: 0.2rem;
      padding: 0.4rem 0.75rem;
      border: 1px solid var(--color-border);
      border-radius: var(--radius);
    }
  }
  .ww-msg {
    padding: var(--space-3);
    margin: 0;
  }
  .ww-legend li:not(.ww-scale) {
    display: flex;
    align-items: center;
    gap: 0.4rem;
  }
  .ww-ramp {
    display: inline-flex;
    gap: 2px;
    overflow: hidden;
    border-radius: 1rem;
  }
  .ww-ramp .ww-swatch {
    width: 1.1rem;
    height: 0.5rem;
    border-radius: 0;
  }
  /* Phones and tablets: no sage card round the map, so the map gets its full width. The card
     keeps its light colours (the map reads them to draw itself); only the words on the dark page
     around the map (the seasons, the notes) take the page's dark colours. */
  @media (max-width: 59.99rem) {
    .ww-card {
      padding: 0;
    }
    .ww-card::before,
    .ww-card::after {
      display: none;
    }
    /* The map shows through to what is behind it: the card's sage, now on the map itself */
    .ww-map {
      background: var(--color-surface);
    }
    .ww-card > :is(.ww-seasons, .ww-note) {
      --color-background: var(--ink);
      --color-text: var(--white);
      --color-text-muted: var(--text-muted);
      --color-border: var(--border);
      --color-border-strong: var(--line-dark-strong);
      --color-focus: var(--yellow);
      color: var(--color-text);
    }
  }
  @media (max-width: 59.99rem) {
    .ww-legend li.ww-toggle--move {
      display: none;
    }
  }
  /* The view switch's second copy, in the key: only on phones when the key is a strip */
  .ww-legend li.ww-view-li.ww-view-li {
    display: none;
  }
  @media (max-width: 59.99rem) {
    @container not ((min-width: 28rem) and (min-height: 22rem)) {
      .ww-legend li.ww-view-li.ww-view-li {
        display: block;
        flex: none;
      }
      .ww-legend .ww-view--legend {
        position: relative; /* its picture fills it, not the map */
        inset: auto;
        width: 4.5rem;
        height: 4.5rem;
      }
      /* The scale fills the rest of the first row, so "Not seen" drops to the next one,
         beside "Not enough data" */
      .ww-legend .ww-view-li + .ww-scale {
        flex: 1 1 calc(100% - 4.5rem - var(--space-3) - 1px);
        align-self: center;
      }
      .ww-stage:has(~ .ww-legend .ww-view-li) .ww-view--stage {
        display: none;
      }
    }
  }
  /* The map's own buttons (fit, full screen): phones and tablets only */
  .ww-canvas :global(.ww-ctrl) {
    display: none;
  }
  @media (max-width: 59.99rem) {
    .ww-canvas :global(.ww-ctrl) {
      display: grid;
      place-items: center;
    }
  }
  .ww-canvas :global(.ww-ctrl svg) {
    width: 17px;
    height: 17px;
    fill: none;
    stroke: currentColor;
    stroke-width: 2;
    stroke-linecap: round;
    stroke-linejoin: round;
  }
  .ww-canvas :global(.ww-ctrl) {
    color: #333;
  }
  /* Full screen: the frame floats over the page (top layer), the page blurred behind it.
     The popover's own default look (centred, bordered, padded) is undone first. */
  .ww-map[popover] {
    display: block;
    inset: auto;
    width: auto;
    margin: 0;
    padding: 0;
    color: inherit;
    background: var(--color-surface);
  }
  .ww-map:popover-open {
    position: fixed;
    inset: var(--space-3);
    z-index: 1000;
    width: auto;
    height: auto;
    min-height: 0;
    box-shadow: 0 20px 60px rgb(0 0 0 / 0.5);
  }
  .ww-map::backdrop {
    background: rgb(0 0 0 / 0.45);
    -webkit-backdrop-filter: blur(10px);
    backdrop-filter: blur(10px);
  }
  /* The zoom buttons, in the key's style */
  .ww-canvas :global(.maplibregl-ctrl-group) {
    border: 1px solid var(--color-border);
    border-radius: var(--radius);
    box-shadow: none;
  }
  .ww-swatch {
    width: 0.9rem;
    height: 0.9rem;
    flex: none;
    border-radius: 2px;
  }
  .ww-swatch--zero {
    border: 1px solid var(--color-border);
    background: radial-gradient(circle, var(--dot) 1.2px, transparent 1.7px) center / 50% 50%;
  }
  .ww-swatch--box {
    border: 1px solid;
  }
  .ww-line {
    width: 1.2rem;
    border-top: 2px solid currentColor;
    flex: none;
  }
  .ww-dash {
    border-top-style: dotted;
  }
  .ww-note {
    margin: 0 0 var(--space-2);
  }
  /* Notice box: why there is no map or chart (too few records and the like) */
  .ww-notice {
    display: flex;
    align-items: flex-start;
    gap: var(--space-2);
    margin: 0 0 var(--space-3);
    padding: var(--space-3);
    border: 1px solid color-mix(in srgb, var(--saffron) 55%, transparent);
    border-left-width: 4px;
    border-left-color: var(--saffron);
    border-radius: 0.5rem;
    background: color-mix(in srgb, var(--saffron) 10%, var(--color-background));
    color: var(--color-text);
  }
  .ww-notice__icon {
    flex: none;
    margin-top: 0.1rem;
    color: var(--saffron);
  }
  .ww-notice__title {
    margin: 0 0 0.25rem;
    font-weight: 700;
  }
  .ww-notice__text {
    margin: 0;
    color: var(--color-text-muted);
  }
  .ww-map + .ww-note {
    margin-top: var(--space-2);
  }
  /* On a laptop the section fills its tab: the map takes the height that is left */
  @media (min-width: 64rem) and (min-height: 34rem) {
    .ww {
      display: flex;
      flex-direction: column;
      overflow-y: auto;
      scrollbar-width: thin;
    }
    .ww > :global(*) {
      flex-shrink: 0;
    }
    .ww-grid {
      flex-grow: 1;
    }
    .ww-grid > div {
      display: flex;
      flex-direction: column;
    }
    .ww-map {
      flex: 1;
      height: auto;
    }
  }
  .visually-hidden {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip: rect(0 0 0 0);
  }
</style>
