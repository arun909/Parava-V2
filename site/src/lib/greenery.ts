/**
 * Forest, grassland, parks and water for a map of the whole of India, as one image
 * (public/map/greenery.webp, drawn by scripts/greenery.ts): the basemap's tiles have no forests
 * until about zoom 8. It fades out there, as the tiles' own take over.
 */
import type { Map as MapLibreMap } from "maplibre-gl";

/** What the image covers: [west, south, east, north]. */
export const GREENERY_BOUNDS: [number, number, number, number] = [67, 6, 98, 37.5];

/** Add it over the land and under the hills, rivers and names. Call once the style is loaded. */
export function addGreenery(map: MapLibreMap): void {
  const [w, s, e, n] = GREENERY_BOUNDS;
  map.addSource("greenery", {
    type: "image",
    url: "/map/greenery.webp",
    coordinates: [
      [w, n],
      [e, n],
      [e, s],
      [w, s],
    ],
  });
  map.addLayer(
    {
      id: "greenery",
      type: "raster",
      source: "greenery",
      maxzoom: 8.1,
      paint: {
        "raster-opacity": ["interpolate", ["linear"], ["zoom"], 4.5, 1, 7.9, 0.6, 8.1, 0],
        "raster-saturation": 0.25,
        "raster-fade-duration": 0,
      },
    },
    map.getLayer("hillshade") ? "hillshade" : undefined,
  );
}
