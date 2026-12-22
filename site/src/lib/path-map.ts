/**
 * A bird's migration path on a MapLibre map, from eBird Status & Trends (see
 * shared/src/path.ts): its breeding and non-breeding ranges shaded, and when the path can be
 * trusted, the weekly centre as a line with a dot and label at each month. Used by the species
 * page's path dialog and by the Migration map. The file is fetched only when asked for.
 */
import {
  maxShare,
  PATH_SEASON_LABEL,
  type PathFile,
  type PathIndiaShare,
  type PathSeason,
  pathBounds,
  pathGeoJson,
  rangesGeoJson,
  seasonDates,
  sharePct,
  weekLabel,
} from "@parava/shared";
import type { GeoJSONSource, Map as MapLibreMap } from "maplibre-gl";

export const PATH_ATTRIBUTION = "Paths: eBird Status & Trends, Cornell Lab of Ornithology";

const base = (import.meta.env.PUBLIC_DATA_URL || "/data").replace(/\/$/, "");
const cache = new Map<string, Promise<PathFile | null>>();

/** A bird's path file, fetched once per page; null when it has none. */
export function loadPath(code: string): Promise<PathFile | null> {
  let p = cache.get(code);
  if (!p) {
    p = fetch(`${base}/paths/${code}.json`)
      .then((r) => (r.ok ? (r.json() as Promise<PathFile>) : null))
      .catch(() => null);
    // A failed fetch can be tried again
    p.then((f) => {
      if (!f) cache.delete(code);
    });
    cache.set(code, p);
  }
  return p;
}

function cssVar(name: string, fallback: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
}

export const PATH_COLORS = () => ({
  breeding: cssVar("--color-kind-summer", "#00a99d"),
  nonbreeding: cssVar("--color-kind-winter", "#1f7bff"),
  resident: cssVar("--color-kind-within", "#ff7a00"),
  line: cssVar("--color-text", "#0e1b16"),
  halo: cssVar("--color-background", "#ffffff"),
});

const EMPTY = { type: "FeatureCollection" as const, features: [] };
const IDS = {
  ranges: "path-ranges",
  legs: "path-legs",
  months: "path-months",
} as const;

/**
 * Add the path's sources and layers (empty) to a map whose style has loaded, all of them under
 * the layer `before` when given (e.g. the first label layer, or the sightings). Call once per map.
 */
export function addPathLayers(map: MapLibreMap, before?: string): void {
  const c = PATH_COLORS();
  map.addSource(IDS.ranges, { type: "geojson", data: EMPTY });
  map.addSource(IDS.legs, { type: "geojson", data: EMPTY });
  map.addSource(IDS.months, { type: "geojson", data: EMPTY });
  const seasonColor = [
    "match",
    ["get", "season"],
    "breeding",
    c.breeding,
    "nonbreeding",
    c.nonbreeding,
    c.resident,
  ] as never;
  map.addLayer(
    {
      id: `${IDS.ranges}-fill`,
      type: "fill",
      source: IDS.ranges,
      paint: { "fill-color": seasonColor, "fill-opacity": 0.28 },
    },
    before,
  );
  map.addLayer(
    {
      id: `${IDS.ranges}-edge`,
      type: "line",
      source: IDS.ranges,
      paint: { "line-color": seasonColor, "line-width": 1.2, "line-opacity": 0.8 },
    },
    before,
  );
  map.addLayer(
    {
      id: `${IDS.legs}-halo`,
      type: "line",
      source: IDS.legs,
      layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": c.halo, "line-width": 5.5, "line-opacity": 0.85 },
    },
    before,
  );
  // Unsure weeks (outside a season that passed eBird's review, or with most of the population
  // outside the window) are dashed
  map.addLayer(
    {
      id: `${IDS.legs}-line`,
      type: "line",
      source: IDS.legs,
      filter: ["!", ["get", "unsure"]] as never,
      layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": c.line, "line-width": 2.5 },
    },
    before,
  );
  map.addLayer(
    {
      id: `${IDS.legs}-unsure`,
      type: "line",
      source: IDS.legs,
      filter: ["get", "unsure"] as never,
      paint: { "line-color": c.line, "line-width": 2.5, "line-dasharray": [1.5, 1.5] },
    },
    before,
  );
  map.addLayer(
    {
      id: `${IDS.months}-dot`,
      type: "circle",
      source: IDS.months,
      paint: {
        "circle-color": c.line,
        "circle-radius": 3.5,
        "circle-stroke-width": 1.5,
        "circle-stroke-color": c.halo,
      },
    },
    before,
  );
  map.addLayer(
    {
      id: `${IDS.months}-label`,
      type: "symbol",
      source: IDS.months,
      layout: {
        "text-field": ["get", "label"],
        "text-font": ["Noto Sans Regular"],
        "text-size": 12,
        "text-offset": [0, 1],
        "text-anchor": "top",
        "text-allow-overlap": false,
      },
      paint: { "text-color": c.line, "text-halo-color": c.halo, "text-halo-width": 1.5 },
    },
    before,
  );
}

/** Show a path file on the map (null clears it). The line only when the path is trusted. */
export function setPathData(map: MapLibreMap, file: PathFile | null): void {
  const src = (id: string) => map.getSource(id) as GeoJSONSource | undefined;
  if (!file) {
    for (const id of Object.values(IDS)) src(id)?.setData(EMPTY);
    return;
  }
  src(IDS.ranges)?.setData(rangesGeoJson(file) as never);
  const g = file.trust.ok ? pathGeoJson(file) : { legs: EMPTY, months: EMPTY };
  src(IDS.legs)?.setData(g.legs as never);
  src(IDS.months)?.setData(g.months as never);
}

/** Show ranges alone, without a path (a bird eBird hasn't modelled). */
export function setPathRanges(map: MapLibreMap, ranges: PathFile["ranges"]): void {
  setPathData(map, null);
  (map.getSource(IDS.ranges) as GeoJSONSource | undefined)?.setData(
    rangesGeoJson({ ranges }) as never,
  );
}

/** Switch parts of what is shown on and off: the ranges of some seasons, and the line. */
export function showPathParts(map: MapLibreMap, seasons: string[], line: boolean): void {
  for (const id of [`${IDS.ranges}-fill`, `${IDS.ranges}-edge`])
    map.setFilter(id, ["in", ["get", "season"], ["literal", seasons]] as never);
  for (const id of ["legs-halo", "legs-line", "legs-unsure", "months-dot", "months-label"])
    map.setLayoutProperty(`path-${id}`, "visibility", line ? "visible" : "none");
}

/** The area to frame for a path file, or null. */
export function pathFrame(file: PathFile): [[number, number], [number, number]] | null {
  const b = pathBounds(file, file.trust.ok);
  return b
    ? [
        [b[0], b[1]],
        [b[2], b[3]],
      ]
    : null;
}

/** "Quality 3 of 3" in words for a season's review rating. */
export function qualityWords(q: number | null): string {
  if (q === null) return "not rated";
  return ["poor", "fair", "good", "high"][q] ?? `${q} of 3`;
}

/** The seasons worth listing, in the year's order: breeding, autumn, winter, spring. */
export function orderedSeasons(file: PathFile): PathSeason[] {
  const order = [
    "breeding",
    "postbreeding_migration",
    "nonbreeding",
    "prebreeding_migration",
    "resident",
  ];
  return [...file.seasons].sort((a, b) => order.indexOf(a.season) - order.indexOf(b.season));
}

export interface SeasonRow {
  label: string;
  dates: string;
  quality: string;
  pass: boolean;
  /** "34% of the population in India (most in week of 18 Jan: 41%)", or null. */
  india: string | null;
}

/** One row per season, in plain words, for the panel beside the map. */
export function seasonRows(file: PathFile): SeasonRow[] {
  const india = new Map<string, PathIndiaShare>(file.india.map((s) => [s.season, s]));
  return orderedSeasons(file).map((s) => {
    const i = india.get(s.season);
    return {
      label: PATH_SEASON_LABEL[s.season],
      dates: seasonDates(s),
      quality: qualityWords(s.quality),
      pass: s.pass,
      india:
        i && i.share > 0
          ? `${sharePct(i.share)} of the population in India${
              i.peak && i.peakShare !== null
                ? ` (peak ${sharePct(i.peakShare)}, week of ${weekLabel(i.peak)})`
                : ""
            }`
          : null,
    };
  });
}

/**
 * Who the path follows, in words: 'the Central Asian Flyway population (about 34% of the
 * world's birds)', or 'the whole world population'.
 */
export function populationWords(file: PathFile): string {
  if (!file.population) return "the whole world population";
  const max = maxShare(file);
  const part = max !== null && max < 0.95 ? ` (about ${sharePct(max)} of the world's birds)` : "";
  return `the ${file.population} population${part}`;
}
