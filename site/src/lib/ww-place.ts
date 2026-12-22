/**
 * One state or district on the "Where in India" map: its squares, its outline, and the land
 * next to it painted over, so squares stop at its border. The shapes come from
 * site/public/borders/areas/{state}.json (pipeline/src/db/export-borders.ts), fetched when a
 * state is picked.
 */
import { type CellShares, cellBox, type MultiPolygonCoords } from "@parava/shared";
import type { GeoJSONSource, Map as MapLibreMap } from "maplibre-gl";
import { insideTest, MAP_COLOURS } from "./india-only";
import type { Theme } from "./ww-map";

type Ring = number[][];

/** borders/areas/{state}.json */
export interface AreaFile {
  state: MultiPolygonCoords;
  /** Other states' land within a grid square of this one. */
  around: MultiPolygonCoords;
  districts: Record<string, MultiPolygonCoords>;
}

export interface Place {
  rings: Ring[];
  /** The land beside it, painted over. */
  mask: MultiPolygonCoords;
  /** The state's district lines; none when a district is picked. */
  districts: MultiPolygonCoords;
  bounds: [[number, number], [number, number]];
  /** A district was picked but has no shape, so this is its state. */
  noShape: boolean;
}

const files = new Map<string, Promise<AreaFile | null>>();
/** A state's shapes, fetched once; null when they can't load (and then tried again next time). */
export function loadArea(state: string): Promise<AreaFile | null> {
  let file = files.get(state);
  if (!file) {
    file = fetch(`/borders/areas/${state}.json`)
      .then((r) => (r.ok ? (r.json() as Promise<AreaFile>) : null))
      .catch(() => null)
      .then((f) => {
        if (!f) files.delete(state);
        return f;
      });
    files.set(state, file);
  }
  return file;
}

/** The state, or one of its districts ('' for none), ready to draw. */
export function placeOf(file: AreaFile, district: string): Place {
  const own = district ? file.districts[district] : undefined;
  const area = own ?? file.state;
  const rings = area.flat() as Ring[];
  const others = Object.entries(file.districts).filter(([code]) => code !== district);
  const points = rings.flat();
  const reach = (k: 0 | 1, pick: (a: number, b: number) => number) =>
    points.map((p) => p[k] as number).reduce((a, b) => pick(a, b));
  return {
    rings,
    mask: own ? [...file.around, ...others.flatMap(([, a]) => a)] : file.around,
    districts: own ? [] : others.flatMap(([, a]) => a),
    bounds: [
      [reach(0, Math.min), reach(1, Math.min)],
      [reach(0, Math.max), reach(1, Math.max)],
    ],
    noShape: Boolean(district) && !own,
  };
}

/** Points tested across a square, each way. */
const SAMPLES = 8;

/**
 * The squares that are at least partly in the place, each with the middle of the part that is
 * (for its "not seen" dot, as the square's own middle can be next door).
 */
export function squaresIn(rings: Ring[], cells: Iterable<string>): Map<string, [number, number]> {
  const inside = insideTest(rings);
  // A place can be smaller than the gaps between the points, so its corners count too
  const corners = new Map<string, [number, number]>();
  const square = (lon: number, lat: number) => `${Math.floor(lon * 4)},${Math.floor(lat * 4)}`;
  for (const [lon, lat] of rings.flat() as [number, number][])
    corners.set(square(lon, lat), [lon, lat]);
  const out = new Map<string, [number, number]>();
  for (const cell of cells) {
    const [w, s, e, n] = cellBox(cell);
    let [x, y, hits] = [0, 0, 0];
    for (let i = 0; i < SAMPLES ** 2; i++) {
      const lon = w + ((e - w) * ((i % SAMPLES) + 0.5)) / SAMPLES;
      const lat = s + ((n - s) * (Math.floor(i / SAMPLES) + 0.5)) / SAMPLES;
      if (!inside(lon, lat)) continue;
      x += lon;
      y += lat;
      hits++;
    }
    const at: [number, number] | undefined = hits
      ? [x / hits, y / hits]
      : corners.get(square((w + e) / 2, (s + n) / 2));
    if (at) out.set(cell, at);
  }
  return out;
}

/** Only the squares in the place. */
export const sharesIn = (shares: CellShares, squares: Map<string, unknown>): CellShares => ({
  ...shares,
  shown: shares.shown.filter((c) => squares.has(c.cell)),
  thin: shares.thin.filter((c) => squares.has(c)),
});

const IDS = { mask: "ww-place-mask", districts: "ww-place-districts", edge: "ww-place-edge" };

/** Add the place's layers (empty), under the layer `before`: over the squares, under the range. */
export function addPlaceLayers(map: MapLibreMap, theme: Theme, before: string): void {
  const c = MAP_COLOURS[theme];
  const data = { type: "FeatureCollection" as const, features: [] };
  const layout = { "line-cap": "round", "line-join": "round" } as const;
  for (const id of Object.values(IDS)) map.addSource(id, { type: "geojson", data });
  map.addLayer(
    { id: IDS.mask, type: "fill", source: IDS.mask, paint: { "fill-color": c.land } },
    before,
  );
  map.addLayer(
    {
      id: IDS.districts,
      type: "line",
      source: IDS.districts,
      layout,
      paint: { "line-color": c.state, "line-width": 0.6, "line-opacity": 0.6 },
    },
    before,
  );
  map.addLayer(
    {
      id: IDS.edge,
      type: "line",
      source: IDS.edge,
      layout,
      paint: { "line-color": c.edge, "line-width": 2.2 },
    },
    before,
  );
}

/** Show the place, or none. */
export function setPlaceData(map: MapLibreMap, place: Place | null): void {
  const set = (id: string, type: "MultiPolygon" | "MultiLineString", coordinates: unknown) =>
    map.getSource<GeoJSONSource>(id)?.setData({
      type: "Feature",
      geometry: { type, coordinates },
      properties: {},
    } as never);
  set(IDS.mask, "MultiPolygon", place?.mask ?? []);
  set(IDS.districts, "MultiLineString", place?.districts.flat() ?? []);
  set(IDS.edge, "MultiLineString", place?.rings ?? []);
}
