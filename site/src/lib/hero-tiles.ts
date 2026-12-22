/**
 * The hero's bird collages: which bird fills which tile of the India map, and how its photo is
 * cropped. Used by scripts/hero-collage.ts (draws the images) and lib/hero-story-data.ts
 * (credits and seasons). Run the script again after changing anything here.
 *
 * Tiles are [x0, y0, x1, y1] in the map units of lib/india-projection.ts. `at` is the middle of
 * the tile's land, where the bird should sit; by default the middle of the tile.
 */
export interface Tile {
  box: [number, number, number, number];
  at?: [number, number];
}

/** A photo crop: the bird's middle in the photo (0–1 across and down), and the width kept (0–1). */
export interface Crop {
  slug: string;
  x: number;
  y: number;
  w: number;
}

export const TILES: Tile[] = [
  { box: [45, 0, 88, 58], at: [74, 33] },
  { box: [88, 15, 140, 58], at: [107, 40] },
  { box: [50, 58, 98, 98], at: [83, 80] },
  { box: [98, 58, 140, 98], at: [114, 89] },
  { box: [18, 98, 60, 144], at: [43, 124] },
  { box: [60, 98, 100, 144] },
  { box: [100, 98, 138, 144], at: [119, 122] },
  { box: [138, 104, 176, 144], at: [156, 130] },
  { box: [176, 106, 222, 144], at: [195, 133] },
  { box: [5, 144, 52, 190], at: [35, 168] },
  { box: [52, 144, 90, 186] },
  { box: [90, 144, 128, 186] },
  { box: [128, 144, 166, 186] },
  { box: [166, 144, 222, 186], at: [188, 163] },
  { box: [50, 186, 90, 228], at: [73, 206] },
  { box: [90, 186, 126, 228] },
  { box: [126, 186, 160, 246], at: [142, 206] },
  { box: [160, 186, 202, 228], at: [173, 194] },
  { box: [55, 228, 98, 268], at: [84, 247] },
  { box: [98, 228, 126, 268], at: [112, 248] },
  { box: [72, 268, 102, 320], at: [93, 287] },
  { box: [102, 268, 135, 320], at: [113, 285] },
  { box: [222, 110, 250, 146], at: [236, 130] },
  { box: [250, 88, 305, 121], at: [270, 110] },
  { box: [250, 121, 290, 148], at: [264, 133] },
  { box: [236, 146, 286, 180], at: [255, 154] },
];

// One bird per tile, in the order of TILES. Residents: species tagged "resident".
export const RESIDENTS: Crop[] = [
  { slug: "brakit1", x: 0.5, y: 0.4, w: 0.85 },
  { slug: "himmon1", x: 0.5, y: 0.5, w: 0.8 },
  { slug: "comkin1", x: 0.5, y: 0.4, w: 0.85 },
  { slug: "scamin1", x: 0.28, y: 0.5, w: 0.55 },
  { slug: "compea", x: 0.25, y: 0.4, w: 0.45 },
  { slug: "grnbee3", x: 0.45, y: 0.42, w: 0.4 },
  { slug: "paisto1", x: 0.45, y: 0.42, w: 0.45 },
  { slug: "copbar1", x: 0.52, y: 0.46, w: 0.5 },
  { slug: "plhpar1", x: 0.42, y: 0.52, w: 0.8 },
  { slug: "maphor1", x: 0.45, y: 0.5, w: 0.75 },
  { slug: "bkrfla1", x: 0.45, y: 0.5, w: 0.85 },
  { slug: "redjun", x: 0.6, y: 0.48, w: 0.6 },
  { slug: "whtkin2", x: 0.47, y: 0.4, w: 0.5 },
  { slug: "spoowl1", x: 0.55, y: 0.42, w: 0.85 },
  { slug: "maltro1", x: 0.5, y: 0.36, w: 0.6 },
  { slug: "aspfly1", x: 0.45, y: 0.45, w: 0.45 },
  { slug: "revbul", x: 0.45, y: 0.42, w: 0.5 },
  { slug: "magrob", x: 0.36, y: 0.36, w: 0.8 },
  { slug: "grehor1", x: 0.58, y: 0.32, w: 0.5 },
  { slug: "rorpar", x: 0.52, y: 0.3, w: 0.5 },
  { slug: "indrol2", x: 0.45, y: 0.42, w: 1 },
  { slug: "scamin3", x: 0.44, y: 0.32, w: 0.42 },
  { slug: "commyn", x: 0.52, y: 0.25, w: 0.42 },
  { slug: "sattra1", x: 0.42, y: 0.52, w: 0.65 },
  { slug: "asikoe2", x: 0.5, y: 0.3, w: 0.8 },
  { slug: "shikra1", x: 0.42, y: 0.16, w: 1 },
];

// Visitors: species tagged winter, summer or passage, each with a clear season in eBird's data.
export const VISITORS: Crop[] = [
  { slug: "comros", x: 0.45, y: 0.4, w: 0.5 },
  { slug: "blncra1", x: 0.64, y: 0.48, w: 0.62 },
  { slug: "rudshe", x: 0.4, y: 0.5, w: 0.75 },
  { slug: "verfly4", x: 0.58, y: 0.3, w: 0.6 },
  { slug: "demcra1", x: 0.32, y: 0.4, w: 0.4 },
  { slug: "rehbun1", x: 0.55, y: 0.38, w: 0.55 },
  { slug: "eurwig", x: 0.6, y: 0.5, w: 0.6 },
  { slug: "barswa", x: 0.55, y: 0.5, w: 0.55 },
  { slug: "bahgoo", x: 0.5, y: 0.45, w: 0.65 },
  { slug: "grwpel1", x: 0.45, y: 0.52, w: 0.85 },
  { slug: "eurrol1", x: 0.5, y: 0.5, w: 0.7 },
  { slug: "tufduc", x: 0.6, y: 0.5, w: 0.5 },
  { slug: "rudtur", x: 0.58, y: 0.45, w: 0.62 },
  { slug: "rebfly", x: 0.6, y: 0.42, w: 0.85 },
  { slug: "sibrub", x: 0.48, y: 0.38, w: 0.55 },
  { slug: "blhbun1", x: 0.55, y: 0.4, w: 0.6 },
  { slug: "citwag", x: 0.5, y: 0.35, w: 0.45 },
  { slug: "eurcur", x: 0.42, y: 0.3, w: 0.7 },
  { slug: "deswhe1", x: 0.48, y: 0.4, w: 0.65 },
  { slug: "whiwag", x: 0.55, y: 0.5, w: 0.4 },
  { slug: "amufal1", x: 0.48, y: 0.45, w: 1 },
  { slug: "piecuc1", x: 0.46, y: 0.4, w: 0.5 },
  { slug: "sheowl", x: 0.5, y: 0.3, w: 0.6 },
  { slug: "norpin", x: 0.52, y: 0.4, w: 0.9 },
  { slug: "forwag1", x: 0.33, y: 0.36, w: 0.6 },
  { slug: "bcbeat1", x: 0.52, y: 0.4, w: 0.8 },
];

/**
 * The last scene: one bird at a time on the whole map, each with different best months.
 * `at` is where the bird's middle sits on the map. A larger `w` makes the bird smaller; where
 * the map then reaches past the photo, its background is carried on, blurred. `right` leaves
 * out the photo beyond that point across (0–1), such as a second bird.
 */
export const STARS: (Crop & { at: [number, number]; right?: number })[] = [
  { slug: "demcra1", x: 0.3, y: 0.5, w: 0.74, at: [108, 176], right: 0.56 },
  { slug: "eurrol1", x: 0.5, y: 0.5, w: 0.95, at: [112, 165] },
  { slug: "piecuc1", x: 0.5, y: 0.5, w: 0.9, at: [122, 165] },
  { slug: "rebfly", x: 0.66, y: 0.5, w: 0.95, at: [112, 165] },
];
