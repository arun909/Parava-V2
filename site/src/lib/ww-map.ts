/**
 * The "Where in India" map on the species page: grid cells coloured by the bird's share of
 * checklists there (shared/src/wherewhen.ts), cells with too few checklists in grey, and
 * eBird Status & Trends' modelled range as a dashed outline. Pure GeoJSON builders plus the
 * MapLibre layers; the island (SpeciesWhereWhen.svelte) loads the files and the map.
 */
import {
  type CellShares,
  cellBox,
  type GeoCollection,
  type GeoFeature,
  type GeoLine,
  type GeoMultiPolygon,
  type GeoPoint,
  type RangeFile,
  type RangeIndexEntry,
  shareStep,
  type WwEffortFile,
  type WwFile,
  type WwMovement,
  type WwSeason,
} from "@parava/shared";
import type { GeoJSONSource, Map as MapLibreMap } from "maplibre-gl";

export const WW_ATTRIBUTION =
  "Sightings: eBird Basic Dataset, Cornell Lab of Ornithology · Ranges: eBird Status & Trends";

const base = (import.meta.env.PUBLIC_DATA_URL || "/data").replace(/\/$/, "");

async function getJson<T>(path: string): Promise<T | null> {
  try {
    const r = await fetch(`${base}/${path}`);
    return r.ok ? ((await r.json()) as T) : null;
  } catch {
    return null;
  }
}

let effort: Promise<WwEffortFile | null> | undefined;
/** The checklists counted (shared by every bird), fetched once. */
export function loadEffort(): Promise<WwEffortFile | null> {
  effort ??= getJson<WwEffortFile>("where-when/effort.json");
  return effort;
}
export const loadWw = (code: string) => getJson<WwFile>(`where-when/${code}.json`);
export const loadRange = (code: string) => getJson<RangeFile>(`ranges/${code}.json`);

/**
 * Map colours for the share steps (SHARE_STEPS), light to dark on the light theme and dark to
 * light on the dark one, so a higher share always stands out more. One hue, checked with the
 * dataviz palette validator (ordinal, both surfaces). Greens, light to strong, around the brand's
 * --green-light (#3fae7a) and --green (#1f7a4d); the light set is DIAL_COLOURS in when.ts.
 */
export const STEP_COLORS = {
  light: ["#8fd3b0", "#3fae7a", "#2c9463", "#1f7a4d", "#145536"],
  // Light for rarely seen, dark for often, as on the light look; evenly spaced so each step
  // reads apart, the darkest kept bright enough to stand off the dark panel
  dark: ["#b5e3cb", "#6cc79a", "#3fae7a", "#2c9463", "#1f7a4d"],
} as const;
/** Checked with enough checklists, not reported; and too few checklists to say. */
export const NEUTRAL = {
  light: { zero: "#44544c", thin: "#9a9a9a", box: "#6f8379" },
  dark: { zero: "#a9b8b0", thin: "#8a8a8a", box: "#7f968b" },
} as const;

/** The modelled range's dotted line. */
export const RANGE_COLOUR = { light: "#2b3a33", dark: "#dfe7e3" } as const;

export type Theme = "light" | "dark";
/** The theme the page is drawn in, not the visitor's choice: only some pages have a dark one
 *  (tokens.css), and dark colours on a light page would be unreadable. */
export const currentTheme = (): Theme =>
  getComputedStyle(document.documentElement).colorScheme === "dark" ? "dark" : "light";

const ring = (key: string): number[][] => {
  const [w, s, e, n] = cellBox(key);
  return [
    [w, s],
    [e, s],
    [e, n],
    [w, n],
    [w, s],
  ];
};

/**
 * Cells as polygons: `step` 0-4 for a share, -1 reported nowhere there, `thin` too few lists.
 * `middles` says where a cell's dot goes, when that isn't its own middle.
 */
export function cellsGeoJson(
  shares: CellShares,
  middles?: Map<string, [number, number]>,
): GeoCollection<GeoMultiPolygon> {
  const features: GeoFeature<GeoMultiPolygon>[] = [
    ...shares.shown.map((c) => ({
      type: "Feature" as const,
      geometry: { type: "MultiPolygon" as const, coordinates: [[ring(c.cell)]] },
      properties: {
        step: shareStep(c.share),
        share: c.share,
        lists: c.lists,
        det: c.det,
        thin: false,
        ...(middles?.has(c.cell) && { at: middles.get(c.cell) }),
      },
    })),
    ...shares.thin.map((cell) => ({
      type: "Feature" as const,
      geometry: { type: "MultiPolygon" as const, coordinates: [[ring(cell)]] },
      properties: { step: -1, thin: true },
    })),
  ];
  return { type: "FeatureCollection", features };
}

/** A point in the middle of each square that was checked enough without the bird being seen. */
export function zeroPoints(cells: GeoCollection<GeoMultiPolygon>): GeoCollection<GeoPoint> {
  return {
    type: "FeatureCollection",
    features: cells.features.flatMap((f) => {
      const box = f.geometry.coordinates[0]?.[0];
      const [sw, ne] = [box?.[0], box?.[2]];
      if (f.properties.thin || f.properties.step !== -1 || !sw || !ne) return [];
      const at = (f.properties.at as number[] | undefined) ?? [
        ((sw[0] as number) + (ne[0] as number)) / 2,
        ((sw[1] as number) + (ne[1] as number)) / 2,
      ];
      return [
        {
          type: "Feature" as const,
          geometry: { type: "Point" as const, coordinates: at },
          properties: {},
        },
      ];
    }),
  };
}

/**
 * The range seasons that belong with a map season. In summer and autumn many birds are between
 * their breeding and wintering places, so both show.
 */
export function rangeSeasonsFor(season: WwSeason): string[] {
  if (season === "monsoon") return ["breeding", "resident"];
  if (season === "winter") return ["nonbreeding", "resident"];
  return ["breeding", "nonbreeding", "resident"];
}

/** The modelled range outlines for a map season. */
export function rangeGeoJson(
  file: RangeFile | null,
  season: WwSeason,
): GeoCollection<GeoMultiPolygon> {
  const keep = rangeSeasonsFor(season);
  return {
    type: "FeatureCollection",
    features: (file?.ranges ?? [])
      .filter((r) => keep.includes(r.season))
      .map((r) => ({
        type: "Feature",
        geometry: { type: "MultiPolygon", coordinates: r.coords },
        properties: { season: r.season },
      })),
  };
}

/** Whether a range index entry has an outline for the map season. */
export const hasRangeFor = (e: RangeIndexEntry | null | undefined, season: WwSeason) =>
  !!e?.seasons.some((s) => rangeSeasonsFor(season).includes(s));

const MONTH = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** The monthly centres of the sightings as a closed line and labelled points. */
export function movementGeoJson(m: WwMovement | null): {
  line: GeoCollection<GeoLine>;
  points: GeoCollection<GeoPoint>;
} {
  const pts = (m?.ok ? m.months : [])
    .map((c, i) => (c ? { c, label: MONTH[i] as string } : null))
    .filter((p): p is { c: [number, number, number]; label: string } => p !== null);
  const coords = pts.map((p) => [p.c[0], p.c[1]]);
  return {
    line: {
      type: "FeatureCollection",
      features:
        coords.length > 1
          ? [
              {
                type: "Feature",
                geometry: { type: "LineString", coordinates: [...coords, coords[0] as number[]] },
                properties: {},
              },
            ]
          : [],
    },
    points: {
      type: "FeatureCollection",
      features: pts.map((p) => ({
        type: "Feature",
        geometry: { type: "Point", coordinates: [p.c[0], p.c[1]] },
        properties: { label: p.label },
      })),
    },
  };
}

const EMPTY = { type: "FeatureCollection" as const, features: [] };
export const WW_IDS = {
  cells: "ww-cells",
  zeros: "ww-zeros",
  range: "ww-range",
  line: "ww-move-line",
  points: "ww-move-points",
} as const;

/**
 * Add the map's sources and layers (empty), under the layer `before` when given. Squares with
 * too few checklists get an outline: dashed, or a fine solid box.
 */
export function addWwLayers(
  map: MapLibreMap,
  theme: Theme,
  before?: string,
  { thin = "dashed" }: { thin?: "dashed" | "box" } = {},
): void {
  const steps = STEP_COLORS[theme];
  const n = NEUTRAL[theme];
  const ink = theme === "dark" ? "#ffffff" : "#0e1b16";
  const halo = theme === "dark" ? "#0e1b16" : "#ffffff";
  for (const id of Object.values(WW_IDS)) map.addSource(id, { type: "geojson", data: EMPTY });
  map.addLayer(
    {
      id: `${WW_IDS.cells}-fill`,
      type: "fill",
      source: WW_IDS.cells,
      paint: {
        "fill-color": [
          "case",
          ["get", "thin"],
          "rgba(0,0,0,0)",
          [
            "match",
            ["get", "step"],
            0,
            steps[0],
            1,
            steps[1],
            2,
            steps[2],
            3,
            steps[3],
            4,
            steps[4],
            "rgba(0,0,0,0)",
          ],
        ] as never,
        "fill-opacity": 0.9,
      },
    },
    before,
  );
  // Looked for, not seen: a dot in the middle of the square, so colour always means sightings
  map.addLayer(
    {
      id: `${WW_IDS.zeros}-dot`,
      type: "circle",
      source: WW_IDS.zeros,
      paint: {
        "circle-color": n.zero,
        "circle-radius": ["interpolate", ["exponential", 2], ["zoom"], 3, 0.95, 5, 2.4, 8, 6],
      },
    },
    before,
  );
  // Too few checklists: an outline only, so it can't be mistaken for "not seen"
  map.addLayer(
    {
      id: `${WW_IDS.cells}-thin`,
      type: "line",
      source: WW_IDS.cells,
      filter: ["get", "thin"] as never,
      paint:
        thin === "box"
          ? {
              "line-color": n.box,
              "line-width": ["interpolate", ["linear"], ["zoom"], 3, 0.5, 7, 1.2],
            }
          : { "line-color": n.thin, "line-width": 0.6, "line-dasharray": [2, 2] },
    },
    before,
  );
  // The modelled range: a fine dotted line, lifted off the squares by a soft halo
  map.addLayer(
    {
      id: `${WW_IDS.range}-halo`,
      type: "line",
      source: WW_IDS.range,
      layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": halo, "line-width": 3, "line-opacity": 0.6 },
    },
    before,
  );
  map.addLayer(
    {
      id: `${WW_IDS.range}-edge`,
      type: "line",
      source: WW_IDS.range,
      layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": RANGE_COLOUR[theme], "line-width": 1.5, "line-dasharray": [0, 2.6] },
    },
    before,
  );
  map.addLayer(
    {
      id: `${WW_IDS.line}-halo`,
      type: "line",
      source: WW_IDS.line,
      paint: { "line-color": halo, "line-width": 4, "line-opacity": 0.8 },
    },
    before,
  );
  map.addLayer(
    {
      id: `${WW_IDS.line}-line`,
      type: "line",
      source: WW_IDS.line,
      layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": ink, "line-width": 1.5 },
    },
    before,
  );
  map.addLayer(
    {
      id: `${WW_IDS.points}-dot`,
      type: "circle",
      source: WW_IDS.points,
      paint: {
        "circle-color": halo,
        "circle-radius": 3,
        "circle-stroke-width": 1.5,
        "circle-stroke-color": ink,
      },
    },
    before,
  );
  map.addLayer(
    {
      id: `${WW_IDS.points}-label`,
      type: "symbol",
      source: WW_IDS.points,
      layout: {
        "text-field": ["get", "label"],
        "text-font": ["Noto Sans Regular"],
        "text-size": 12,
        "text-offset": [0, 1],
        "text-anchor": "top",
      },
      paint: { "text-color": ink, "text-halo-color": halo, "text-halo-width": 1.5 },
    },
    before,
  );
}

export function setWwData(
  map: MapLibreMap,
  data: {
    cells: GeoCollection<GeoMultiPolygon>;
    range: GeoCollection<GeoMultiPolygon | GeoLine>;
    movement: ReturnType<typeof movementGeoJson>;
  },
): void {
  const src = (id: string) => map.getSource(id) as GeoJSONSource | undefined;
  src(WW_IDS.cells)?.setData(data.cells as never);
  src(WW_IDS.zeros)?.setData(zeroPoints(data.cells) as never);
  src(WW_IDS.range)?.setData(data.range as never);
  src(WW_IDS.line)?.setData(data.movement.line as never);
  src(WW_IDS.points)?.setData(data.movement.points as never);
}

/** India and its neighbours, the map's starting view. */
export const INDIA_BOUNDS: [[number, number], [number, number]] = [
  [67, 6],
  [98, 37],
];
