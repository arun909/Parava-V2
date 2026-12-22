/**
 * The districts as shapes to pick from on the Districts page's map (islands/DistrictMap.svelte):
 * the file it fetches, and small pure helpers. district-shapes-data.ts builds the file.
 */
import type { MultiPolygonCoords } from "@parava/shared";
import { insideTest } from "./india-only";

/** One district in /districts/shapes.json. */
export interface DistrictShape {
  code: string;
  name: string;
  state: string;
  /** Birds on its calendar; 0 when it has too few birding trips for a page. */
  n: number;
  /** Null when the map has no shape for it: it can still be searched for. */
  area: MultiPolygonCoords | null;
}

/**
 * Coordinates rounded to `step` degrees (0.01 is about 1 km), repeats dropped and rings that vanish left out:
 * enough to fill and tap a district. Neighbours share their points, so they still meet.
 */
export function coarse(area: MultiPolygonCoords, step = 0.01): MultiPolygonCoords {
  const round = (n: number) => Number((Math.round(n / step) * step).toFixed(3));
  const ring = (pts: number[][]) => {
    const out: number[][] = [];
    for (const p of pts) {
      const [x, y] = [round(p[0] as number), round(p[1] as number)];
      const last = out.at(-1);
      if (last?.[0] !== x || last?.[1] !== y) out.push([x, y]);
    }
    return out;
  };
  return area
    .map((poly) => poly.map(ring).filter((r) => r.length > 3))
    .filter((poly) => poly.length > 0) as MultiPolygonCoords;
}

/** [west, south, east, north] */
export function boundsOf(area: MultiPolygonCoords): [number, number, number, number] {
  const b: [number, number, number, number] = [180, 90, -180, -90];
  for (const [x, y] of area.flat(2) as number[][]) {
    b[0] = Math.min(b[0], x as number);
    b[1] = Math.min(b[1], y as number);
    b[2] = Math.max(b[2], x as number);
    b[3] = Math.max(b[3], y as number);
  }
  return b;
}

/** The district a location is in, or null. */
export function districtAt(
  shapes: DistrictShape[],
  lon: number,
  lat: number,
): DistrictShape | null {
  return shapes.find((d) => d.area && insideTest(d.area.flat() as number[][][])(lon, lat)) ?? null;
}

/** A district's name with its state: some names are used in two states. */
export const labelOf = (d: DistrictShape): string => `${d.name}, ${d.state}`;
