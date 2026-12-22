/**
 * Official borders for a MapLibre map, from site/public/borders/ (made by
 * pipeline/src/db/export-borders.ts): India's boundary and its state and district lines as
 * the Survey of India draws them, and other countries' borders as India recognises them.
 *
 * The basemap's own boundary layers are removed first: they don't follow India's official
 * boundaries. Ours go under the basemap's labels and under whatever the map adds after.
 *
 * Colours are fixed, not theme tokens: they are drawn on the light basemap in both themes.
 */
import type { GeoJSONSource, Map as MapLibreMap } from "maplibre-gl";

/** District lines load, and show, from this zoom: they only clutter the whole-India view. */
const DISTRICT_ZOOM = 5;

/** Quiet on purpose: borders are for finding your way, the birds drawn over them come first.
 *  India's outline stays the clearest line; states are faint, other countries fainter. */
const COLOUR = {
  world: "#c3c8cd",
  india: "#7a828c",
  state: "#a9b0b8",
  district: "#c3c8cd",
};

export const BORDERS_ATTRIBUTION = "Borders: Survey of India, Natural Earth";

/** `indiaOnly`: just India's boundary and states, for a map that hides the rest of the world. */
export function addBorders(map: MapLibreMap, { indiaOnly = false } = {}): void {
  const layers = map.getStyle().layers ?? [];
  for (const layer of layers) {
    if ("source-layer" in layer && layer["source-layer"] === "boundary") map.removeLayer(layer.id);
  }
  // Under the basemap's labels, so place names stay readable over the lines
  const before = map.getStyle().layers?.find((l) => l.type === "symbol")?.id;
  const empty = { type: "FeatureCollection" as const, features: [] };
  const round = { "line-cap": "round" as const, "line-join": "round" as const };
  /** Line width by zoom: [at zoom 3, at zoom 10]. */
  const width = (lo: number, hi: number) =>
    ["interpolate", ["linear"], ["zoom"], 3, lo, 10, hi] as never;

  if (!indiaOnly) {
    map.addSource("borders-world", { type: "geojson", data: "/borders/world.geojson" });
  }
  map.addSource("borders-india", { type: "geojson", data: "/borders/india.geojson" });
  map.addSource("borders-states", { type: "geojson", data: "/borders/states.geojson" });
  map.addSource("borders-districts", { type: "geojson", data: empty });

  map.addLayer(
    {
      id: "borders-districts",
      type: "line",
      source: "borders-districts",
      minzoom: DISTRICT_ZOOM,
      layout: round,
      paint: {
        "line-color": COLOUR.district,
        "line-width": width(0.5, 1),
        "line-dasharray": [3, 2],
      },
    },
    before,
  );
  map.addLayer(
    {
      id: "borders-states",
      type: "line",
      source: "borders-states",
      layout: round,
      paint: { "line-color": COLOUR.state, "line-width": width(0.5, 1.8) },
    },
    before,
  );
  if (!indiaOnly) {
    map.addLayer(
      {
        id: "borders-world",
        type: "line",
        source: "borders-world",
        layout: round,
        paint: { "line-color": COLOUR.world, "line-width": width(0.6, 1.3) },
      },
      before,
    );
  }
  map.addLayer(
    {
      id: "borders-india",
      type: "line",
      source: "borders-india",
      layout: round,
      paint: { "line-color": COLOUR.india, "line-width": width(0.9, 1.8) },
    },
    before,
  );

  if (indiaOnly) return;
  // The district lines are the heaviest file: fetch them the first time they would show.
  const loadDistricts = () => {
    if (map.getZoom() < DISTRICT_ZOOM - 0.5) return;
    map.off("zoomend", loadDistricts);
    map.getSource<GeoJSONSource>("borders-districts")?.setData("/borders/districts.geojson");
  };
  map.on("zoomend", loadDistricts);
  loadDistricts();
}
