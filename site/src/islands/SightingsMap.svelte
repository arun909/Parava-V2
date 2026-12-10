<script lang="ts">
/**
 * The Migration page map. Views: migration routes (the monthly centre of a species' range,
 * from GBIF), recent sightings (eBird, last 30 days) and hotspots, by state or by species.
 * Everything shareable is in the URL: ?layer&state&species&days, plus the view in the hash.
 * Reads the exported files under PUBLIC_DATA_URL (locally /data, from db:export-site).
 */
import {
  ebirdChecklistUrl,
  ebirdHotspotUrl,
  type Hotspot,
  type HotspotsFile,
  MONTH_SHORT,
  type PlacesIndex,
  type RecentFile,
  type RouteFile,
  type RouteIndexEntry,
  type RoutePoint,
  type Sighting,
  unpackHotspots,
  unpackRecent,
  unpackRoute,
} from "@parava/shared";
import {
  type GeoJSONSource,
  LngLatBounds,
  type MapGeoJSONFeature,
  Map as MapLibreMap,
  NavigationControl,
  Popup,
  ScaleControl,
  setWorkerUrl,
} from "maplibre-gl";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";
import "maplibre-gl/dist/maplibre-gl.css";
import { onMount } from "svelte";
import {
  DAY_CHOICES,
  escapeHtml,
  filterSightings,
  formatLatLon,
  formatQuery,
  formatWhen,
  groupByLocation,
  hotspotsGeoJson,
  type LocationGroup,
  locationsGeoJson,
  type MapQuery,
  parseQuery,
  recentFileFor,
  routeLegs,
  routePointsGeoJson,
} from "../lib/map-data";

setWorkerUrl(workerUrl);

const DATA = (import.meta.env.PUBLIC_DATA_URL || "/data").replace(/\/$/, "");
const INDIA: [number, number, number, number] = [68, 6.5, 97.5, 37.2];
const LIST_MAX = 100;
const FONT = ["Noto Sans Regular"];

let q = $state<MapQuery>(parseQuery(location.search));
let places = $state<PlacesIndex | null>(null);
let names = $state<Record<string, [string, string]>>({});
let sightings = $state<Sighting[]>([]);
let hotspots = $state<Hotspot[]>([]);
let routeIndex = $state<RouteIndexEntry[]>([]);
let routeFile = $state<RouteFile | null>(null);
let route = $state<RoutePoint[]>([]);
let loading = $state(true);
let notice = $state("");
let speciesInput = $state("");
let mapReady = $state(false);
let noWebgl = $state(false);

let container: HTMLDivElement;
let map: MapLibreMap | undefined;
let popup: Popup | undefined;
// Fit the map to new data only after the user changes what's shown, or when the URL had no view
let fitNext = !location.hash;

const now = new Date();
const nowMonth = now.getMonth() + 1;
const filtered = $derived(filterSightings(sightings, q, now));
const groups = $derived(groupByLocation(filtered));
const stateName = $derived(places?.states.find((s) => s.code === q.state)?.name ?? "");
const districtNames = $derived(
  new Map((places?.districts ?? []).map((d) => [d.code, d.name] as const)),
);
const codeByName = $derived(new Map(Object.entries(names).map(([c, [en]]) => [en, c])));
const speciesName = (code: string) => names[code]?.[0] ?? code;

/** One fetch per file per page view. A missing file is an empty result, not an error. */
const cache = new Map<string, Promise<unknown>>();
function getJson<T>(path: string): Promise<T | null> {
  let p = cache.get(path);
  if (!p) {
    p = fetch(`${DATA}/${path}`).then((r) => {
      if (r.status === 404) return null;
      if (!r.ok) throw new Error(`${path}: HTTP ${r.status}`);
      return r.json();
    });
    cache.set(path, p);
  }
  return p as Promise<T | null>;
}

function set(patch: Partial<MapQuery>) {
  fitNext = true;
  q = { ...q, ...patch };
}

// Keep the URL in step (the hash holds the map view and is left alone)
$effect(() => {
  const url = `${location.pathname}${formatQuery(q)}${location.hash}`;
  history.replaceState(null, "", url);
});

$effect(() => {
  speciesInput = q.species ? speciesName(q.species) : "";
});

// Load what the query needs
$effect(() => {
  const { layer, state, species } = q;
  let stale = false;
  loading = true;
  notice = "";
  (async () => {
    try {
      if (layer === "migration") {
        routeIndex = (await getJson<RouteIndexEntry[]>("routes/index.json")) ?? [];
        const file = species ? await getJson<RouteFile>(`routes/${species}.json`) : null;
        if (stale) return;
        routeFile = file;
        route = file ? unpackRoute(file) : [];
        if (!routeIndex.length) {
          notice = "No migration routes exported yet. Run routes:build, then db:export-site.";
        }
      } else if (layer === "recent") {
        const file = await getJson<RecentFile>(recentFileFor({ layer, state, species, days: 0 }));
        if (stale) return;
        sightings = file ? unpackRecent(file) : [];
        if (!file && !species) {
          notice = "No recent sightings exported yet. Run fetch-recent.ts, then db:export-site.";
        }
      } else {
        const file = state ? await getJson<HotspotsFile>(`hotspots/${state}.json`) : null;
        if (stale) return;
        hotspots = file ? unpackHotspots(file) : [];
      }
    } catch (e) {
      if (!stale) notice = `Couldn't load map data (${(e as Error).message}).`;
    } finally {
      if (!stale) loading = false;
    }
  })();
  return () => {
    stale = true;
  };
});

function source(id: string): GeoJSONSource | undefined {
  return map?.getSource(id) as GeoJSONSource | undefined;
}

// Push data into the map
$effect(() => {
  if (!mapReady || !map) return;
  const showRecent = q.layer === "recent";
  const showRoute = q.layer === "migration";
  source("recent")?.setData(showRecent ? locationsGeoJson(groups) : locationsGeoJson([]));
  source("hotspots")?.setData(hotspotsGeoJson(q.layer === "hotspots" ? hotspots : []));
  source("route-legs")?.setData(routeLegs(showRoute ? route : [], nowMonth));
  source("route-points")?.setData(routePointsGeoJson(showRoute ? route : [], nowMonth));
  const showStates = q.layer === "hotspots" && !q.state;
  source("states")?.setData({
    type: "FeatureCollection",
    features: showStates
      ? (places?.states ?? [])
          .filter((s) => s.bbox && s.nHotspots)
          .map((s, i) => ({
            type: "Feature",
            id: i,
            geometry: {
              type: "Point",
              coordinates: [
                ((s.bbox?.[0] ?? 0) + (s.bbox?.[2] ?? 0)) / 2,
                ((s.bbox?.[1] ?? 0) + (s.bbox?.[3] ?? 0)) / 2,
              ],
            },
            properties: { code: s.code, label: `${s.name}\n${s.nHotspots} hotspots` },
          }))
      : [],
  });
  popup?.remove();
  if (!loading && fitNext) {
    fitNext = false;
    fitToData();
  }
});

function fitToData() {
  if (!map) return;
  const st = places?.states.find((s) => s.code === q.state);
  let bounds: [number, number, number, number] = st?.bbox ?? INDIA;
  if (q.layer === "migration" && route.length) {
    const b = new LngLatBounds();
    for (const p of route) b.extend([p.lon, p.lat]);
    map.fitBounds(b, { padding: 60, maxZoom: 5, duration: 600 });
    return;
  }
  if (q.layer === "recent" && q.species && !q.state && groups.length) {
    const b = new LngLatBounds();
    for (const g of groups) b.extend([g.lon, g.lat]);
    bounds = b.toArray().flat() as [number, number, number, number];
  }
  map.fitBounds(bounds, { padding: 40, maxZoom: 11, duration: 600 });
}

function placeLabel(g: { locName: string | null; district: string }) {
  const d = districtNames.get(g.district) ?? g.district;
  return g.locName ? `${g.locName}` : `Private location, ${d}`;
}

function locationPopupHtml(g: LocationGroup): string {
  const items = g.sightings
    .slice(0, 12)
    .map((s) => {
      const flag = s.notable
        ? ` <span class="sm-badge">${s.unconfirmed ? "Notable, unconfirmed" : "Notable"}</span>`
        : "";
      return `<li><a href="/species/${encodeURIComponent(s.code)}/">${escapeHtml(speciesName(s.code))}</a>${flag}
          <br><span class="sm-muted">${escapeHtml(formatWhen(s.at))}${s.n ? ` · ${s.n}` : ""} ·
          <a href="${ebirdChecklistUrl(s.subId)}" target="_blank" rel="noopener">checklist</a></span></li>`;
    })
    .join("");
  const more =
    g.sightings.length > 12 ? `<p class="sm-muted">and ${g.sightings.length - 12} more</p>` : "";
  // A private location's label already names the district
  const district = g.locName
    ? `<p class="sm-muted">${escapeHtml(districtNames.get(g.district) ?? g.district)}</p>`
    : "";
  return `<div class="sm-popup"><strong>${escapeHtml(placeLabel(g))}</strong>
      ${district}<ul>${items}</ul>${more}</div>`;
}

function hotspotPopupHtml(h: Hotspot): string {
  return `<div class="sm-popup"><strong>${escapeHtml(h.name)}</strong>
      <p class="sm-muted">${escapeHtml(districtNames.get(h.district) ?? h.district)}</p>
      <p>${h.nSpecies} species · ${h.nLists.toLocaleString("en-IN")} checklists (all time)</p>
      <a href="${ebirdHotspotUrl(h.id)}" target="_blank" rel="noopener">View on eBird</a></div>`;
}

function openLocation(g: LocationGroup) {
  if (!map) return;
  popup?.remove();
  popup = new Popup({ maxWidth: "20rem" })
    .setLngLat([g.lon, g.lat])
    .setHTML(locationPopupHtml(g))
    .addTo(map);
}

function openHotspot(h: Hotspot) {
  if (!map) return;
  popup?.remove();
  popup = new Popup({ maxWidth: "20rem" })
    .setLngLat([h.lon, h.lat])
    .setHTML(hotspotPopupHtml(h))
    .addTo(map);
}

function flyTo(lon: number, lat: number) {
  map?.flyTo({ center: [lon, lat], zoom: Math.max(map.getZoom(), 12), duration: 600 });
}

function cssVar(name: string, fallback: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
}

/**
 * `edge` outlines each circle and colours the cluster counts: white on the green
 * sightings, ink on the yellow hotspots (white on yellow is 1.4:1).
 */
function addClusteredLayers(id: string, color: string, edge: string, highlight: unknown[] | null) {
  if (!map) return;
  map.addSource(id, {
    type: "geojson",
    data: { type: "FeatureCollection", features: [] },
    cluster: true,
    clusterRadius: 40,
    clusterMaxZoom: 11,
    ...(highlight
      ? { clusterProperties: { notable: ["max", ["case", ["get", "notable"], 1, 0]] } }
      : {}),
  });
  const clusterColor = highlight
    ? ["case", ["==", ["get", "notable"], 1], cssVar("--color-notable", "#ad2f22"), color]
    : color;
  map.addLayer({
    id: `${id}-clusters`,
    type: "circle",
    source: id,
    filter: ["has", "point_count"],
    paint: {
      "circle-color": clusterColor as never,
      "circle-opacity": 0.85,
      "circle-radius": ["step", ["get", "point_count"], 13, 20, 17, 100, 22],
      "circle-stroke-width": 1.5,
      "circle-stroke-color": edge,
    },
  });
  map.addLayer({
    id: `${id}-count`,
    type: "symbol",
    source: id,
    filter: ["has", "point_count"],
    layout: { "text-field": "{point_count_abbreviated}", "text-font": FONT, "text-size": 12 },
    paint: { "text-color": edge },
  });
  map.addLayer({
    id: `${id}-points`,
    type: "circle",
    source: id,
    filter: ["!", ["has", "point_count"]],
    paint: {
      "circle-color": (highlight
        ? ["case", ["get", "notable"], cssVar("--color-notable", "#ad2f22"), color]
        : color) as never,
      "circle-radius": 7,
      "circle-stroke-width": 1.5,
      "circle-stroke-color": edge,
    },
  });

  map.on("click", `${id}-clusters`, async (e) => {
    const f = e.features?.[0] as MapGeoJSONFeature | undefined;
    if (!f || !map) return;
    const zoom = await source(id)?.getClusterExpansionZoom(f.properties.cluster_id as number);
    map.easeTo({
      center: (f.geometry as GeoJSON.Point).coordinates as [number, number],
      zoom: zoom ?? 12,
    });
  });
  const canvas = map.getCanvas();
  for (const layer of [`${id}-clusters`, `${id}-points`]) {
    map.on("mouseenter", layer, () => {
      canvas.style.cursor = "pointer";
    });
    map.on("mouseleave", layer, () => {
      canvas.style.cursor = "";
    });
  }
}

/** Migration route: legs (solid, dashed where thin, bold for this month), arrows, month dots. */
function addRouteLayers() {
  if (!map) return;
  const color = cssVar("--color-map-route", "#0e1b16");
  const white = cssVar("--color-background", "#ffffff");
  const ink = cssVar("--color-text", "#0e1b16");
  const empty = { type: "FeatureCollection" as const, features: [] };
  map.addSource("route-legs", { type: "geojson", data: empty });
  map.addSource("route-points", { type: "geojson", data: empty });
  const lineLayout = { "line-cap": "round" as const, "line-join": "round" as const };
  map.addLayer({
    id: "route-legs-solid",
    type: "line",
    source: "route-legs",
    filter: ["!", ["get", "thin"]],
    layout: lineLayout,
    paint: {
      "line-color": color,
      "line-width": ["case", ["get", "current"], 5, 3],
      "line-opacity": 0.9,
    },
  });
  map.addLayer({
    id: "route-legs-thin",
    type: "line",
    source: "route-legs",
    filter: ["get", "thin"],
    layout: lineLayout,
    paint: {
      "line-color": color,
      "line-width": ["case", ["get", "current"], 4, 2.5],
      "line-opacity": 0.7,
      "line-dasharray": [2, 2],
    },
  });
  map.addLayer({
    id: "route-arrows",
    type: "symbol",
    source: "route-legs",
    layout: {
      "symbol-placement": "line",
      "symbol-spacing": 90,
      "text-field": "▶",
      "text-font": FONT,
      "text-size": 12,
      "text-keep-upright": false,
      "text-rotation-alignment": "map",
      "text-allow-overlap": true,
    },
    paint: { "text-color": color },
  });
  map.addLayer({
    id: "route-points",
    type: "circle",
    source: "route-points",
    paint: {
      "circle-color": ["case", ["get", "thin"], white, color],
      "circle-radius": ["case", ["get", "current"], 10, 6],
      "circle-stroke-width": 2,
      "circle-stroke-color": ["case", ["get", "thin"], color, white],
    },
  });
  map.addLayer({
    id: "route-labels",
    type: "symbol",
    source: "route-points",
    layout: {
      "text-field": ["get", "label"],
      "text-font": FONT,
      "text-size": ["case", ["get", "current"], 14, 12],
      "text-offset": [0, 1.3],
      "text-anchor": "top",
      // Months at the same place (a long winter stay) would stack; this month wins
      "symbol-sort-key": ["case", ["get", "current"], 0, 1],
    },
    paint: {
      "text-color": ink,
      "text-halo-color": white,
      "text-halo-width": 1.5,
    },
  });
  map.on("click", "route-points", (e) => {
    const i = e.features?.[0]?.properties.i as number | undefined;
    const p = i === undefined ? undefined : route[i];
    if (p) openRoutePoint(p);
  });
}

function routePointHtml(p: RoutePoint): string {
  return `<div class="sm-popup"><strong>${MONTH_SHORT[p.month - 1]}: centre of the range</strong>
      <p>${formatLatLon(p.lat, p.lon)}</p>
      <p class="sm-muted">${p.nRecords.toLocaleString("en-IN")} GBIF records, ${p.nBins} grid squares${
        p.thin ? " · few records, so uncertain" : ""
      }</p></div>`;
}

function openRoutePoint(p: RoutePoint) {
  if (!map) return;
  popup?.remove();
  popup = new Popup({ maxWidth: "18rem" })
    .setLngLat([p.lon, p.lat])
    .setHTML(routePointHtml(p))
    .addTo(map);
}

onMount(() => {
  getJson<PlacesIndex>("places.json").then((p) => {
    places = p;
  });
  getJson<Record<string, [string, string]>>("species-names.json").then((n) => {
    names = n ?? {};
  });

  // MapLibre needs WebGL2. Without it, say so; the list beside the map still works.
  if (!document.createElement("canvas").getContext("webgl2")) {
    noWebgl = true;
    return;
  }

  map = new MapLibreMap({
    container,
    style: `https://tiles.openfreemap.org/styles/positron`,
    bounds: INDIA,
    hash: true,
    attributionControl: {
      compact: true,
      customAttribution: "Sightings: eBird (Cornell Lab) · Routes: GBIF.org",
    },
  });
  map.addControl(new NavigationControl({ showCompass: false }), "top-right");
  map.addControl(new ScaleControl({}), "bottom-left");

  map.on("load", () => {
    if (!map) return;
    // The basemap's borders don't follow India's official boundaries; hide them until we
    // draw official state and district boundaries ourselves.
    for (const layer of map.getStyle().layers ?? []) {
      if ("source-layer" in layer && layer["source-layer"] === "boundary")
        map.removeLayer(layer.id);
    }
    const white = cssVar("--color-background", "#ffffff");
    const ink = cssVar("--color-text", "#0e1b16");
    const hotspot = cssVar("--color-map-marker", "#ffd23f");
    addClusteredLayers("hotspots", hotspot, cssVar("--color-map-marker-edge", "#0e1b16"), null);
    addClusteredLayers("recent", cssVar("--color-brand", "#1f7a4d"), white, ["notable"]);

    map.addSource("states", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
    map.addLayer({
      id: "states-points",
      type: "circle",
      source: "states",
      paint: {
        "circle-color": hotspot,
        "circle-radius": 6,
        "circle-opacity": 0.8,
        "circle-stroke-width": 1, // yellow needs an ink edge on the light basemap
        "circle-stroke-color": cssVar("--color-map-marker-edge", "#0e1b16"),
      },
    });
    map.addLayer({
      id: "states-labels",
      type: "symbol",
      source: "states",
      layout: {
        "text-field": ["get", "label"],
        "text-font": FONT,
        "text-size": 11,
        "text-offset": [0, 1.4],
        "text-anchor": "top",
      },
      paint: {
        "text-color": ink,
        "text-halo-color": white,
        "text-halo-width": 1.2,
      },
    });
    addRouteLayers();
    map.on("click", "states-points", (e) => {
      const code = e.features?.[0]?.properties.code as string | undefined;
      if (code) set({ state: code });
    });
    map.on("click", "recent-points", (e) => {
      const i = e.features?.[0]?.properties.i as number | undefined;
      const g = i === undefined ? undefined : groups[i];
      if (g) openLocation(g);
    });
    map.on("click", "hotspots-points", (e) => {
      const i = e.features?.[0]?.properties.i as number | undefined;
      const h = i === undefined ? undefined : hotspots[i];
      if (h) openHotspot(h);
    });
    mapReady = true;
  });

  return () => map?.remove();
});

function onSpeciesChange() {
  const v = speciesInput.trim();
  if (!v) return set({ species: "" });
  const code = codeByName.get(v);
  if (code) set({ species: code });
}
</script>

<div class="sm">
  <form class="sm-controls" onsubmit={(e) => e.preventDefault()}>
    <fieldset class="sm-layer">
      <legend class="visually-hidden">View</legend>
      <label><input type="radio" name="layer" value="migration" checked={q.layer === "migration"} onchange={() => set({ layer: "migration" })} /> Migration</label>
      <label><input type="radio" name="layer" value="recent" checked={q.layer === "recent"} onchange={() => set({ layer: "recent" })} /> Recent sightings</label>
      <label><input type="radio" name="layer" value="hotspots" checked={q.layer === "hotspots"} onchange={() => set({ layer: "hotspots" })} /> Hotspots</label>
    </fieldset>

    {#if q.layer !== "migration"}
    <label>
      State
      <select value={q.state} onchange={(e) => set({ state: e.currentTarget.value })}>
        <option value="">All India</option>
        {#each places?.states ?? [] as s (s.code)}
          <option value={s.code}>{s.name}</option>
        {/each}
      </select>
    </label>
    {/if}

    {#if q.layer !== "hotspots"}
      <label>
        Species
        <input
          type="search"
          list="sm-species"
          placeholder="Any species"
          bind:value={speciesInput}
          onchange={onSpeciesChange}
        />
      </label>
      <datalist id="sm-species">
        {#if q.layer === "migration"}
          {#each routeIndex as r (r.code)}
            <option value={speciesName(r.code)}></option>
          {/each}
        {:else}
          {#each Object.values(names) as [en] (en)}
            <option value={en}></option>
          {/each}
        {/if}
      </datalist>
    {/if}

    {#if q.layer === "recent"}

      <label>
        In the last
        <select value={q.days} onchange={(e) => set({ days: Number(e.currentTarget.value) })}>
          {#each DAY_CHOICES as d (d)}
            <option value={d}>{d} days</option>
          {/each}
        </select>
      </label>
    {/if}
  </form>

  <div class="sm-body">
    <div class="sm-map" bind:this={container} aria-label="Map" role="region">
      {#if noWebgl}
        <p class="sm-nomap">
          This browser can't draw the map (it needs WebGL). Everything is still in the list.
        </p>
      {/if}
    </div>

    <aside class="sm-list" aria-live="polite">
      {#if loading}
        <p class="muted">Loading…</p>
      {:else if notice}
        <p class="muted">{notice}</p>
      {:else if q.layer === "migration"}
        {#if q.species && route.length}
          {@const here = route.find((p) => p.month === nowMonth)}
          <p class="sm-summary">
            <strong>{speciesName(q.species)}</strong>: where the centre of its range sits each month
            ({routeFile?.population}).
            {#if here}This month ({MONTH_SHORT[nowMonth - 1]}) it is near {formatLatLon(here.lat, here.lon)}.{/if}
            <a href={`/species/${q.species}/`}>Species page</a> ·
            <a href={`?layer=recent&species=${q.species}`}>Recent sightings</a>
          </p>
          <ol class="sm-items">
            {#each route as p (p.month)}
              <li>
                <button type="button" class:sm-now={p.month === nowMonth} onclick={() => (map?.flyTo({ center: [p.lon, p.lat], zoom: Math.max(map.getZoom(), 4) }), openRoutePoint(p))}>
                  <span class="sm-name">{MONTH_SHORT[p.month - 1]}</span>
                  {#if p.thin}<span class="tag">Few records</span>{/if}
                  <span class="muted">{formatLatLon(p.lat, p.lon)} · {p.nRecords.toLocaleString("en-IN")} records</span>
                </button>
              </li>
            {/each}
          </ol>
        {:else}
          <p class="sm-summary">
            {#if q.species}
              No route yet for <strong>{speciesName(q.species)}</strong>.
            {/if}
            Routes are drawn for {routeIndex.length} migrants so far. Pick one:
          </p>
          <ol class="sm-items">
            {#each routeIndex as r (r.code)}
              <li>
                <button type="button" onclick={() => set({ species: r.code })}>
                  <span class="sm-name">{speciesName(r.code)}</span>
                  <span class="muted">{r.population}</span>
                </button>
              </li>
            {/each}
          </ol>
        {/if}
        <p class="muted sm-source">
          Each dot is the centre of the species' range that month: GBIF records from all years,
          weighted against how much birding each area gets. It is an average place, not a track:
          when birds are split between two areas the centre can fall between them, even over the
          sea. Dashed legs and hollow dots rest on few records.
        </p>
      {:else if q.layer === "recent"}
        <p class="sm-summary">
          {#if q.species}
            <strong>{speciesName(q.species)}</strong>:
            {filtered.length} report{filtered.length === 1 ? "" : "s"} at {groups.length} place{groups.length === 1 ? "" : "s"}
            {stateName ? `in ${stateName}` : "in India"}, last {q.days} days.
            <a href={`/species/${q.species}/`}>Species page</a>
          {:else if q.state}
            {filtered.length} recent reports of {new Set(filtered.map((s) => s.code)).size} species in {stateName}, last {q.days} days.
          {:else}
            {filtered.length} notable reports across India, last {Math.min(q.days, 14)} days. Pick a state or species for everything.
          {/if}
        </p>
        <ol class="sm-items">
          {#each filtered.slice(0, LIST_MAX) as s (s.subId + s.code)}
            {@const g = groups.find((x) => x.locId === s.locId)}
            <li>
              <button type="button" onclick={() => g && (flyTo(g.lon, g.lat), openLocation(g))}>
                <span class="sm-name">{speciesName(s.code)}</span>
                {#if s.notable}<span class="tag">{s.unconfirmed ? "Unconfirmed" : "Notable"}</span>{/if}
                <span class="muted">{placeLabel(s)} · {formatWhen(s.at)}</span>
              </button>
            </li>
          {/each}
        </ol>
        {#if filtered.length > LIST_MAX}
          <p class="muted">Showing the newest {LIST_MAX}. Zoom the map to see the rest.</p>
        {/if}
        {#if filtered.length === 0}
          <p class="muted">Nothing reported in this window.</p>
        {/if}
      {:else if !q.state}
        <p class="sm-summary">Pick a state (or tap one on the map) to see its eBird hotspots.</p>
      {:else}
        <p class="sm-summary">{hotspots.length} eBird hotspots in {stateName}, most species first.</p>
        <ol class="sm-items">
          {#each hotspots.slice(0, LIST_MAX) as h (h.id)}
            <li>
              <button type="button" onclick={() => (flyTo(h.lon, h.lat), openHotspot(h))}>
                <span class="sm-name">{h.name}</span>
                <span class="muted">{h.nSpecies} species · {districtNames.get(h.district) ?? h.district}</span>
              </button>
            </li>
          {/each}
        </ol>
      {/if}
      {#if places?.recentFetchedAt && q.layer === "recent"}
        <p class="muted sm-source">
          eBird reports, fetched {new Date(places.recentFetchedAt).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })}.
          Each district shows the latest report of each species. Sensitive species are withheld by eBird.
        </p>
      {/if}
    </aside>
  </div>
</div>

<style>
  .sm-controls {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-3);
    align-items: end;
    margin-bottom: var(--space-3);
  }
  .sm-controls label {
    display: flex;
    flex-direction: column;
    font-size: 0.875rem;
    gap: var(--space-1);
  }
  /* View switch: radios drawn as a segmented control */
  .sm-layer {
    display: flex;
    flex-wrap: wrap;
    border: 1px solid var(--color-border);
    border-radius: var(--radius);
    background: var(--color-surface);
    padding: 0;
    margin: 0;
    overflow: hidden;
  }
  .sm-layer label {
    flex-direction: row;
    align-items: center;
    gap: var(--space-1);
    font-size: 0.95rem;
    padding: var(--space-2) var(--space-3);
    cursor: pointer;
  }
  .sm-layer label + label {
    border-left: 1px solid var(--color-border);
  }
  .sm-layer input {
    position: absolute;
    opacity: 0;
    pointer-events: none;
  }
  .sm-layer label:has(input:checked) {
    background: var(--color-accent);
    color: var(--color-on-accent);
    font-weight: 600;
  }
  .sm-layer label:has(input:focus-visible) {
    outline: 2px solid var(--color-focus);
    outline-offset: -4px;
  }
  .sm-now {
    border-left: 3px solid var(--color-map-route) !important;
  }
  .sm-body {
    display: grid;
    grid-template-columns: minmax(0, 1fr) 22rem;
    gap: var(--space-3);
  }
  .sm-map {
    height: 70vh;
    min-height: 24rem;
    border: 1px solid var(--color-border);
    border-radius: var(--radius);
    overflow: hidden;
  }
  .sm-nomap {
    padding: var(--space-4);
    color: var(--color-text-muted);
  }
  .sm-list {
    height: 70vh;
    min-height: 24rem;
    overflow-y: auto;
    font-size: 0.9rem;
  }
  .sm-summary {
    margin-top: 0;
  }
  .sm-items {
    list-style: none;
    padding: 0;
    margin: 0;
  }
  .sm-items button {
    all: unset;
    box-sizing: border-box;
    display: block;
    width: 100%;
    padding: var(--space-2);
    border-bottom: 1px solid var(--color-border);
    cursor: pointer;
  }
  .sm-items button:hover,
  .sm-items button:focus-visible {
    background: var(--color-surface);
    outline: 2px solid var(--color-focus);
    outline-offset: -2px;
  }
  .sm-name {
    font-weight: 600;
  }
  .sm-items .muted {
    display: block;
  }
  .sm-source {
    font-size: 0.8rem;
  }
  @media (max-width: 48rem) {
    .sm-body {
      grid-template-columns: 1fr;
    }
    .sm-map {
      height: 60vh;
    }
    .sm-list {
      height: auto;
    }
  }
  /* Popups are added outside this component */
  :global(.sm-popup) {
    font: 0.85rem/1.4 var(--font-body);
    color: var(--color-text);
  }
  :global(.sm-popup ul) {
    padding-left: 1rem;
    margin: var(--space-2) 0 0;
  }
  :global(.sm-popup li) {
    margin-bottom: var(--space-1);
  }
  :global(.sm-popup p) {
    margin: 0;
  }
  :global(.sm-muted) {
    color: var(--color-text-muted);
  }
  :global(.sm-badge) {
    font-size: 0.75rem;
    background: var(--color-notable-tint);
    color: var(--color-notable);
    border-radius: 0.25rem;
    padding: 0 0.25rem;
  }
</style>
