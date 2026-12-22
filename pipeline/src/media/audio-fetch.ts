/**
 * Find recordings on xeno-canto (API v3) and choose up to two per species: a song and a call.
 *
 *   bun run audio:fetch                   species with no recording yet
 *   bun run audio:fetch --refresh         every species, replacing current choices
 *   bun run audio:fetch --only a,b        these eBird codes only (implies --refresh)
 *   bun run audio:fetch --limit 20        stop after 20 species (for a trial run)
 *
 * Needs XENO_CANTO_API_KEY in pipeline/.env. Searches recordings from India first and, if none
 * is usable, from anywhere (nearby countries are preferred; see audio-select.ts). Nothing is
 * downloaded: the choices go to the content database's `media` table (kind 'audio') with the
 * recordist, licence, place and date, and the site plays the file from xeno-canto.
 *
 * Every decision is saved to pipeline/.data/raw/audio/audio-{date}/decisions.json.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Db, lit } from "../db/duck.ts";
import { migrateAll } from "../db/migrate.ts";
import { dbFile, defaultPaths, type Paths, rawDir } from "../db/paths.ts";
import {
  type AudioCandidate,
  chooseRecordings,
  unusable,
  type XcRecording,
} from "./audio-select.ts";
import { politeGet } from "./sources.ts";

const API = "https://xeno-canto.org/api/3/recordings";

interface XcPage {
  numRecordings?: string | number;
  numPages?: number;
  recordings?: XcRecording[];
  error?: string;
  message?: string;
}

type Species = {
  taxon_id: string;
  code: string;
  en_name: string;
  sci_name: string;
  ebird_sci: string | null;
  ebird_en: string | null;
};

interface Decision {
  code: string;
  enName: string;
  searched: string[];
  found: number;
  chosen: string[];
  rejected: Record<string, number>;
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

function apiKey(): string {
  const key = process.env.XENO_CANTO_API_KEY?.trim();
  if (!key) {
    throw new Error(
      "XENO_CANTO_API_KEY is not set. Add it to pipeline/.env and run with bun run audio:fetch",
    );
  }
  return key;
}

/** One page of search results. The key is kept out of every error message. */
async function search(query: string, key: string): Promise<XcPage> {
  const params = new URLSearchParams({ query, per_page: "100", key });
  try {
    const res = await politeGet(`${API}?${params}`, "application/json");
    const page = (await res.json()) as XcPage;
    if (page.error) throw new Error(`${page.error}: ${page.message ?? ""}`);
    return page;
  } catch (e) {
    throw new Error(`xeno-canto search "${query}": ${(e as Error).message.replaceAll(key, "***")}`);
  }
}

const q = (v: string) => (/\s/.test(v) ? `"${v}"` : v);

/**
 * Search India, then everywhere, under each scientific name the species goes by; then by
 * English name, for species whose genus our checklist has renamed but xeno-canto (which
 * follows IOC) has not, e.g. Shikra: Tachyspiza badia here, Accipiter badius there.
 */
async function findFor(s: Species, key: string): Promise<{ picks: AudioCandidate[]; d: Decision }> {
  const d: Decision = {
    code: s.code,
    enName: s.en_name,
    searched: [],
    found: 0,
    chosen: [],
    rejected: {},
  };
  const names = [...new Set([s.sci_name, s.ebird_sci].filter(Boolean) as string[])];
  for (const scope of ["cnt:india", ""]) {
    for (const name of names) {
      const [gen, sp] = name.split(" ") as [string, string];
      const query = [`gen:${q(gen)}`, `sp:${q(sp)}`, scope].filter(Boolean).join(" ");
      d.searched.push(query);
      const recs = (await search(query, key)).recordings ?? [];
      d.found += recs.length;
      for (const r of recs) {
        const why = unusable(r, gen, sp);
        if (why) d.rejected[why] = (d.rejected[why] ?? 0) + 1;
      }
      const picks = chooseRecordings(recs, gen, sp);
      if (picks.length) {
        d.chosen = picks.map((p) => `${p.mediaId} (${p.soundType}, ${p.place ?? "?"})`);
        return { picks, d };
      }
    }
  }
  // English-name fallback: only recordings xeno-canto files under exactly that name count,
  // and all must be one species (the first match's genus and epithet).
  const enNames = [...new Set([s.en_name, s.ebird_en].filter(Boolean) as string[])];
  for (const scope of ["cnt:india", ""]) {
    for (const en of enNames) {
      const query = [`en:"${en}"`, scope].filter(Boolean).join(" ");
      d.searched.push(query);
      const recs = ((await search(query, key)).recordings ?? []).filter(
        (r) => r.en?.toLowerCase() === en.toLowerCase(),
      );
      d.found += recs.length;
      const first = recs[0];
      if (!first) continue;
      for (const r of recs) {
        const why = unusable(r, first.gen, first.sp);
        if (why) d.rejected[why] = (d.rejected[why] ?? 0) + 1;
      }
      const picks = chooseRecordings(recs, first.gen, first.sp);
      if (picks.length) {
        d.chosen = picks.map(
          (p) => `${p.mediaId} (${p.soundType}, ${p.place ?? "?"}; as ${first.gen} ${first.sp})`,
        );
        return { picks, d };
      }
    }
  }
  return { picks: [], d };
}

const insertSql = (taxonId: string, c: AudioCandidate, rank: number, release: string) => `
  INSERT INTO media (media_id, taxon_id, kind, source_id, external_id, url, sound_type,
                     duration_s, credit, licence, rank, selected, release_id, place, recorded_on)
  VALUES (${lit(`${c.mediaId}-${taxonId}`)}, ${lit(taxonId)}, 'audio', 'xeno-canto',
          ${lit(c.externalId)}, ${lit(c.fileUrl)}, ${lit(c.soundType)},
          ${c.durationS === null ? "NULL" : Math.min(c.durationS, 32767)}, ${lit(c.credit)},
          ${lit(c.licence)}, ${rank}, TRUE, ${lit(release)},
          ${c.place === null ? "NULL" : lit(c.place)},
          ${c.recordedOn === null ? "NULL" : lit(c.recordedOn)})`;

/** Record choices in one transaction, replacing each species' previous recordings. */
async function save(content: Db, chosen: [string, AudioCandidate[]][], release: string) {
  if (!chosen.length) return;
  await content.run("BEGIN TRANSACTION");
  try {
    const ids = chosen.map(([t]) => lit(t)).join(", ");
    await content.run(`DELETE FROM media WHERE kind = 'audio' AND taxon_id IN (${ids})`);
    for (const [taxonId, picks] of chosen)
      for (const [i, c] of picks.entries())
        await content.run(insertSql(taxonId, c, i + 1, release));
    await content.run("COMMIT");
  } catch (e) {
    await content.run("ROLLBACK");
    throw e;
  }
}

export async function fetchAudio(p: Paths, opts: Options, log = console.log): Promise<Decision[]> {
  const key = apiKey();
  await migrateAll(p, () => {});
  const base = await Db.open(dbFile(p, "base"), { readOnly: true });
  let species: Species[];
  try {
    species = await base.rows<Species>(`
      SELECT s.taxon_id, x.external_id AS code, s.en_name, s.sci_name, n.sci_name AS ebird_sci,
             n.en_name AS ebird_en
      FROM current_species s
      JOIN taxon_xref x ON x.taxon_id = s.taxon_id AND x.system = 'ebird'
      LEFT JOIN taxon_name n ON n.taxon_id = s.taxon_id AND n.authority = 'ebird-2025'
      ORDER BY s.sort_order`);
  } finally {
    base.close();
  }

  const content = await Db.open(dbFile(p, "content"));
  const release = `audio-${new Date().toISOString().slice(0, 10)}`;
  const decisions: Decision[] = [];
  try {
    const have = new Set(
      (
        await content.rows<{ taxon_id: string }>(
          "SELECT DISTINCT taxon_id FROM media WHERE kind = 'audio' AND selected",
        )
      ).map((r) => r.taxon_id),
    );
    let todo = opts.only
      ? species.filter((s) => opts.only?.includes(s.code))
      : species.filter((s) => opts.refresh || !have.has(s.taxon_id));
    if (opts.limit) todo = todo.slice(0, opts.limit);
    log(`${todo.length} of ${species.length} species to look up on xeno-canto`);

    const chosen: [string, AudioCandidate[]][] = [];
    for (const [i, s] of todo.entries()) {
      const { picks, d } = await findFor(s, key);
      decisions.push(d);
      if (picks.length) chosen.push([s.taxon_id, picks]);
      // Save every 25 species, so an interrupted run keeps what it has done
      if ((i + 1) % 25 === 0) {
        await save(content, chosen.splice(0), release);
        log(`  ${i + 1}/${todo.length}`);
      }
    }
    await save(content, chosen.splice(0), release);
  } finally {
    content.close();
    if (decisions.length) {
      const dir = rawDir(p, "audio", release);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "decisions.json"), JSON.stringify(decisions, null, 2));
    }
  }
  return decisions;
}

if (import.meta.main) {
  try {
    const p = defaultPaths();
    const decisions = await fetchAudio(p, parseArgs(process.argv.slice(2)));
    const none = decisions.filter((d) => !d.chosen.length);
    const recs = decisions.reduce((t, d) => t + d.chosen.length, 0);
    console.log(
      `Chose ${recs} recordings for ${decisions.length - none.length} species; ${none.length} without one`,
    );
    for (const d of none.slice(0, 15)) {
      const why = Object.entries(d.rejected).map(([k, n]) => `${k} ×${n}`);
      console.log(
        `  none for ${d.code} (${d.enName}): ${d.found} found${why.length ? `; ${why.join(", ")}` : ""}`,
      );
    }
  } catch (e) {
    console.error((e as Error).message);
    process.exitCode = 1;
  }
}
