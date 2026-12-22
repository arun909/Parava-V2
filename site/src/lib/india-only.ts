/**
 * An India-only background for a MapLibre map ("Where and when in India"): India's land, its
 * boundary and state lines as the Survey of India draws them (site/public/borders/), and state
 * names, on nothing. No basemap tiles, and no other countries: the modelled range, which can
 * run into them, is cut at India's boundary.
 */
import type { GeoCollection, GeoFeature, GeoLine, MultiPolygonCoords } from "@parava/shared";
import type { LngLatBoundsLike, Map as MapLibreMap, StyleSpecification } from "maplibre-gl";
import type { Theme } from "./ww-map";

type Ring = number[][];

/** India's boundary (coast and islands included) as closed rings; null when it can't load. */
export async function loadIndiaRings(): Promise<Ring[] | null> {
  try {
    const r = await fetch("/borders/india.geojson");
    if (!r.ok) return null;
    return ((await r.json()) as GeoCollection<GeoLine>).features.map((f) => f.geometry.coordinates);
  } catch {
    return null;
  }
}

/** Edges are looked up by rows of latitude this tall (degrees), so each test reads only a few. */
const ROW = 0.1;

/** A fast "is this point inside these rings" test (even-odd, so holes count as outside). */
export function insideTest(rings: Ring[]): (lon: number, lat: number) => boolean {
  const rows = new Map<number, [number, number, number, number][]>();
  for (const ring of rings) {
    for (let i = 1; i < ring.length; i++) {
      const [x1, y1] = ring[i - 1] as [number, number];
      const [x2, y2] = ring[i] as [number, number];
      const last = Math.floor(Math.max(y1, y2) / ROW);
      for (let r = Math.floor(Math.min(y1, y2) / ROW); r <= last; r++) {
        const row = rows.get(r);
        if (row) row.push([x1, y1, x2, y2]);
        else rows.set(r, [[x1, y1, x2, y2]]);
      }
    }
  }
  return (lon, lat) => {
    let inside = false;
    for (const [x1, y1, x2, y2] of rows.get(Math.floor(lat / ROW)) ?? []) {
      if (y1 > lat !== y2 > lat && lon < x1 + ((lat - y1) / (y2 - y1)) * (x2 - x1)) {
        inside = !inside;
      }
    }
    return inside;
  };
}

/** Long edges are checked at least this often (degrees). */
const STEP = 0.05;

/** The parts of a ring where `inside` holds, cut where it crosses. */
function insideRuns(ring: Ring, inside: (lon: number, lat: number) => boolean): Ring[] {
  const runs: Ring[] = [];
  let run: Ring = [];
  let prev: number[] | null = null;
  let prevIn = false;
  const visit = (p: number[], vertex: boolean) => {
    const now = inside(p[0] as number, p[1] as number);
    if (prev && now !== prevIn) {
      let [a, b] = [prev, p];
      for (let i = 0; i < 12; i++) {
        const mid = [
          ((a[0] as number) + (b[0] as number)) / 2,
          ((a[1] as number) + (b[1] as number)) / 2,
        ];
        if (inside(mid[0] as number, mid[1] as number) === prevIn) a = mid;
        else b = mid;
      }
      run.push(a);
      if (!now) {
        runs.push(run);
        run = [];
      }
    }
    if (now && vertex) run.push(p);
    prev = p;
    prevIn = now;
  };
  ring.forEach((p, i) => {
    const q = ring[i - 1];
    if (q) {
      const [dx, dy] = [(p[0] as number) - (q[0] as number), (p[1] as number) - (q[1] as number)];
      const n = Math.ceil(Math.max(Math.abs(dx), Math.abs(dy)) / STEP);
      for (let k = 1; k < n; k++) {
        visit([(q[0] as number) + (dx * k) / n, (q[1] as number) + (dy * k) / n], false);
      }
    }
    visit(p, true);
  });
  if (run.length) runs.push(run);
  return runs.filter((r) => r.length > 1);
}

/**
 * The outline of the part of an area that is in India: the area's own edge inside India, and
 * India's boundary where the area runs past it.
 */
export function outlineInIndia(area: MultiPolygonCoords, india: Ring[]): Ring[] {
  const rings = area.flat() as Ring[];
  if (!rings.length) return [];
  const inIndia = insideTest(india);
  const inArea = insideTest(rings);
  return [
    ...rings.flatMap((r) => insideRuns(r, inIndia)),
    ...india.flatMap((r) => insideRuns(r, inArea)),
  ];
}

/** Where each state's name goes: [lon, lat], by eye, clear of its edges. */
const STATE_LABELS: Record<string, [number, number]> = {
  "IN-AN": [93.6, 10.6],
  "IN-AP": [79.2, 15.3],
  "IN-AR": [94.6, 28.2],
  "IN-AS": [92.8, 26.3],
  "IN-BR": [85.7, 25.7],
  "IN-CH": [76.78, 30.73],
  "IN-CT": [82.0, 21.3],
  "IN-DD": [72.85, 20.42],
  "IN-DN": [73.05, 20.2],
  "IN-DL": [77.1, 28.65],
  "IN-GA": [74.05, 15.35],
  "IN-GJ": [71.6, 22.7],
  "IN-HP": [77.3, 31.9],
  "IN-HR": [76.3, 29.2],
  "IN-JH": [85.3, 23.6],
  "IN-JK": [75.0, 33.6],
  "IN-KA": [76.0, 14.6],
  "IN-KL": [76.5, 10.3],
  "IN-LA": [77.6, 34.5],
  "IN-LD": [72.8, 10.6],
  "IN-MH": [75.8, 19.4],
  "IN-ML": [91.2, 25.5],
  "IN-MN": [93.9, 24.7],
  "IN-MP": [78.3, 23.4],
  "IN-MZ": [92.8, 23.3],
  "IN-NL": [94.5, 26.1],
  "IN-OR": [84.4, 20.5],
  "IN-PB": [75.4, 30.9],
  "IN-PY": [79.8, 11.93],
  "IN-RJ": [73.8, 26.6],
  "IN-SK": [88.5, 27.6],
  "IN-TS": [79.0, 17.9],
  "IN-TN": [78.4, 11.1],
  "IN-TR": [91.7, 23.8],
  "IN-UL": [79.2, 30.1],
  "IN-UP": [80.6, 27.0],
  "IN-WB": [87.9, 23.2],
};

/** Small places: named only where a bigger state's name leaves room. */
const SMALL = new Set(["IN-CH", "IN-DD", "IN-DL", "IN-DN", "IN-GA", "IN-PY"]);

export const MAP_COLOURS = {
  light: { land: "#ffffff", edge: "#0e1b16", state: "#2b3a33", text: "#2b3a33", halo: "#ffffff" },
  dark: { land: "#0e1b16", edge: "#a9b8b0", state: "#7f968b", text: "#dfe7e3", halo: "#0e1b16" },
} as const;

/** Layers for the page's own layers to go under: the state names, and India's lines. */
export const INDIA_LABELS = "india-labels";
export const INDIA_LINES = ["india-states", "india-edge"] as const;

/** The whole map style: India on a see-through background. */
export function indiaStyle(
  theme: Theme,
  rings: Ring[],
  states: { code: string; name: string }[],
): StyleSpecification {
  const c = MAP_COLOURS[theme];
  const round = { "line-cap": "round", "line-join": "round" } as const;
  const width = (lo: number, hi: number) =>
    ["interpolate", ["linear"], ["zoom"], 3, lo, 10, hi] as never;
  const labels: GeoFeature<{ type: "Point"; coordinates: number[] }>[] = states.flatMap((s) => {
    const at = STATE_LABELS[s.code];
    return at
      ? [
          {
            type: "Feature" as const,
            geometry: { type: "Point" as const, coordinates: at },
            properties: { name: s.name, order: SMALL.has(s.code) ? 1 : 0 },
          },
        ]
      : [];
  });
  return {
    version: 8,
    glyphs: "https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf",
    sources: {
      "india-land": {
        type: "geojson",
        data: {
          type: "Feature",
          geometry: { type: "MultiPolygon", coordinates: rings.map((r) => [r]) },
          properties: {},
        } as never,
      },
      "india-edge": {
        type: "geojson",
        data: {
          type: "Feature",
          geometry: { type: "MultiLineString", coordinates: rings },
          properties: {},
        } as never,
      },
      "india-states": { type: "geojson", data: "/borders/states.geojson" },
      "india-labels": {
        type: "geojson",
        data: { type: "FeatureCollection", features: labels } as never,
      },
    },
    layers: [
      { id: "india-land", type: "fill", source: "india-land", paint: { "fill-color": c.land } },
      {
        id: "india-states",
        type: "line",
        source: "india-states",
        layout: round,
        paint: { "line-color": c.state, "line-width": width(0.8, 2) },
      },
      {
        id: "india-edge",
        type: "line",
        source: "india-edge",
        layout: round,
        paint: { "line-color": c.edge, "line-width": width(0.9, 1.8) },
      },
      {
        id: INDIA_LABELS,
        type: "symbol",
        source: "india-labels",
        layout: {
          "text-field": ["get", "name"],
          "text-font": ["Noto Sans Regular"],
          "text-size": ["interpolate", ["linear"], ["zoom"], 3, 9.5, 4, 10.5, 6, 14],
          "text-max-width": 7,
          "text-padding": 6,
          "symbol-sort-key": ["get", "order"],
        },
        paint: { "text-color": c.text, "text-halo-color": c.halo, "text-halo-width": 1.4 },
      },
    ],
  };
}

/** Fit India in the map and keep the view there: zoom in and move about, but not away. */
export function lockToIndia(map: MapLibreMap, bounds: LngLatBoundsLike): void {
  map.setMaxBounds(null);
  map.setMinZoom(0);
  map.fitBounds(bounds, { padding: 12, animate: false });
  map.setMinZoom(map.getZoom());
  map.setMaxBounds(map.getBounds());
}
