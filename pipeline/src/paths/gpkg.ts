/**
 * eBird Status & Trends range outlines: a GeoPackage (SQLite) with a `range` table, one
 * MultiPolygon per season in WGS84 longitude/latitude. Read with Bun's own SQLite, and the
 * geometry blobs decoded here (GeoPackage header + WKB), so no GIS library is needed.
 */
import { Database } from "bun:sqlite";
import type { MultiPolygonCoords, PathSeasonName } from "@parava/shared";

/** Envelope size in bytes by the header's envelope indicator (flags bits 1-3). */
const ENVELOPE_BYTES = [0, 32, 48, 48, 64];

/**
 * A GeoPackage geometry blob as polygons → rings → [lon, lat]. Handles Polygon (3) and
 * MultiPolygon (6), 2D, either byte order; anything else throws.
 */
export function decodeGpkgGeometry(blob: Uint8Array): MultiPolygonCoords {
  if (blob[0] !== 0x47 || blob[1] !== 0x50) throw new Error("not a GeoPackage geometry");
  const flags = blob[3] as number;
  const envelope = ENVELOPE_BYTES[(flags >> 1) & 7];
  if (envelope === undefined) throw new Error(`bad envelope indicator in flags ${flags}`);
  const view = new DataView(blob.buffer, blob.byteOffset, blob.byteLength);
  let at = 8 + envelope;

  const header = () => {
    const le = view.getUint8(at) === 1;
    at += 1;
    const type = view.getUint32(at, le);
    at += 4;
    return { le, type };
  };
  const u32 = (le: boolean) => {
    const v = view.getUint32(at, le);
    at += 4;
    return v;
  };
  const polygon = (le: boolean): number[][][] => {
    const rings: number[][][] = [];
    const nRings = u32(le);
    for (let r = 0; r < nRings; r++) {
      const n = u32(le);
      const ring: number[][] = [];
      for (let i = 0; i < n; i++) {
        ring.push([view.getFloat64(at, le), view.getFloat64(at + 8, le)]);
        at += 16;
      }
      rings.push(ring);
    }
    return rings;
  };

  const { le, type } = header();
  if (type === 3) return [polygon(le)];
  if (type !== 6) throw new Error(`unsupported WKB type ${type}`);
  const out: MultiPolygonCoords = [];
  const n = u32(le);
  for (let p = 0; p < n; p++) {
    const h = header();
    if (h.type !== 3) throw new Error(`unsupported WKB part type ${h.type}`);
    out.push(polygon(h.le));
  }
  return out;
}

export interface GpkgRange {
  season: PathSeasonName;
  coords: MultiPolygonCoords;
}

/**
 * The seasonal ranges in an S&T range GeoPackage. Rows typed 'range' when the file has any
 * (the example data only has 'prediction_area', which is then used).
 */
export function readRanges(file: string): GpkgRange[] {
  const db = new Database(file, { readonly: true });
  try {
    const rows = db
      .query<{ geom: Uint8Array; season: string; type: string | null }, []>(
        `SELECT geom, season, type FROM "range"`,
      )
      .all();
    const ranges = rows.some((r) => r.type === "range")
      ? rows.filter((r) => r.type === "range")
      : rows;
    return ranges.map((r) => ({
      season: r.season as PathSeasonName,
      coords: decodeGpkgGeometry(r.geom),
    }));
  } finally {
    db.close();
  }
}

function perpDist(p: number[], a: number[], b: number[]): number {
  const [x, y] = p as [number, number];
  const [x1, y1] = a as [number, number];
  const [x2, y2] = b as [number, number];
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return Math.hypot(x - x1, y - y1);
  const t = Math.max(0, Math.min(1, ((x - x1) * dx + (y - y1) * dy) / len2));
  return Math.hypot(x - (x1 + t * dx), y - (y1 + t * dy));
}

/** Douglas-Peucker on an open line, tolerance in degrees. */
function simplifyLine(pts: number[][], tol: number): number[][] {
  if (pts.length < 3) return pts;
  const keep = new Uint8Array(pts.length);
  keep[0] = 1;
  keep[pts.length - 1] = 1;
  const stack: [number, number][] = [[0, pts.length - 1]];
  while (stack.length) {
    const [s, e] = stack.pop() as [number, number];
    let max = 0;
    let idx = -1;
    for (let i = s + 1; i < e; i++) {
      const d = perpDist(pts[i] as number[], pts[s] as number[], pts[e] as number[]);
      if (d > max) {
        max = d;
        idx = i;
      }
    }
    if (idx >= 0 && max > tol) {
      keep[idx] = 1;
      stack.push([s, idx], [idx, e]);
    }
  }
  return pts.filter((_, i) => keep[i]);
}

/** Area of a ring in square degrees (shoelace), unsigned. */
export function ringArea(ring: number[][]): number {
  let a = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i] as [number, number];
    const [xj, yj] = ring[j] as [number, number];
    a += (xj + xi) * (yj - yi);
  }
  return Math.abs(a / 2);
}

/**
 * A range made light enough for the web: each closed ring simplified (Douglas-Peucker, `tol`
 * degrees), coordinates rounded to 2 decimals (about 1 km), and rings smaller than `minArea`
 * square degrees dropped (a 27 km cell is about 0.06). A polygon whose outer ring is dropped goes
 * with its holes.
 */
export function simplifyRange(
  coords: MultiPolygonCoords,
  tol = 0.1,
  minArea = 0.15,
): MultiPolygonCoords {
  const round = (v: number) => Math.round(v * 100) / 100;
  const ring = (r: number[][]): number[][] | null => {
    if (r.length < 4) return null;
    // Simplify the ring as an open line from its first point, then close it again
    const s = simplifyLine(r.slice(0, -1), tol).map(([x, y]) => [
      round(x as number),
      round(y as number),
    ]);
    if (s.length < 3) return null;
    const closed = [...s, s[0] as number[]];
    return ringArea(closed) >= minArea ? closed : null;
  };
  const out: MultiPolygonCoords = [];
  for (const poly of coords) {
    const [outer, ...holes] = poly;
    const o = outer && ring(outer);
    if (!o) continue;
    out.push([o, ...holes.map(ring).filter((h): h is number[][] => h !== null)]);
  }
  return out;
}

/** Whether a polygon's outer ring has a point inside the box [west, south, east, north]. */
function touches(poly: number[][][], [w, s, e, n]: [number, number, number, number]): boolean {
  return (poly[0] ?? []).some(
    ([x, y]) =>
      (x as number) >= w && (x as number) <= e && (y as number) >= s && (y as number) <= n,
  );
}

/**
 * The polygons of a range that reach into the window widened by `margin` degrees (whole
 * polygons are kept, so outlines aren't cut). Without a window, all of them.
 */
export function nearWindow(
  coords: MultiPolygonCoords,
  window: [number, number, number, number] | null,
  margin = 10,
): MultiPolygonCoords {
  if (!window) return coords;
  const [w, s, e, n] = window;
  const box: [number, number, number, number] = [w - margin, s - margin, e + margin, n + margin];
  return coords.filter((p) => touches(p, box));
}
