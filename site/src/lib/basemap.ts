/**
 * The basemap for the site's MapLibre maps: our own style, site/public/map/style.json.
 * It began as OpenFreeMap's Liberty and is edited for a birding map (open it in Maputnik,
 * https://maplibre.org/maputnik/, or edit the JSON):
 *
 *  - Habitat first: forest, grassland, wetlands (from zoom 5), water and rivers stronger;
 *    protected areas tinted green with a dashed edge and named from zoom 8.
 *  - People faded: white, half-transparent roads (only highways below zoom 9, minor roads
 *    from 12); no buildings, points of interest, railways, airports or road shields.
 *  - Labels in English only; towns from zoom 8, villages from 11, smaller places from 12.
 *    Labels that name parts of India as another country's ("Azad Kashmir") are filtered out.
 *  - Hill shading from open elevation tiles (Mapzen Terrain Tiles on AWS), under the water,
 *    roads and labels; zoomed out, Liberty's Natural Earth shaded relief.
 *
 * The tiles, fonts and icons still come from OpenFreeMap.
 *
 * MAP_OPTIONS keep the map flat, north up and a single world wide: no rotating, no tilting,
 * no panning round into a repeat of the world.
 */
import type { Map as MapLibreMap, MapOptions } from "maplibre-gl";

export const BASEMAP_STYLE = "/map/style.json";

export const MAP_OPTIONS: Partial<MapOptions> = {
  renderWorldCopies: false,
  dragRotate: false,
  pitchWithRotate: false,
  touchPitch: false,
  maxPitch: 0,
};

/** What the options can't switch off: rotating with a two-finger twist or the keyboard. */
export function tuneBasemap(map: MapLibreMap): void {
  map.touchZoomRotate.disableRotation();
  map.keyboard.disableRotation();
}
