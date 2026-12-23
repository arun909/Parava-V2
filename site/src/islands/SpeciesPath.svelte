<script lang="ts">
/**
 * The species page's "Show migration path": a button beside the migratory status that opens
 * a dialog with the bird's eBird Status & Trends path (see lib/path-map.ts). Nothing is
 * fetched until it is pressed: then the bird's path file and the map library load.
 *
 * `hasLine` (from paths/index.json at build time) says whether the path line can be drawn or
 * only the ranges, so the button can say which.
 */
import { PATH_CITATION, type PathFile } from "@parava/shared";
import type { Map as MapLibreMap } from "maplibre-gl";
import { tick } from "svelte";
import { BASEMAP_STYLE, MAP_OPTIONS, tuneBasemap } from "../lib/basemap";
import { addBorders, BORDERS_ATTRIBUTION } from "../lib/borders";
import {
  addPathLayers,
  loadPath,
  PATH_ATTRIBUTION,
  PATH_COLORS,
  pathFrame,
  populationWords,
  seasonRows,
  setPathData,
} from "../lib/path-map";
import Loader from "./Loader.svelte";

let { code, name, hasLine }: { code: string; name: string; hasLine: boolean } = $props();

let dialog: HTMLDialogElement;
let container: HTMLDivElement | undefined = $state();
let file = $state<PathFile | null>(null);
let status = $state<"idle" | "loading" | "ok" | "error" | "nomap">("idle");
let map: MapLibreMap | undefined;
const colors = $state({ breeding: "", nonbreeding: "", resident: "" });

async function open() {
  dialog.showModal();
  if (status === "ok" || status === "loading") return;
  status = "loading";
  const [f, ml] = await Promise.all([
    loadPath(code),
    Promise.all([
      import("maplibre-gl"),
      import("maplibre-gl/dist/maplibre-gl-worker.mjs?url"),
      import("maplibre-gl/dist/maplibre-gl.css"),
    ]).catch(() => null),
  ]);
  if (!f) {
    status = "error";
    return;
  }
  file = f;
  Object.assign(colors, PATH_COLORS());
  if (!ml || !document.createElement("canvas").getContext("webgl2")) {
    status = "nomap";
    return;
  }
  status = "ok";
  const [{ Map: MapLibre, NavigationControl, setWorkerUrl }, worker] = ml;
  setWorkerUrl(worker.default);
  // The container is drawn once status is ok
  await tick();
  if (!container) return;
  map = new MapLibre({
    ...MAP_OPTIONS,
    container,
    style: BASEMAP_STYLE,
    bounds: pathFrame(f) ?? [
      [60, 0],
      [110, 50],
    ],
    fitBoundsOptions: { padding: 30 },
    attributionControl: {
      compact: true,
      customAttribution: `${PATH_ATTRIBUTION} · ${BORDERS_ATTRIBUTION}`,
    },
  });
  map.addControl(new NavigationControl({ showCompass: false }), "top-right");
  map.once("style.load", () => {
    if (!map) return;
    tuneBasemap(map);
    addBorders(map);
    const labels = map.getStyle().layers?.find((l) => l.type === "symbol")?.id;
    addPathLayers(map, labels);
    setPathData(map, f);
  });
}

function close() {
  dialog.close();
}

const rows = $derived(file ? seasonRows(file) : []);
const hasRange = (season: string) => file?.ranges.some((r) => r.season === season) ?? false;
</script>

<div class="sp-open">
  <button type="button" class="cbtn cbtn--outline sp-btn" onclick={open} aria-haspopup="dialog">
    {hasLine ? "Show migration path" : "Show breeding and winter areas"}
  </button>
</div>

<dialog
  class="sp-dialog"
  bind:this={dialog}
  aria-labelledby="sp-title"
  onclick={(e) => {
    if (e.target === dialog) close();
  }}
  onclose={() => {
    map?.remove();
    map = undefined;
    if (status === "ok") status = "idle";
  }}
>
  <div class="sp-head">
    <h2 id="sp-title">{name}: where it goes through the year</h2>
    <button type="button" class="sp-close" aria-label="Close" onclick={close}>×</button>
  </div>
  <div class="sp-body">
    <div class="sp-map">
      {#if status === "loading"}
        <p class="sp-msg" role="status"><Loader label="Loading the path…" /></p>
      {:else if status === "error"}
        <p class="sp-msg">Couldn't load the path. Try again later.</p>
      {:else if status === "nomap"}
        <p class="sp-msg">This browser can't draw the map (it needs WebGL). The details are beside it.</p>
      {:else if status === "ok"}
        <div class="sp-canvas" bind:this={container}></div>
      {/if}
    </div>
    {#if file}
      <div class="sp-info">
        <ul class="sp-key">
          {#if hasRange("breeding")}
            <li><span class="sp-swatch" style:background={colors.breeding}></span>Breeding area</li>
          {/if}
          {#if hasRange("nonbreeding")}
            <li><span class="sp-swatch" style:background={colors.nonbreeding}></span>Non-breeding (winter) area</li>
          {/if}
          {#if hasRange("resident")}
            <li><span class="sp-swatch" style:background={colors.resident}></span>Found all year</li>
          {/if}
          {#if file.trust.ok}
            <li><span class="sp-line"></span>Weekly centre of the population, labelled by month</li>
            <li><span class="sp-line sp-dash"></span>Less certain weeks</li>
          {/if}
        </ul>

        {#if file.trust.ok}
          <p class="sp-note">
            The line joins the <strong>average position</strong> of {populationWords(file)}, week by week. It
            shows when and in which direction the birds move, not the exact route any bird flies. Dashed
            weeks rest on fewer birds: most are elsewhere then, or eBird's model for that season is weak.
          </p>
        {:else}
          <p class="sp-note"><strong>No path line for this bird.</strong> {file.trust.reason}</p>
        {/if}

        {#if rows.length}
          <table class="sp-seasons">
            <caption>Seasons</caption>
            <thead>
              <tr><th scope="col">Season</th><th scope="col">Dates</th><th scope="col">Model quality</th></tr>
            </thead>
            <tbody>
              {#each rows as r (r.label)}
                <tr class:sp-failed={!r.pass}>
                  <th scope="row">{r.label}</th>
                  <td>{r.dates}</td>
                  <td>{r.pass ? r.quality : "failed review"}</td>
                </tr>
                {#if r.india}
                  <tr class="sp-india"><td colspan="3">{r.india}</td></tr>
                {/if}
              {/each}
            </tbody>
          </table>
        {/if}

        <p class="sp-source muted">
          Modelled by eBird Status &amp; Trends from eBird checklists (data version {file.version}).
          <a href={`https://science.ebird.org/en/status-and-trends/species/${code}/abundance-map`} rel="noopener" target="_blank">
            See eBird's maps
          </a>.
          <span class="sp-cite">{PATH_CITATION}</span>
        </p>
      </div>
    {/if}
  </div>
</dialog>

<style>
  .sp-open {
    margin-top: var(--space-2);
  }
  .sp-dialog {
    width: min(64rem, calc(100vw - 2rem));
    max-height: calc(100dvh - 2rem);
    padding: 0;
    border: 1px solid var(--color-border);
    background: var(--color-background);
    color: var(--color-text);
  }
  .sp-dialog::backdrop {
    background: rgb(0 0 0 / 0.45);
  }
  .sp-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-2);
    padding: var(--space-2) var(--space-3);
    border-bottom: 1px solid var(--color-border);
  }
  .sp-head h2 {
    margin: 0;
    font-size: 1.1rem;
  }
  .sp-close {
    border: 0;
    background: none;
    color: inherit;
    font-size: 1.6rem;
    line-height: 1;
    cursor: pointer;
  }
  .sp-body {
    display: grid;
    grid-template-columns: 1fr;
    max-height: calc(100dvh - 6rem);
    overflow: auto;
  }
  @media (min-width: 48rem) {
    .sp-body {
      grid-template-columns: minmax(0, 3fr) minmax(16rem, 2fr);
      overflow: hidden;
    }
    .sp-info {
      overflow: auto;
      max-height: calc(100dvh - 6rem);
    }
  }
  .sp-map {
    position: relative;
    min-height: 22rem;
    height: min(34rem, 60dvh);
  }
  .sp-canvas {
    position: absolute;
    inset: 0;
  }
  .sp-msg {
    padding: var(--space-3);
  }
  .sp-info {
    padding: var(--space-3);
    font-size: 0.92rem;
  }
  .sp-key {
    list-style: none;
    margin: 0 0 var(--space-2);
    padding: 0;
    display: grid;
    gap: 0.35rem;
  }
  .sp-key li {
    display: flex;
    align-items: center;
    gap: 0.5rem;
  }
  .sp-swatch {
    width: 1rem;
    height: 0.75rem;
    opacity: 0.7;
    flex: none;
  }
  .sp-line {
    width: 1rem;
    height: 0;
    border-top: 2.5px solid currentColor;
    flex: none;
  }
  .sp-dash {
    border-top-style: dashed;
  }
  .sp-note {
    margin: 0 0 var(--space-2);
  }
  .sp-seasons {
    width: 100%;
    border-collapse: collapse;
    margin-bottom: var(--space-2);
  }
  .sp-seasons caption {
    text-align: left;
    font-weight: 600;
    margin-bottom: 0.25rem;
  }
  .sp-seasons th,
  .sp-seasons td {
    text-align: left;
    padding: 0.3rem 0.4rem 0.3rem 0;
    border-top: 1px solid var(--color-border);
    vertical-align: top;
  }
  .sp-seasons thead th {
    font-weight: 500;
    font-size: 0.8rem;
    border-top: 0;
  }
  .sp-seasons .sp-india td {
    border-top: 0;
    padding-top: 0;
    font-size: 0.85rem;
  }
  .sp-failed {
    opacity: 0.6;
  }
  .sp-source {
    font-size: 0.8rem;
  }
  .sp-cite {
    display: block;
    margin-top: 0.35rem;
  }
</style>
