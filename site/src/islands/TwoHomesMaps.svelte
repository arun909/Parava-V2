<script lang="ts">
/**
 * The winter and summer maps of "Two homes" (range_season) on the species page: 25 km squares
 * coloured by the share of outings reporting the bird in each season, with the same layers and
 * colours as "Where and when in India" (lib/ww-map.ts). The squares come from the bird's eBird
 * bundle, fetched when the section is near the screen (client:visible).
 */
import {
  type CellShares,
  RANGE_SEASONS,
  type RangeSeason,
  type RangeSeasonPlace,
  type RangeSeasonResult,
  SHARE_STEPS,
  stepLabel,
  WW_MIN,
} from "@parava/shared";
import type { Map as MapLibreMap } from "maplibre-gl";
import { onMount, tick } from "svelte";
import { BASEMAP_STYLE, MAP_OPTIONS, tuneBasemap } from "../lib/basemap";
import { addBorders, BORDERS_ATTRIBUTION } from "../lib/borders";
import { loadEbd } from "../lib/ebd-client";
import {
  addWwLayers,
  cellsGeoJson,
  currentTheme,
  INDIA_BOUNDS,
  movementGeoJson,
  NEUTRAL,
  rangeGeoJson,
  STEP_COLORS,
  setWwData,
  type Theme,
} from "../lib/ww-map";
import Loader from "./Loader.svelte";

let { slug, name }: { slug: string; name: string } = $props();

const TITLE: Record<RangeSeason, string> = {
  winter: "Winter (December–February)",
  summer: "Summer (May–August)",
};

let mapState = $state<"loading" | "ok" | "nomap" | "error">("loading");
let theme = $state<Theme>("light");
const containers: Partial<Record<RangeSeason, HTMLDivElement>> = $state({});
const maps: MapLibreMap[] = [];
let gone = false;

/** Squares reporting the bird: a share where there are enough outings, else an outline. */
function shares(places: RangeSeasonPlace[]): CellShares {
  const out: CellShares = { shown: [], thin: [], thinDet: 0, lists: 0, det: 0 };
  for (const [cell, lists, det] of places) {
    if (lists < WW_MIN.cellLists || det === 0) {
      out.thin.push(cell);
      out.thinDet += det;
    } else {
      out.shown.push({ cell, lists, det, share: det / lists });
      out.lists += lists;
      out.det += det;
    }
  }
  return out;
}

async function draw() {
  const bundle = await loadEbd(slug);
  const result = bundle?.features.range_season?.result as RangeSeasonResult | undefined;
  if (!result) {
    mapState = "error";
    return;
  }
  const ml = await Promise.all([
    import("maplibre-gl"),
    import("maplibre-gl/dist/maplibre-gl-worker.mjs?url"),
    import("maplibre-gl/dist/maplibre-gl.css"),
  ]).catch(() => null);
  if (!ml || !document.createElement("canvas").getContext("webgl2")) {
    mapState = "nomap";
    return;
  }
  mapState = "ok";
  await tick();
  if (gone) return;
  const [{ Map: MapLibre, NavigationControl, setWorkerUrl }, worker] = ml;
  setWorkerUrl(worker.default);
  for (const season of RANGE_SEASONS) {
    const container = containers[season];
    if (!container) continue;
    const map = new MapLibre({
      ...MAP_OPTIONS,
      container,
      style: BASEMAP_STYLE,
      bounds: INDIA_BOUNDS,
      fitBoundsOptions: { padding: 10 },
      attributionControl: {
        compact: true,
        customAttribution: `Sightings: eBird Basic Dataset, Cornell Lab of Ornithology · ${BORDERS_ATTRIBUTION}`,
      },
    });
    maps.push(map);
    map.addControl(new NavigationControl({ showCompass: false }), "top-right");
    map.once("style.load", () => {
      tuneBasemap(map);
      addBorders(map);
      const labels = map.getStyle().layers?.find((l) => l.type === "symbol")?.id;
      addWwLayers(map, theme, labels);
      setWwData(map, {
        cells: cellsGeoJson(shares(result.cells[season])),
        range: rangeGeoJson(null, "all"),
        movement: movementGeoJson(null),
      });
    });
  }
}

onMount(() => {
  theme = currentTheme();
  draw();
  return () => {
    gone = true;
    for (const m of maps) m.remove();
  };
});
</script>

<div class="th-maps">
  {#each RANGE_SEASONS as season (season)}
    <figure>
      <figcaption>{TITLE[season]}</figcaption>
      <div class="th-map">
        {#if mapState === "ok"}
          <div
            class="th-canvas"
            role="region"
            aria-label={`Map of where the ${name} is reported in ${season}`}
            bind:this={containers[season]}
          ></div>
        {:else if mapState === "nomap"}
          <p>This browser can't draw the map (it needs WebGL).</p>
        {:else if mapState === "error"}
          <p>Couldn't load the map data. Try again later.</p>
        {:else}
          <p role="status"><Loader label="Loading the map…" /></p>
        {/if}
      </div>
    </figure>
  {/each}
</div>
<ul class="th-key">
  <li>Share of outings reporting it:</li>
  {#each SHARE_STEPS as _, i (i)}
    <li><span class="th-swatch" style:background={STEP_COLORS[theme][i]}></span>{stepLabel(i)}</li>
  {/each}
  <li>
    <span class="th-swatch th-swatch--thin" style:border-color={NEUTRAL[theme].thin}></span>Reported, but
    not enough outings for a share
  </li>
  <li>No square: not reported, or nobody looked</li>
</ul>

<style>
  .th-maps {
    display: grid;
    gap: var(--space-3);
  }
  @media (min-width: 48rem) {
    .th-maps {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }
  }
  figure {
    margin: 0;
    min-width: 0;
  }
  figcaption {
    font-weight: 600;
    margin-bottom: var(--space-2);
  }
  .th-map {
    position: relative;
    height: min(26rem, 90vw);
    border: 1px solid var(--color-border);
    background: var(--color-background);
  }
  .th-map p {
    margin: 0;
    padding: var(--space-3);
  }
  .th-canvas {
    position: absolute;
    inset: 0;
  }
  /* On a laptop the maps take the height left in their tab */
  @media (min-width: 64rem) and (min-height: 34rem) {
    .th-maps {
      flex: 1 0 18rem;
    }
    figure {
      display: flex;
      flex-direction: column;
    }
    .th-map {
      flex: 1;
      height: auto;
    }
  }
  .th-key {
    list-style: none;
    margin: var(--space-2) 0;
    padding: 0;
    display: flex;
    flex-wrap: wrap;
    gap: 0.3rem 0.75rem;
    font-size: 0.85rem;
  }
  .th-key li {
    display: inline-flex;
    align-items: center;
    gap: 0.3rem;
  }
  .th-swatch {
    width: 0.9rem;
    height: 0.9rem;
    flex: none;
    border-radius: 2px;
  }
  .th-swatch--thin {
    border: 1px dashed;
  }
</style>
