/**
 * The monthly centre of a species' range, from gridded record counts.
 *
 * Raw record counts follow birders as much as birds: a square in Europe or Kerala holds far
 * more records of anything than one in Tibet. Dividing by all bird records in the square
 * (the effort) corrects that, but over-weights squares with almost no birding, where one
 * record makes a high share. Weighting by records / sqrt(effort) sits between the two, and
 * squares with too little effort are left out altogether.
 */
import type { BBox } from "@parava/shared";

/** Grid square → records, keyed by `bin` (the square's centre). */
export type Bins = Map<string, number>;

export const bin = (lon: number, lat: number): string => `${lon.toFixed(2)},${lat.toFixed(2)}`;

export interface CentreOptions {
  /** Squares with fewer bird records than this in the month are skipped. */
  minEffort: number;
}

export const CENTRE_DEFAULTS: CentreOptions = { minEffort: 50 };

export interface Centre {
  lon: number;
  lat: number;
  /** Records of the species inside the window (counted or not). */
  nRecords: number;
  /** Squares that went into the centre. */
  nBins: number;
}

const inside = (lon: number, lat: number, [w, s, e, n]: BBox): boolean =>
  lon >= w && lon <= e && lat >= s && lat <= n;

/**
 * Weighted centre on the sphere (averaging unit vectors, so it behaves near the poles and
 * across long distances). Null when no square qualifies.
 */
export function centre(
  species: Bins,
  effort: Bins,
  window: BBox,
  opts: CentreOptions = CENTRE_DEFAULTS,
): Centre | null {
  const rad = Math.PI / 180;
  let x = 0;
  let y = 0;
  let z = 0;
  let nRecords = 0;
  let nBins = 0;
  for (const [key, count] of species) {
    const [lon, lat] = key.split(",").map(Number) as [number, number];
    if (!inside(lon, lat, window)) continue;
    nRecords += count;
    const e = effort.get(key) ?? 0;
    if (e < opts.minEffort) continue;
    const w = count / Math.sqrt(e);
    x += w * Math.cos(lat * rad) * Math.cos(lon * rad);
    y += w * Math.cos(lat * rad) * Math.sin(lon * rad);
    z += w * Math.sin(lat * rad);
    nBins++;
  }
  if (nBins === 0) return null;
  return {
    lon: Math.atan2(y, x) / rad,
    lat: Math.atan2(z, Math.hypot(x, y)) / rad,
    nRecords,
    nBins,
  };
}
