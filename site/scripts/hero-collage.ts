/**
 * Draws the landing hero's bird collages, cut to India's outline:
 * site/public/hero/{residents,visitors,star-<species code>}-{600,1200}.webp, from the species photos in
 * public/data/media. The birds, tiles and crops are in src/lib/hero-tiles.ts.
 *
 * Run: bun site/scripts/hero-collage.ts   (after db:export-site; a few seconds)
 */
import { mkdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import type { Crop } from "../src/lib/hero-tiles.ts";
import { RESIDENTS, STARS, TILES, VISITORS } from "../src/lib/hero-tiles.ts";
import { indiaHeight, indiaPath, indiaWidth } from "../src/lib/india-projection.ts";

// sharp comes with Astro, so it is found from there rather than added to the site
const sharp = createRequire(createRequire(import.meta.url).resolve("astro/package.json"))("sharp");

const site = new URL("..", import.meta.url).pathname;
const out = join(site, "public/hero");
mkdirSync(out, { recursive: true });

const K = 1200 / indiaWidth; // image pixels per map unit
const W = 1200;
const H = Math.round(indiaHeight * K);
const GAP = 1; // half the gap between tiles, in pixels
const ISLANDS = "#3fae7a"; // too small for a photo

/** One photo, cropped so the bird's middle lands on `at`, at the size of `box`. */
async function cut(c: Crop, box: number[], at: number[]) {
  const [x0, y0, x1, y1] = box as [number, number, number, number];
  const left = Math.max(0, Math.round(x0 * K) + GAP);
  const top = Math.max(0, Math.round(y0 * K) + GAP);
  const width = Math.min(W, Math.round(x1 * K) - GAP) - left;
  const height = Math.min(H, Math.round(y1 * K) - GAP) - top;
  const photo = JSON.parse(readFileSync(join(site, `.data/species/${c.slug}.json`), "utf8")).photo;
  const { src, width: pw, height: ph } = photo.lg as { src: string; width: number; height: number };
  // Keep the crop inside the photo: narrower if the tile is too tall for it
  const w = Math.min(c.w * pw, pw, (ph * width) / height);
  const h = (w * height) / width;
  const fx = (at[0]! - x0) / (x1 - x0);
  const fy = (at[1]! - y0) / (y1 - y0);
  const clamp = (v: number, max: number) => Math.round(Math.min(Math.max(0, v), Math.max(0, max)));
  const region = {
    left: clamp(c.x * pw - fx * w, pw - w),
    top: clamp(c.y * ph - fy * h, ph - h),
    width: Math.floor(w),
    height: Math.floor(h),
  };
  const input = await sharp(join(site, "public/data", src))
    .extract(region)
    .resize(width, height)
    .modulate({ saturation: 1.1 })
    .toBuffer();
  return { input, left, top };
}

/** A photo across the whole map, its blurred background carried on where the photo ends. */
async function cutStar(c: (typeof STARS)[number]) {
  const photo = JSON.parse(readFileSync(join(site, `.data/species/${c.slug}.json`), "utf8")).photo;
  const { src, width: pw, height: ph } = photo.lg as { src: string; width: number; height: number };
  const scale = W / (c.w * pw); // image pixels per photo pixel
  const left = Math.round(c.at[0] * K - c.x * pw * scale);
  const top = Math.round(c.at[1] * K - c.y * ph * scale);
  // The part of the photo that is on the map
  const x0 = Math.max(0, Math.ceil(-left / scale));
  const y0 = Math.max(0, Math.ceil(-top / scale));
  const x1 = Math.min(Math.floor((c.right ?? 1) * pw), Math.floor((W - left) / scale));
  const y1 = Math.min(ph, Math.floor((H - top) / scale));
  const box = { left: Math.max(0, left), top: Math.max(0, top), right: 0, bottom: 0 };
  const width = Math.min(W - box.left, Math.round((x1 - x0) * scale));
  const height = Math.min(H - box.top, Math.round((y1 - y0) * scale));
  box.right = W - box.left - width;
  box.bottom = H - box.top - height;
  const sharpPart = await sharp(join(site, "public/data", src))
    .extract({ left: x0, top: y0, width: x1 - x0, height: y1 - y0 })
    .resize(width, height, { fit: "fill" })
    .modulate({ saturation: 1.1 })
    .removeAlpha()
    .png()
    .toBuffer();
  const extended = await sharp(sharpPart)
    .extend({ ...box, extendWith: "copy" })
    .png()
    .toBuffer();
  const behind = await sharp(extended).blur(28).png().toBuffer();
  // Fade the photo into it, only on the sides that were carried on
  const F = 60;
  const pad = (n: number) => (n > 0 ? F : -F);
  const [l, t] = [pad(box.left), pad(box.top)];
  const mask = await sharp(
    Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect x="${l}" y="${t}" width="${width - l - pad(box.right)}" height="${height - t - pad(box.bottom)}" fill="#fff"/></svg>`,
    ),
  )
    .blur(F / 3)
    .png()
    .toBuffer();
  const faded = await sharp(sharpPart)
    .ensureAlpha()
    .composite([{ input: mask, blend: "dest-in" }])
    .png()
    .toBuffer();
  const input = await sharp(behind)
    .composite([{ input: faded, left: box.left, top: box.top }])
    .png()
    .toBuffer();
  return { input, left: 0, top: 0 };
}

const svg = (body: string) =>
  Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${indiaWidth} ${indiaHeight}">${body}</svg>`,
  );

async function draw(name: string, layers: { input: Buffer; left: number; top: number }[]) {
  const islands = svg(`<rect x="240" y="250" width="70" height="90" fill="${ISLANDS}"/>`);
  const full = await sharp({ create: { width: W, height: H, channels: 4, background: "#0e1b16" } })
    .composite([
      ...layers,
      { input: islands },
      { input: svg(`<path d="${indiaPath}" fill="#fff"/>`), blend: "dest-in" },
    ])
    .png()
    .toBuffer();
  for (const size of [600, 1200]) {
    const file = join(out, `${name}-${size}.webp`);
    const { size: bytes } = await sharp(full).resize(size).webp({ quality: 74 }).toFile(file);
    console.log(`${name}-${size}.webp`, `${Math.round(bytes / 1024)} KB`);
  }
}

const collage = (birds: Crop[]) =>
  Promise.all(
    TILES.map(({ box, at }, i) =>
      cut(birds[i]!, box, at ?? [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2]),
    ),
  );

await draw("residents", await collage(RESIDENTS));
await draw("visitors", await collage(VISITORS));
for (const star of STARS) await draw(`star-${star.slug}`, [await cutStar(star)]);
