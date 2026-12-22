/**
 * Build "where and when in India" for every bird on the checklist from the eBird Basic Dataset
 * loaded in the derived database (bun run db:load ebird-ebd ebird-ebd-<release>):
 *
 *   bun run wherewhen:build                     the latest loaded release, its last 10 full years
 *   bun run wherewhen:build --from 2016 --to 2025
 *
 * Writes pipeline/.data/where-when/: effort.json (the checklists counted, shared by every bird),
 * {code}.json for each bird a counted checklist reports, and index.json (code → checklists
 * reporting it, 0 for none). Then copies them to site/public/data/where-when/ (db:export-site
 * copies them again after it clears that folder; restart a running dev server after the first
 * build). Raw eBird records are never written, only counts per 25 km cell, week and state.
 *
 * Sensitive species (content/ebird/sensitive.json) are handled as in compute.ts.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import type { SensitiveEntry, WwEffortFile, WwIndex } from "@parava/shared";
import { Db } from "../db/duck.ts";
import { dbFile, defaultPaths } from "../db/paths.ts";
import { sharedEffort, speciesFile, stage, type WwSpecies } from "./compute.ts";
import { copyWhereWhen, wherewhenDir } from "./publish.ts";

const { values } = parseArgs({
  options: {
    release: { type: "string" },
    from: { type: "string" },
    to: { type: "string" },
  },
});

const repo = new URL("../../..", import.meta.url).pathname;
const paths = defaultPaths();

function readSensitive(): SensitiveEntry[] {
  const f = join(repo, "content", "ebird", "sensitive.json");
  return (JSON.parse(readFileSync(f, "utf8")) as { species: SensitiveEntry[] }).species;
}

const base = await Db.open(dbFile(paths, "base"), { readOnly: true });
const species = (
  await base.rows<{ taxon_id: string; code: string; status: string | null }>(`
    SELECT s.taxon_id, x.external_id AS code, s.migratory_status AS status
    FROM current_species s JOIN taxon_xref x ON x.taxon_id = s.taxon_id AND x.system = 'ebird'
    ORDER BY s.sort_order`)
).map((r): WwSpecies => ({ taxonId: r.taxon_id, code: r.code, status: r.status }));
const stateNames = new Map(
  (
    await base.rows<{ code: string; name: string }>(
      "SELECT scope_code AS code, name_en AS name FROM scope WHERE kind = 'state'",
    )
  ).map((r) => [r.code, r.name]),
);
base.close();

const sensitive = readSensitive();
const codes = new Set(species.map((s) => s.code));
const unknown = sensitive.filter((s) => !codes.has(s.code));
if (unknown.length)
  throw new Error(
    `content/ebird/sensitive.json: not on the checklist: ${unknown.map((s) => s.code).join(", ")}`,
  );

const db = await Db.open(dbFile(paths, "derived"), { readOnly: true });
try {
  const loads = await db.rows<{ release_id: string }>(
    "SELECT release_id FROM source_load WHERE source_id = 'ebird-ebd' ORDER BY loaded_at DESC",
  );
  const releaseId = values.release ?? loads[0]?.release_id;
  if (!releaseId) {
    console.error(
      "No eBird Basic Dataset is loaded. Download the India EBD with sampling event data, unpack it under " +
        "pipeline/.data/sources/ebird-ebd/<release>/, add it to pipeline/sources.json and run " +
        "bun run db:load ebird-ebd <release>.",
    );
    process.exit(1);
  }
  const last = await db.rows<{ y: number; m: number }>(
    `SELECT year(max(obs_date))::INTEGER AS y, month(max(obs_date))::INTEGER AS m
     FROM ebd_checklist WHERE release_id = '${releaseId.replaceAll("'", "''")}'`,
  );
  const lastFull = last[0] ? (last[0].m === 12 ? last[0].y : last[0].y - 1) : 0;
  const to = values.to ? Number(values.to) : lastFull;
  const from = values.from ? Number(values.from) : to - 9;
  const release = releaseId.replace(/^ebird-ebd-/, "");
  const built = new Date().toISOString().slice(0, 10);
  const opts = {
    release,
    years: [from, to] as [number, number],
    built,
    sensitive: new Map(sensitive.map((s) => [s.code, s.rules])),
    stateName: (c: string) => stateNames.get(c) ?? c,
  };

  const t0 = performance.now();
  const n = await stage(db, releaseId, opts.years);
  console.log(`EBD ${release}, ${from}–${to}: ${n} complete checklists counted`);
  if (n === 0) throw new Error("no checklists qualify: check the years and the release");

  const out = wherewhenDir(paths);
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  const shared = await sharedEffort(db);
  const { cellMonths: _, ...effort } = shared;
  const effortFile: WwEffortFile = { ...effort, release, years: opts.years, built };
  writeFileSync(join(out, "effort.json"), JSON.stringify(effortFile));

  const index: WwIndex = { release, years: opts.years, species: {} };
  let withFile = 0;
  let moving = 0;
  for (const [i, sp] of species.entries()) {
    const file = await speciesFile(db, sp, shared, opts);
    index.species[sp.code] = file?.total ?? 0;
    if (file) {
      writeFileSync(join(out, `${sp.code}.json`), JSON.stringify(file));
      withFile++;
      if (file.movement.ok) moving++;
    }
    if ((i + 1) % 100 === 0) console.log(`  ${i + 1}/${species.length}`);
  }
  writeFileSync(join(out, "index.json"), JSON.stringify(index));
  console.log(
    `${withFile} of ${species.length} birds reported on counted checklists; ${moving} show a movement within India [${Math.round((performance.now() - t0) / 1000)} s]`,
  );
} finally {
  db.close();
}

const siteData = join(repo, "site", "public", "data");
if (existsSync(siteData)) {
  console.log(`${copyWhereWhen(paths, siteData)} files copied to ${join(siteData, "where-when")}`);
} else {
  console.log("site/public/data doesn't exist yet: db:export-site will copy them");
}
