/**
 * Gridded monthly record counts from GBIF's map API (v2, "adhoc" tiles, which take any
 * occurrence search filter, including month).
 *
 * Tiles are EPSG:4326 at zoom 1: eight tiles of 90° × 90°, each binned into 64-unit squares
 * of a 4096 extent, so one square is 1.4°. Zoom 0 is not used: its tiles come back with far
 * fewer squares than the data has. A tile with no records at all comes back as HTTP 400
 * "Tile is missing the expected layer", which is read as empty.
 *
 * Every tile is saved under the release's raw folder, so a re-run reads from disk.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { VectorTile } from "@mapbox/vector-tile";
import type { BBox } from "@parava/shared";
import { PbfReader } from "pbf";
import { USER_AGENT } from "../media/sources.ts";
import { type Bins, bin } from "./centre.ts";

const API = "https://api.gbif.org";
const ZOOM = 1;
const TILE_DEG = 90;
const SQUARE = 64;
const GAP_MS = 300;
const TRIES = 4;

let lastAt = 0;

/** All bird records (class Aves), the effort baseline. */
export const AVES_KEY = 212;

/** The zoom-1 tiles that overlap a window. */
export function tilesFor([w, s, e, n]: BBox): [number, number][] {
  const out: [number, number][] = [];
  for (let x = 0; x < 4; x++) {
    const west = -180 + x * TILE_DEG;
    if (west + TILE_DEG <= w || west >= e) continue;
    for (let y = 0; y < 2; y++) {
      const north = 90 - y * TILE_DEG;
      if (north - TILE_DEG >= n || north <= s) continue;
      out.push([x, y]);
    }
  }
  return out;
}

async function getTile(url: string): Promise<Uint8Array> {
  for (let attempt = 1; ; attempt++) {
    const wait = lastAt + GAP_MS - Date.now();
    if (wait > 0) await Bun.sleep(wait);
    lastAt = Date.now();
    let problem: string;
    try {
      const res = await fetch(url, {
        headers: { "User-Agent": USER_AGENT },
        signal: AbortSignal.timeout(60_000),
      });
      if (res.ok) return new Uint8Array(await res.arrayBuffer());
      const body = await res.text();
      if (res.status === 400 && body.includes("missing the expected layer"))
        return new Uint8Array();
      if (res.status === 204) return new Uint8Array();
      problem = `HTTP ${res.status} ${body.slice(0, 80)}`;
      if (res.status !== 429 && res.status < 500) attempt = TRIES;
    } catch (e) {
      problem = (e as Error).message;
    }
    if (attempt >= TRIES) throw new Error(`GBIF map: ${problem} for ${url}`);
    await Bun.sleep(5000 * attempt);
  }
}

/** Decode one tile into squares, keyed by the square's centre in degrees. */
export function decodeTile(buf: Uint8Array, x: number, y: number, into: Bins): void {
  if (buf.byteLength === 0) return;
  const layer = new VectorTile(new PbfReader(buf)).layers.occurrence;
  if (!layer) return;
  const k = TILE_DEG / layer.extent;
  for (let i = 0; i < layer.length; i++) {
    const f = layer.feature(i);
    const ring = f.loadGeometry()[0];
    if (!ring?.length) continue;
    const xs = ring.map((p) => p.x);
    const ys = ring.map((p) => p.y);
    const cx = (Math.min(...xs) + Math.max(...xs)) / 2;
    const cy = (Math.min(...ys) + Math.max(...ys)) / 2;
    // Tiles carry a buffer of squares from their neighbours; keep only our own
    if (cx < 0 || cx > layer.extent || cy < 0 || cy > layer.extent) continue;
    const lon = -180 + x * TILE_DEG + cx * k;
    const lat = 90 - y * TILE_DEG - cy * k;
    const key = bin(lon, lat);
    into.set(key, (into.get(key) ?? 0) + Number(f.properties.total ?? 0));
  }
}

/** Records of one GBIF taxon in one calendar month (all years), gridded over a window. */
export async function monthBins(
  rawDir: string,
  taxonKey: number,
  month: number,
  window: BBox,
): Promise<Bins> {
  const bins: Bins = new Map();
  for (const [x, y] of tilesFor(window)) {
    const file = join(rawDir, String(taxonKey), `m${month}_${x}_${y}.mvt`);
    let buf: Uint8Array;
    if (existsSync(file)) buf = readFileSync(file);
    else {
      const url =
        `${API}/v2/map/occurrence/adhoc/${ZOOM}/${x}/${y}.mvt?srs=EPSG:4326` +
        `&taxonKey=${taxonKey}&month=${month}&bin=square&squareSize=${SQUARE}` +
        "&hasGeospatialIssue=false";
      buf = await getTile(url);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, buf);
    }
    decodeTile(buf, x, y, bins);
  }
  return bins;
}

interface GbifMatch {
  usageKey?: number;
  acceptedUsageKey?: number;
  matchType: string;
  rank?: string;
  status?: string;
  scientificName?: string;
}

/**
 * GBIF backbone key for a species name, or a subspecies for a three-part name (a split GBIF
 * still lumps, e.g. 'Larus vegae mongolicus'); throws unless the match is exact at that rank.
 */
export async function gbifSpeciesKey(name: string): Promise<{ key: number; matched: string }> {
  const rank = name.trim().split(/\s+/).length === 3 ? "SUBSPECIES" : "SPECIES";
  const url = `${API}/v1/species/match?rank=${rank}&strict=true&class=Aves&scientificName=${encodeURIComponent(name)}`;
  const res = await fetch(url, { headers: { "User-Agent": USER_AGENT } });
  if (!res.ok) throw new Error(`GBIF match ${name}: HTTP ${res.status}`);
  const m = (await res.json()) as GbifMatch;
  if (m.matchType !== "EXACT" || m.rank !== rank || !m.usageKey) {
    throw new Error(
      `GBIF has no exact ${rank.toLowerCase()} match for ${name} (${m.matchType}); set gbifName`,
    );
  }
  const key = m.status === "SYNONYM" && m.acceptedUsageKey ? m.acceptedUsageKey : m.usageKey;
  return { key, matched: m.scientificName ?? name };
}
