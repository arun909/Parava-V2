/**
 * Local names from Wikidata (src/names/fetch.ts) into taxon_local_name.
 *
 * Keeps a name only if it is written in its language's script, so English labels and Latin
 * transliterations filed under an Indian language are dropped. Every name is unreviewed.
 * Replaces the names of any earlier Wikidata release, so one release is current at a time.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { inLangScript, LOCAL_LANGS } from "@parava/shared";
import type { RawName } from "../../names/fetch.ts";
import { type Db, lit } from "../duck.ts";
import type { ReleaseEntry } from "../manifest.ts";
import { LoadError } from "./common.ts";
import type { StepLog } from "./india-checklist.ts";

export async function loadWikidataNames(
  db: Db,
  dir: string,
  r: ReleaseEntry,
  log: StepLog,
): Promise<void> {
  const raw = JSON.parse(readFileSync(join(dir, "names.json"), "utf8")) as RawName[];
  if (!Array.isArray(raw)) throw new LoadError("names.json is not a list");

  const codes = new Map(
    (
      await db.rows<{ code: string; taxon_id: string }>(
        "SELECT external_id AS code, taxon_id FROM taxon_xref WHERE system = 'ebird'",
      )
    ).map((x) => [x.code, x.taxon_id]),
  );
  const script = new Map(LOCAL_LANGS.map((l) => [l.code, l.script]));

  // One row per (taxon, lang, name); a label wins over the same text as an alias
  const rows = new Map<string, { taxon: string; lang: string; name: string; label: boolean }>();
  let wrongScript = 0;
  let unknown = 0;
  for (const n of raw) {
    const taxon = codes.get(n.code);
    if (!taxon) {
      unknown++;
      continue;
    }
    const name = n.name.normalize("NFC").replace(/\s+/g, " ").trim();
    if (!script.has(n.lang) || !inLangScript(name, n.lang)) {
      wrongScript++;
      continue;
    }
    const key = `${taxon}\t${n.lang}\t${name}`;
    const prev = rows.get(key);
    rows.set(key, { taxon, lang: n.lang, name, label: prev?.label || n.kind === "label" });
  }

  // Older Wikidata releases' names are replaced, not added to
  await db.run(`DELETE FROM taxon_local_name WHERE release_id IN (
    SELECT release_id FROM source_release WHERE source_id = 'wikidata')`);
  const values = [...rows.values()].map(
    (x) =>
      `(${lit(x.taxon)}, ${lit(x.lang)}, ${lit(x.name)}, ${lit(script.get(x.lang) ?? "")}, ${x.label}, ${lit(r.release_id)})`,
  );
  for (let i = 0; i < values.length; i += 500) {
    await db.run(`INSERT INTO taxon_local_name
      (taxon_id, lang, name, script, is_preferred, release_id)
      VALUES ${values.slice(i, i + 500).join(", ")}`);
  }

  const byLang = await db.rows<{ lang: string; species: number; names: number }>(`
    SELECT lang, count(DISTINCT taxon_id)::INTEGER AS species, count(*)::INTEGER AS names
    FROM taxon_local_name WHERE release_id = ${lit(r.release_id)} GROUP BY 1 ORDER BY 2 DESC`);
  log(
    `  ${rows.size} names kept; ${wrongScript} dropped for the wrong script` +
      (unknown ? `, ${unknown} for species not on our checklist` : ""),
  );
  for (const l of byLang) log(`    ${l.lang}: ${l.species} species, ${l.names} names`);
}
