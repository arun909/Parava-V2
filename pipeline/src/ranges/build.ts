/**
 * eBird Status & Trends ranges ("where it lives", modelled) for any bird S&T models, residents
 * included, for the species page's "Where and when in India" map:
 *
 *   bun run ranges:build --all                 every bird on the checklist
 *   bun run ranges:build --only houcro1,grehor1
 *
 * Needs EBIRDST_KEY in pipeline/.env, like paths:build, and shares its download cache
 * (pipeline/.data/raw/ebirdst/), so birds paths:build already fetched cost nothing. Per bird it
 * reads config.json (seasons, review results, resident or not) and the smoothed 27 km range
 * outlines; it keeps the breeding, non-breeding and resident (all-year) ranges whose season
 * passed S&T's review, only the polygons that reach the area around India (RANGE_BOX),
 * simplified. Writes pipeline/.data/ranges/{code}.json and index.json (every bird checked:
 * whether S&T models it and which ranges reach India), then copies them to
 * site/public/data/ranges/.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { RANGE_BOX, type RangeFile, type RangeIndex } from "@parava/shared";
import { Db } from "../db/duck.ts";
import { dbFile, defaultPaths, rawDir } from "../db/paths.ts";
import { parseConfig } from "../paths/assemble.ts";
import { nearWindow, readRanges, simplifyRange } from "../paths/gpkg.ts";
import { ST_VERSION, StClient } from "../paths/st-api.ts";
import { copyRanges, rangesDir } from "../wherewhen/publish.ts";

const SHOWN = ["breeding", "nonbreeding", "resident"];

const { values } = parseArgs({
  options: { only: { type: "string" }, all: { type: "boolean", default: false } },
});
if (!values.only && !values.all) {
  console.error("Say which birds: --only code1,code2 or --all (every bird on the checklist)");
  process.exit(1);
}
const key = process.env.EBIRDST_KEY;
if (!key) {
  console.error("EBIRDST_KEY is not set: add it to pipeline/.env (https://ebird.org/st/request)");
  process.exit(1);
}

const paths = defaultPaths();
const st = new StClient(key, rawDir(paths, "ebirdst", "files"));
const out = rangesDir(paths);
mkdirSync(out, { recursive: true });

const base = await Db.open(dbFile(paths, "base"), { readOnly: true });
const all = (
  await base.rows<{ code: string }>(`
    SELECT x.external_id AS code FROM current_species s
    JOIN taxon_xref x ON x.taxon_id = s.taxon_id AND x.system = 'ebird' ORDER BY s.sort_order`)
).map((r) => r.code);
base.close();

const codes = values.only
  ? values.only
      .split(",")
      .map((c) => c.trim())
      .filter(Boolean)
  : all;
const unknown = codes.filter((c) => !all.includes(c));
if (unknown.length) throw new Error(`not on the checklist: ${unknown.join(", ")}`);

const indexFile = join(out, "index.json");
const index: RangeIndex = existsSync(indexFile)
  ? (JSON.parse(readFileSync(indexFile, "utf8")) as RangeIndex)
  : {};
const built = new Date().toISOString().slice(0, 10);
let modelled = 0;
let near = 0;

for (const [n, code] of codes.entries()) {
  const keys = await st.list(code);
  const tag = `  [${n + 1}/${codes.length}] ${code}:`;
  if (!keys.length) {
    index[code] = { model: false, seasons: [], resident: false };
    rmSync(join(out, `${code}.json`), { force: true });
    console.log(`${tag} not modelled`);
    continue;
  }
  modelled++;
  const find = (test: (k: string) => boolean) => keys.find(test) ?? null;
  const get = async (k: string | null) => (k ? st.fetch(k) : null);
  const configFile = await get(find((k) => k.endsWith(`/${code}/config.json`)));
  const config = configFile ? parseConfig(readFileSync(configFile, "utf8")) : null;
  const gpkg = await get(
    find((k) => /_range_smooth_27km_\d{4}\.gpkg$/.test(k)) ??
      find((k) => /_range_smooth_\w+\.gpkg$/.test(k)) ??
      find((k) => /_range_raw_27km_\d{4}\.gpkg$/.test(k)),
  );
  const passed = (season: string) =>
    config?.seasons.find((s) => s.season === season)?.pass !== false;
  const ranges = (gpkg ? readRanges(gpkg) : [])
    .filter((r) => SHOWN.includes(r.season) && passed(r.season))
    .map((r) => ({ season: r.season, coords: nearWindow(r.coords, RANGE_BOX, 0) }))
    .filter((r) => r.coords.length > 0)
    .map((r) => ({ season: r.season, coords: simplifyRange(r.coords) }))
    .filter((r) => r.coords.length > 0);
  const resident = config?.resident ?? false;
  index[code] = { model: true, seasons: ranges.map((r) => r.season), resident };
  if (ranges.length) {
    near++;
    const file: RangeFile = { code, version: ST_VERSION, resident, ranges, built };
    writeFileSync(join(out, `${code}.json`), JSON.stringify(file));
  } else rmSync(join(out, `${code}.json`), { force: true });
  console.log(`${tag} ${ranges.map((r) => r.season).join(", ") || "no range near India"}`);
}

writeFileSync(indexFile, JSON.stringify(index));
console.log(
  `${codes.length} birds: ${modelled} modelled by S&T, ${near} with a range in or near India`,
);
const siteData = new URL("../../../site/public/data", import.meta.url).pathname;
if (existsSync(siteData))
  console.log(`${copyRanges(paths, siteData)} range files in ${join(siteData, "ranges")}`);
