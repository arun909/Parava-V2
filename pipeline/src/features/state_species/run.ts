/**
 * Build state_species on its own until the integration step registers it:
 *
 *   PARAVA_DATA_DIR=<copy> bun pipeline/src/features/state_species/run.ts [release] [--force]
 *
 * Applies schema.sql when state_species lacks its columns, then runs the refresh for this
 * feature alone (reusing the release's cube and species_profile builds), prints the checks,
 * the status counts and a few species' results. Writes the derived database in PARAVA_DATA_DIR.
 */
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { openDerived, pickRelease } from "../../cube/build.ts";
import { lit } from "../../db/duck.ts";
import { defaultPaths } from "../../db/paths.ts";
import { cubeFeature, profileFeature } from "../cube.ts";
import { refreshRelease } from "../runner.ts";
import { publishStateSpecies } from "./publish.ts";
import { stateSpeciesFeature } from "./register.ts";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { force: { type: "boolean" }, threads: { type: "string" } },
});

const p = defaultPaths();
const db = await openDerived(p);
const t0 = performance.now();
try {
  await db.run(`SET threads = ${Number(values.threads ?? 2)}`);
  const has = await db.count(
    "SELECT count(*) FROM information_schema.columns WHERE table_name = 'state_species' AND column_name = 'year_from'",
  );
  if (!has) {
    console.log("applying state_species/schema.sql");
    await db.run(readFileSync(new URL("./schema.sql", import.meta.url), "utf8"));
  }
  const releaseId = await pickRelease(db, positionals[0]);
  const r = await refreshRelease(db, p, releaseId, {
    features: [cubeFeature, profileFeature, stateSpeciesFeature],
    only: stateSpeciesFeature.name,
    force: values.force,
    log: console.log,
  });
  for (const c of r.checks)
    if (c.feature === stateSpeciesFeature.name || !c.ok || c.feature === "runner")
      console.log(`${c.ok ? "ok  " : "FAIL"} ${c.feature}: ${c.id} - ${c.detail}`);
  const rel = lit(releaseId);
  console.log(
    await db.rows(
      `SELECT status, count(*)::INTEGER AS n FROM feature_status WHERE release_id = ${rel} AND feature = 'state_species' GROUP BY 1 ORDER BY 1`,
    ),
  );
  console.log(
    await db.rows(
      `SELECT occurrence, status, count(*)::INTEGER AS n FROM state_species WHERE release_id = ${rel} GROUP BY ALL ORDER BY ALL`,
    ),
  );
  const results = await publishStateSpecies(db, releaseId);
  for (const code of ["houcro1", "indpit1", "rossta2", "sibcra1"]) {
    const [t] = await db.rows<{ taxon_id: string }>(
      `SELECT taxon_id FROM base.taxon_xref WHERE system = 'ebird' AND external_id = ${lit(code)}`,
    );
    console.log(code, JSON.stringify(t ? results.get(t.taxon_id) : null));
  }
  console.log(
    `${r.ok ? "all checks pass" : "CHECKS FAILED"} in ${Math.round((performance.now() - t0) / 1000)} s`,
  );
  if (!r.ok) process.exitCode = 1;
} finally {
  db.close();
}
