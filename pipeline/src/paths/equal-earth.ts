/**
 * The Equal Earth projection on the WGS 84 ellipsoid (EPSG:8857, "WGS 84 / Equal Earth
 * Greenwich"), which eBird Status & Trends uses for its global rasters. Forward and inverse,
 * after Šavrič, Patterson & Jenny (2018), with the ellipsoid handled through the authalic
 * latitude and radius as PROJ does.
 */

const A1 = 1.340264;
const A2 = -0.081106;
const A3 = 0.000893;
const A4 = 0.003796;
const M = Math.sqrt(3) / 2;

const a = 6378137;
const f = 1 / 298.257223563;
const e2 = f * (2 - f);
const e = Math.sqrt(e2);

/** q(φ) for the authalic latitude. */
const q = (sinPhi: number) =>
  (1 - e2) *
  (sinPhi / (1 - e2 * sinPhi * sinPhi) -
    (1 / (2 * e)) * Math.log((1 - e * sinPhi) / (1 + e * sinPhi)));
const qp = q(1);
/** Authalic radius, about 6371007 m. */
const R = a * Math.sqrt(qp / 2);

const RAD = Math.PI / 180;

// Series from authalic to geodetic latitude
const e4 = e2 * e2;
const e6 = e4 * e2;
const B1 = e2 / 3 + (31 * e4) / 180 + (517 * e6) / 5040;
const B2 = (23 * e4) / 360 + (251 * e6) / 3780;
const B3 = (761 * e6) / 45360;

/** [lon, lat] in degrees → [x, y] in metres. */
export function forward(lon: number, lat: number): [number, number] {
  const beta = Math.asin(q(Math.sin(lat * RAD)) / qp);
  const theta = Math.asin(M * Math.sin(beta));
  const t2 = theta * theta;
  const t6 = t2 * t2 * t2;
  const x =
    (R * 2 * Math.sqrt(3) * lon * RAD * Math.cos(theta)) /
    (3 * (9 * A4 * t6 * t2 + 7 * A3 * t6 + 3 * A2 * t2 + A1));
  const y = R * theta * (A4 * t6 * t2 + A3 * t6 + A2 * t2 + A1);
  return [x, y];
}

/** [x, y] in metres → [lon, lat] in degrees, or null outside the projected world. */
export function inverse(x: number, y: number): [number, number] | null {
  const yr = y / R;
  let theta = yr;
  for (let i = 0; i < 12; i++) {
    const t2 = theta * theta;
    const t6 = t2 * t2 * t2;
    const fy = theta * (A1 + A2 * t2 + t6 * (A3 + A4 * t2)) - yr;
    const fpy = A1 + 3 * A2 * t2 + t6 * (7 * A3 + 9 * A4 * t2);
    const d = fy / fpy;
    theta -= d;
    if (Math.abs(d) < 1e-12) break;
  }
  const t2 = theta * theta;
  const t6 = t2 * t2 * t2;
  const lam =
    (3 * x * (A1 + 3 * A2 * t2 + t6 * (7 * A3 + 9 * A4 * t2))) /
    (R * 2 * Math.sqrt(3) * Math.cos(theta));
  const s = Math.sin(theta) / M;
  if (Math.abs(s) > 1 || Math.abs(lam) > Math.PI) return null;
  const beta = Math.asin(s);
  const phi = beta + B1 * Math.sin(2 * beta) + B2 * Math.sin(4 * beta) + B3 * Math.sin(6 * beta);
  return [lam / RAD, phi / RAD];
}
