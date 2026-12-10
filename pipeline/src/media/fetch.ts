/**
 * Find, check and download one photo per species.
 *
 *   bun run media:fetch                   species with no photo yet
 *   bun run media:fetch --refresh         every species, replacing current choices
 *   bun run media:fetch --only a,b        these eBird codes only (implies --refresh)
 *   bun run media:fetch --limit 20        stop after 20 species (for a trial run)
 *
 * For each species: Wikidata finds the item by eBird code, then its Commons image; if that
 * is missing or not reusable, iNaturalist's curated photos are tried in order. The chosen
 * photo is downloaded once, in two sizes, to pipeline/.data/media/photo/{media_id}/ and
 * recorded in the content database's `media` table. `media:upload` copies the files to R2.
 *
 * Every decision, including why candidates were passed over, is saved to
 * pipeline/.data/raw/media/media-{date}/decisions.json.
 */
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { photoKey } from "@parava/shared";
import { Db, lit } from "../db/duck.ts";
import { migrateAll } from "../db/migrate.ts";
import { dbFile, defaultPaths, localKey, type Paths, rawDir } from "../db/paths.ts";
import { fromCommons, fromInat, type PhotoCandidate, type Verdict } from "./select.ts";
import {
  commonsPages,
  download,
  inatTaxonByName,
  inatTaxonPhotos,
  wikidataByEbird,
} from "./sources.ts";

type Species = {
  taxon_id: string;
  code: string;
  sci_name: string;
  en_name: string;
};

export interface Decision {
  taxonId: string;
  code: string;
  enName: string;
  qid: string | null;
  chosen: string | null;
  source: string | null;
  rejected: string[];
}

interface Options {
  refresh: boolean;
  only: string[] | null;
  limit: number | null;
}

function parseArgs(argv: string[]): Options {
  const opts: Options = { refresh: false, only: null, limit: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--refresh") opts.refresh = true;
    else if (a === "--only") opts.only = (argv[++i] ?? "").split(",").filter(Boolean);
    else if (a === "--limit") opts.limit = Number(argv[++i]);
    else throw new Error(`unknown option ${a}`);
  }
  if (opts.limit !== null && !(opts.limit > 0)) throw new Error("--limit needs a number");
  return opts;
}

/** Download both sizes unless they are already on disk. */
async function fetchFiles(p: Paths, c: PhotoCandidate): Promise<void> {
  for (const [size, url] of [
    ["sm", c.smUrl],
    ["lg", c.lgUrl],
  ] as const) {
    const dest = localKey(p, photoKey(c.mediaId, size));
    if (existsSync(dest)) continue;
    mkdirSync(dirname(dest), { recursive: true });
    await download(url, dest);
  }
}

const insertSql = (taxonId: string, c: PhotoCandidate, release: string) => `
  INSERT INTO media (media_id, taxon_id, kind, source_id, external_id, url, width_px, height_px,
                     credit, licence, rank, selected, release_id)
  VALUES (${lit(c.mediaId)}, ${lit(taxonId)}, 'photo', ${lit(c.source)}, ${lit(c.externalId)},
          ${lit(c.lgUrl)}, ${c.width}, ${c.height}, ${lit(c.credit)}, ${lit(c.licence)}, 1, TRUE,
          ${lit(release)})`;

/** Record choices in one transaction, replacing each species' previous photo. */
async function save(content: Db, chosen: [string, PhotoCandidate][], release: string) {
  if (!chosen.length) return;
  await content.run("BEGIN TRANSACTION");
  try {
    const ids = chosen.map(([t]) => lit(t)).join(", ");
    await content.run(`DELETE FROM media WHERE kind = 'photo' AND taxon_id IN (${ids})`);
    for (const [taxonId, c] of chosen) await content.run(insertSql(taxonId, c, release));
    await content.run("COMMIT");
  } catch (e) {
    await content.run("ROLLBACK");
    throw e;
  }
}

export async function fetchPhotos(p: Paths, opts: Options, log = console.log): Promise<Decision[]> {
  await migrateAll(p, () => {});
  const base = await Db.open(dbFile(p, "base"), { readOnly: true });
  let species: Species[];
  try {
    // iNaturalist follows eBird's names closely, so search by the eBird 2025 name.
    species = await base.rows<Species>(`
      SELECT s.taxon_id, x.external_id AS code, coalesce(n.sci_name, s.sci_name) AS sci_name,
             s.en_name
      FROM current_species s
      JOIN taxon_xref x ON x.taxon_id = s.taxon_id AND x.system = 'ebird'
      LEFT JOIN taxon_name n ON n.taxon_id = s.taxon_id AND n.authority = 'ebird-2025'
      ORDER BY s.sort_order`);
  } finally {
    base.close();
  }

  const content = await Db.open(dbFile(p, "content"));
  try {
    const existing = await content.rows<{ media_id: string; taxon_id: string; selected: boolean }>(
      "SELECT media_id, taxon_id, selected FROM media WHERE kind = 'photo'",
    );
    const withPhoto = new Set(existing.filter((r) => r.selected).map((r) => r.taxon_id));
    let todo = opts.only
      ? species.filter((s) => opts.only?.includes(s.code))
      : species.filter((s) => opts.refresh || !withPhoto.has(s.taxon_id));
    if (opts.limit) todo = todo.slice(0, opts.limit);
    log(`${todo.length} of ${species.length} species to look up`);
    if (!todo.length) return [];

    // 1. Wikidata, then Commons for every image found
    const wd = await wikidataByEbird(todo.map((s) => s.code));
    log(
      `Wikidata: ${wd.size} items, ${[...wd.values()].filter((h) => h.image).length} with an image`,
    );
    const titles = [...new Set([...wd.values()].flatMap((h) => (h.image ? [h.image] : [])))];
    const pages = await commonsPages(titles);
    const commonsVerdict = new Map<string, Verdict>();
    for (const s of todo) {
      const title = wd.get(s.code)?.image;
      if (!title) continue;
      const page = pages.get(title);
      commonsVerdict.set(
        s.code,
        page ? fromCommons(page) : { ok: false, reason: "not on Commons" },
      );
    }

    // 2. iNaturalist for the species Commons can't serve
    const needInat = todo.filter((s) => !commonsVerdict.get(s.code)?.ok);
    const inatId = new Map<string, number>();
    for (const s of needInat) {
      const id = wd.get(s.code)?.inatTaxonId ?? (await inatTaxonByName(s.sci_name));
      if (id) inatId.set(s.code, id);
    }
    const inatPhotos = await inatTaxonPhotos([...new Set(inatId.values())]);
    log(
      `iNaturalist: looked up ${inatId.size} of ${needInat.length} species without a Commons photo`,
    );

    // 3. Choose and download, first acceptable candidate wins
    const taken = new Map(existing.map((r) => [r.media_id, r.taxon_id]));
    const release = `media-${new Date().toISOString().slice(0, 10)}`;
    const decisions: Decision[] = [];
    const chosen: [string, PhotoCandidate][] = [];
    for (const [i, s] of todo.entries()) {
      const candidates: { label: string; verdict: Verdict }[] = [];
      const cv = commonsVerdict.get(s.code);
      if (cv) candidates.push({ label: `commons ${wd.get(s.code)?.image}`, verdict: cv });
      const id = inatId.get(s.code);
      for (const ph of id ? (inatPhotos.get(id) ?? []) : []) {
        candidates.push({ label: `inat ${ph.id}`, verdict: fromInat(ph) });
      }
      const rejected: string[] = [];
      let pick: PhotoCandidate | null = null;
      for (const { label, verdict } of candidates) {
        if (!verdict.ok) {
          rejected.push(`${label}: ${verdict.reason}`);
          continue;
        }
        const owner = taken.get(verdict.photo.mediaId);
        if (owner && owner !== s.taxon_id) {
          rejected.push(`${label}: already used for ${owner}`);
          continue;
        }
        try {
          await fetchFiles(p, verdict.photo);
          pick = verdict.photo;
          break;
        } catch (e) {
          rejected.push(`${label}: download failed (${(e as Error).message})`);
        }
      }
      if (!candidates.length)
        rejected.push(wd.has(s.code) ? "no image or iNaturalist taxon" : "not on Wikidata");
      if (pick) {
        taken.set(pick.mediaId, s.taxon_id);
        chosen.push([s.taxon_id, pick]);
      }
      decisions.push({
        taxonId: s.taxon_id,
        code: s.code,
        enName: s.en_name,
        qid: wd.get(s.code)?.qid ?? null,
        chosen: pick?.mediaId ?? null,
        source: pick?.source ?? null,
        rejected,
      });
      // Save every 50 species, so an interrupted run keeps what it has done
      if ((i + 1) % 50 === 0) {
        await save(content, chosen.splice(0), release);
        log(`  ${i + 1}/${todo.length}`);
      }
    }
    await save(content, chosen.splice(0), release);

    const dir = rawDir(p, "media", release);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "decisions.json"), JSON.stringify(decisions, null, 2));
    return decisions;
  } finally {
    content.close();
  }
}

if (import.meta.main) {
  try {
    const p = defaultPaths();
    const decisions = await fetchPhotos(p, parseArgs(process.argv.slice(2)));
    const by = (src: string | null) => decisions.filter((d) => d.source === src).length;
    console.log(
      `Chose ${decisions.length - by(null)} photos: ${by("commons")} from Commons, ` +
        `${by("inat")} from iNaturalist; ${by(null)} species still without one`,
    );
    for (const d of decisions.filter((x) => !x.chosen).slice(0, 15)) {
      console.log(`  none for ${d.code} (${d.enName}): ${d.rejected.join("; ")}`);
    }
    if (decisions.length) {
      const release = `media-${new Date().toISOString().slice(0, 10)}`;
      console.log(`Decisions: ${join(rawDir(p, "media", release), "decisions.json")}`);
    }
  } catch (e) {
    console.error((e as Error).message);
    process.exitCode = 1;
  }
}
