/**
 * Fetch eBird reference data through the eBird API 2.0 (needs EBIRD_API_KEY in pipeline/.env):
 * taxonomy, India's states and districts, species ever recorded per state, hotspots per state.
 * The API has no history beyond 30 days, so this is reference data only.
 *
 *   bun --env-file=pipeline/.env pipeline/src/spike/ebird/fetch-reference.ts
 *
 * Writes .data/sources/ebird-api/<YYYY-MM-DD>/ (raw responses, as returned).
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { defaultPaths } from "../../db/paths.ts";
import { ebirdClient, ebirdKey } from "../../ebird/api.ts";

const get = ebirdClient(ebirdKey());
const day = new Date().toISOString().slice(0, 10);
const dir = join(defaultPaths().dataDir, "sources", "ebird-api", day);
mkdirSync(dir, { recursive: true });
const save = (file: string, body: string) => {
  writeFileSync(join(dir, file), body);
  return body;
};

console.log(`writing to ${dir}`);
save("taxonomy.csv", await get("ref/taxonomy/ebird?fmt=csv&locale=en"));
save("taxonomy-versions.json", await get("ref/taxonomy/versions"));
console.log("  taxonomy");

const states = JSON.parse(save("states.json", await get("ref/region/list/subnational1/IN"))) as {
  code: string;
  name: string;
}[];
const districts = JSON.parse(
  save("districts.json", await get("ref/region/list/subnational2/IN")),
) as unknown[];
console.log(`  ${states.length} states, ${districts.length} districts`);

mkdirSync(join(dir, "spplist"), { recursive: true });
mkdirSync(join(dir, "hotspots"), { recursive: true });
for (const s of states) {
  const spp = JSON.parse(
    save(join("spplist", `${s.code}.json`), await get(`product/spplist/${s.code}`)),
  ) as string[];
  const hot = JSON.parse(
    save(join("hotspots", `${s.code}.json`), await get(`ref/hotspot/${s.code}?fmt=json`)),
  ) as unknown[];
  console.log(`  ${s.code} ${s.name}: ${spp.length} species, ${hot.length} hotspots`);
}
console.log("done");
