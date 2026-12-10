/**
 * The hero's India map projection (IndiaMap.astro), shared so the page can place its own marks
 * in the same SVG units. Miller cylindrical, as on the world map, so India keeps its shape;
 * shifted so India's bounding box (plus a margin) starts at (0, 0).
 */
import outline from "../data/india-outline.json";
import type { Pt } from "./hero-map-data";

const rad = (d: number) => (d * Math.PI) / 180;
const millerY = (lat: number) => 1.25 * Math.log(Math.tan(Math.PI / 4 + 0.4 * rad(lat)));
const UNIT = 10; // SVG units per degree of longitude
const raw = (lon: number, lat: number): Pt => [lon * UNIT, (-millerY(lat) * 180 * UNIT) / Math.PI];

// Outer rings only: the holes are slivers left between states when the outline was merged.
const rawRings = (outline.india as number[][][][]).map((poly) =>
  poly[0].map(([lon, lat]) => raw(lon, lat)),
);
const xs = rawRings.flat().map((p) => p[0]);
const ys = rawRings.flat().map((p) => p[1]);
const PAD = 8;
const [x0, y0] = [Math.min(...xs) - PAD, Math.min(...ys) - PAD];

export const indiaWidth = Math.max(...xs) + PAD - x0;
export const indiaHeight = Math.max(...ys) + PAD - y0;

export const projectIndia = (lon: number, lat: number): Pt => {
  const [x, y] = raw(lon, lat);
  return [x - x0, y - y0];
};

const r = (n: number) => Math.round(n * 10) / 10;
const pt = ([x, y]: number[]) => `${r(x)},${r(y)}`;

/** India's outline as one SVG path. */
export const indiaPath = rawRings
  .map((ring) => `M${ring.map(([x, y]) => pt([x - x0, y - y0])).join("L")}Z`)
  .join("");

/** Lines between states. */
export const statesPath = ((outline as { states?: number[][][] }).states ?? [])
  .map((line) => `M${line.map(([lon, lat]) => pt(projectIndia(lon, lat))).join("L")}`)
  .join("");
