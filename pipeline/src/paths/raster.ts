/**
 * Weekly centres of one population from eBird Status & Trends' weekly proportion of the
 * population (weekly/{code}_proportion-population_median_27km_{year}.tif: 52 bands, one per
 * week, on a global Equal Earth grid of 27 km cells, each band summing to 1 over the world;
 * NaN where nothing was predicted).
 *
 * Only cells whose centre lies in the window count, so the centre follows the population
 * that reaches India rather than the whole world's. Each week also gets the share of the
 * world population inside the window: when it drops far below the year's highest, most of
 * the birds have left the window and its centre rests on stragglers (the caller marks such
 * weeks as uncertain). Relative abundance is not used for that: its weekly totals swing with
 * how concentrated the birds are (a roost of a million falcons), not with how many there are.
 */

import type { BBox } from "@parava/shared";
import { fromArrayBuffer } from "geotiff";
import { forward, inverse } from "./equal-earth.ts";

export interface WeeklyCentre {
  lon: number;
  lat: number;
  /** Share of the world population inside the window this week, 0-1. */
  share: number;
}

const RAD = Math.PI / 180;

/** The raster's pixel rows and columns that can hold the window (with a cell of margin). */
function pixelWindow(
  [w, s, e, n]: BBox,
  origin: [number, number],
  res: [number, number],
  size: [number, number],
): [number, number, number, number] {
  let xmin = Infinity;
  let xmax = -Infinity;
  let ymin = Infinity;
  let ymax = -Infinity;
  // Equal Earth's meridians curve, so sample the window's edges, not only its corners
  for (let i = 0; i <= 20; i++) {
    const lon = w + ((e - w) * i) / 20;
    const lat = s + ((n - s) * i) / 20;
    for (const [x, y] of [forward(lon, s), forward(lon, n), forward(w, lat), forward(e, lat)]) {
      xmin = Math.min(xmin, x);
      xmax = Math.max(xmax, x);
      ymin = Math.min(ymin, y);
      ymax = Math.max(ymax, y);
    }
  }
  const col = (x: number) => Math.floor((x - origin[0]) / res[0]);
  const row = (y: number) => Math.floor((y - origin[1]) / res[1]);
  const c0 = Math.max(0, col(xmin) - 1);
  const c1 = Math.min(size[0], col(xmax) + 2);
  // res[1] is negative: north is row 0
  const r0 = Math.max(0, row(ymax) - 1);
  const r1 = Math.min(size[1], row(ymin) + 2);
  return [c0, r0, c1, r1];
}

/** 52 weekly centres in the window (null for a week with nothing in it). */
export async function weeklyCentres(
  tif: ArrayBuffer,
  window: BBox,
): Promise<(WeeklyCentre | null)[]> {
  const image = await (await fromArrayBuffer(tif)).getImage();
  const origin = image.getOrigin() as [number, number];
  const res = image.getResolution() as [number, number];
  const size: [number, number] = [image.getWidth(), image.getHeight()];
  const [c0, r0, c1, r1] = pixelWindow(window, origin, res, size);
  const bands = (await image.readRasters({
    window: [c0, r0, c1, r1],
  })) as unknown as ArrayLike<number>[];
  const width = c1 - c0;
  const [w, s, e, n] = window;

  // Each cell in the window once: its unit vector, for the centre on the sphere
  const cells: { i: number; x: number; y: number; z: number }[] = [];
  for (let r = r0; r < r1; r++) {
    for (let c = c0; c < c1; c++) {
      const ll = inverse(origin[0] + (c + 0.5) * res[0], origin[1] + (r + 0.5) * res[1]);
      if (!ll) continue;
      const [lon, lat] = ll;
      if (lon < w || lon > e || lat < s || lat > n) continue;
      cells.push({
        i: (r - r0) * width + (c - c0),
        x: Math.cos(lat * RAD) * Math.cos(lon * RAD),
        y: Math.cos(lat * RAD) * Math.sin(lon * RAD),
        z: Math.sin(lat * RAD),
      });
    }
  }

  const sums: number[] = [];
  const centres = Array.from(bands, (band) => {
    let x = 0;
    let y = 0;
    let z = 0;
    let total = 0;
    for (const cell of cells) {
      const v = band[cell.i] as number;
      if (!(v > 0)) continue;
      x += v * cell.x;
      y += v * cell.y;
      z += v * cell.z;
      total += v;
    }
    sums.push(total);
    return total > 0
      ? { lon: Math.atan2(y, x) / RAD, lat: Math.atan2(z, Math.hypot(x, y)) / RAD }
      : null;
  });
  return centres.map((c, i) => (c ? { ...c, share: sums[i] as number } : null));
}
