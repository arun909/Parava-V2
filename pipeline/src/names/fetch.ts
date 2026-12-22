/**
 * Fetch names in Indian languages from Wikidata, for every species on the checklist.
 *
 *   bun run names:fetch
 *
 * Finds each species' Wikidata item by eBird code (P3444), or by scientific name (P225) when
 * no item carries the code, then takes its label and every alias in our ten languages. The
 * names are saved verbatim, unfiltered, to
 * pipeline/.data/sources/wikidata/wikidata-names-{date}/names.json, and the release is added
 * to pipeline/sources.json with its checksum. Load it with:
 *
 *   bun run db:load wikidata wikidata-names-{date}
 *
 * The loader drops names in the wrong script and marks the rest unreviewed.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { LOCAL_LANGS } from "@parava/shared";
import { Db } from "../db/duck.ts";
import { sha256Dir } from "../db/manifest.ts";
import { dbFile, defaultPaths, type Paths, sourcesDir } from "../db/paths.ts";
import { politeGet } from "../media/sources.ts";

/** One name as Wikidata gives it. `kind` is the item's label or one of its aliases. */
export interface RawName {
  code: string;
  qid: string;
  lang: string;
  name: string;
  kind: "label" | "alias";
}

interface SparqlResult {
  results: { bindings: Record<string, { value: string } | undefined>[] };
}

const langFilter = LOCAL_LANGS.map((l) => JSON.stringify(l.code)).join(", ");

/** Labels and aliases in our languages for the items matched by `match` (binds ?code, ?item). */
async function namesWhere(match: string): Promise<RawName[]> {
  const query = `SELECT ?code ?item ?name ?kind WHERE {
    ${match}
    { ?item rdfs:label ?name . BIND("label" AS ?kind) }
    UNION { ?item skos:altLabel ?name . BIND("alias" AS ?kind) }
    FILTER(LANG(?name) IN (${langFilter}))
  }`;
  const url = `https://query.wikidata.org/sparql?query=${encodeURIComponent(query)}`;
  const res = await politeGet(url, "application/sparql-results+json");
  const data = (await res.json()) as SparqlResult;
  const out: RawName[] = [];
  for (const b of data.results.bindings) {
    const code = b.code?.value;
    const item = b.item?.value;
    const name = (b.name as { value: string; "xml:lang"?: string } | undefined) ?? undefined;
    if (!code || !item || !name) continue;
    out.push({
      code,
      qid: item.replace(/^.*\//, ""),
      lang: name["xml:lang"] ?? "",
      name: name.value,
      kind: b.kind?.value === "label" ? "label" : "alias",
    });
  }
  return out;
}

function chunks<T>(xs: T[], n: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n));
  return out;
}

/** Items that answer to a code, so we know which species still need the name fallback. */
async function itemsByCode(codes: string[]): Promise<Set<string>> {
  const found = new Set<string>();
  for (const batch of chunks(codes, 200)) {
    const values = batch.map((c) => JSON.stringify(c)).join(" ");
    const query = `SELECT ?code WHERE { VALUES ?code { ${values} } ?item wdt:P3444 ?code . }`;
    const url = `https://query.wikidata.org/sparql?query=${encodeURIComponent(query)}`;
    const data = (await (
      await politeGet(url, "application/sparql-results+json")
    ).json()) as SparqlResult;
    for (const b of data.results.bindings) if (b.code?.value) found.add(b.code.value);
  }
  return found;
}

export async function fetchNames(p: Paths, log = console.log): Promise<string> {
  const base = await Db.open(dbFile(p, "base"), { readOnly: true });
  let species: { code: string; sci_name: string; ebird_sci: string | null }[];
  try {
    species = await base.rows(`
      SELECT x.external_id AS code, s.sci_name, n.sci_name AS ebird_sci
      FROM current_species s
      JOIN taxon_xref x ON x.taxon_id = s.taxon_id AND x.system = 'ebird'
      LEFT JOIN taxon_name n ON n.taxon_id = s.taxon_id AND n.authority = 'ebird-2025'
      ORDER BY s.sort_order`);
  } finally {
    base.close();
  }
  log(`${species.length} species; querying Wikidata in ${LOCAL_LANGS.length} languages`);

  const names: RawName[] = [];
  for (const batch of chunks(species, 150)) {
    const values = batch.map((s) => JSON.stringify(s.code)).join(" ");
    names.push(...(await namesWhere(`VALUES ?code { ${values} } ?item wdt:P3444 ?code .`)));
  }

  // Species with no item carrying their eBird code: try the scientific name instead
  const withItem = await itemsByCode(species.map((s) => s.code));
  const missing = species.filter((s) => !withItem.has(s.code));
  for (const s of missing) {
    for (const sci of new Set([s.sci_name, s.ebird_sci].filter(Boolean) as string[])) {
      const hits = await namesWhere(
        `BIND(${JSON.stringify(s.code)} AS ?code) ?item wdt:P225 ${JSON.stringify(sci)} ; wdt:P105 wd:Q7432 .`,
      );
      if (hits.length) {
        names.push(...hits);
        break;
      }
    }
  }
  const coded = new Set(names.map((n) => n.code));
  log(
    `${withItem.size} species found by eBird code, ${missing.length} looked up by scientific name; ` +
      `${names.length} names for ${coded.size} species`,
  );

  const date = new Date().toISOString().slice(0, 10);
  const releaseId = `wikidata-names-${date}`;
  const rel = join("wikidata", releaseId);
  const dir = join(sourcesDir(p), rel);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "names.json"), JSON.stringify(names, null, 1));
  const sha = await sha256Dir(dir);

  // Register (or replace) the release in sources.json
  const manifest = JSON.parse(readFileSync(p.manifestFile, "utf8")) as {
    releases: Record<string, unknown>[];
  };
  manifest.releases = manifest.releases.filter((r) => r.release_id !== releaseId);
  manifest.releases.push({
    release_id: releaseId,
    source_id: "wikidata",
    version: date,
    published: date,
    status: "final",
    format: "json-dir",
    file: rel,
    sha256: sha,
    url: "https://query.wikidata.org/",
    notes:
      "Labels and aliases in hi, ta, ml, bn, mr, kn, te, gu, or, as (src/names/fetch.ts). CC0. Unreviewed: the loader drops names in the wrong script.",
  });
  writeFileSync(p.manifestFile, `${JSON.stringify(manifest, null, 2)}\n`);
  return releaseId;
}

if (import.meta.main) {
  try {
    const id = await fetchNames(defaultPaths());
    console.log(`Saved ${id}. Load it with: bun run db:load wikidata ${id}`);
  } catch (e) {
    console.error((e as Error).message);
    process.exitCode = 1;
  }
}
