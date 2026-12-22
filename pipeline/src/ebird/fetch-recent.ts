/**
 * Fetch recent sightings for India through the eBird API (needs EBIRD_API_KEY in pipeline/.env):
 *  - data/obs/{district}/recent: the latest report of each species in each district, last N days
 *  - data/obs/IN/recent/notable: every notable report in India, last 14 days, full detail
 *
 *   bun --env-file=pipeline/.env pipeline/src/ebird/fetch-recent.ts [--back 30] [--limit 20]
 *
 * eBird returns only the latest report per species per region, so asking per district (about 735
 * calls, ~13 minutes at one call a second) gives far better coverage than asking per state.
 * Writes .data/sources/ebird-recent/<YYYY-MM-DD>/ (raw responses, as returned). Re-running the
 * same day skips districts already fetched, so an interrupted run resumes.
 *
 * This is the local stand-in for the Worker's live jobs; the parsing lives in @parava/shared.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { defaultPaths, sourcesDir } from "../db/paths.ts";
import { ebirdClient, ebirdKey } from "./api.ts";

const { values } = parseArgs({
  options: { back: { type: "string", default: "30" }, limit: { type: "string" } },
});
const back = Math.min(30, Math.max(1, Number(values.back)));

const paths = defaultPaths();
/** Districts come from the latest eBird reference fetch (spike/ebird/fetch-reference.ts). */
function latestReferenceDir(): string {
  const root = join(sourcesDir(paths), "ebird-api");
  const days = existsSync(root) ? readdirSync(root).sort() : [];
  const day = days.at(-1);
  if (!day) throw new Error(`no eBird reference data in ${root}; run fetch-reference.ts first`);
  return join(root, day);
}
let districts = (
  JSON.parse(readFileSync(join(latestReferenceDir(), "districts.json"), "utf8")) as {
    code: string;
  }[]
).map((d) => d.code);
if (values.limit) districts = districts.slice(0, Number(values.limit));

const get = ebirdClient(ebirdKey());
const day = new Date().toISOString().slice(0, 10);
const dir = join(sourcesDir(paths), "ebird-recent", day);
mkdirSync(join(dir, "districts"), { recursive: true });
console.log(`writing to ${dir} (${districts.length} districts, last ${back} days)`);

writeFileSync(
  join(dir, "notable.json"),
  await get("data/obs/IN/recent/notable?back=14&detail=full&maxResults=10000"),
);
console.log("  notable");

let done = 0;
let fetched = 0;
for (const code of districts) {
  const file = join(dir, "districts", `${code}.json`);
  if (!existsSync(file)) {
    const body = await get(`data/obs/${code}/recent?back=${back}&includeProvisional=true`);
    writeFileSync(file, body);
    fetched++;
  }
  done++;
  if (done % 50 === 0 || done === districts.length) {
    console.log(`  ${done}/${districts.length} districts (${fetched} fetched this run)`);
  }
}

writeFileSync(
  join(dir, "meta.json"),
  JSON.stringify({ fetchedAt: new Date().toISOString(), back, districts: districts.length }),
);
console.log("done");
