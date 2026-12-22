/**
 * Selected photos from the content database, shaped for the site, and a dev copy of the files.
 */
import { copyFileSync, existsSync, mkdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { type PhotoSource, photoKey, type SpeciesCall, type SpeciesPhoto } from "@parava/shared";
import type { Db } from "../db/duck.ts";
import { localKey, type Paths } from "../db/paths.ts";
import { licenceUrl, smallSize, sourceUrl } from "./select.ts";

type MediaRow = {
  media_id: string;
  taxon_id: string;
  source_id: PhotoSource;
  external_id: string;
  width_px: number;
  height_px: number;
  credit: string;
  licence: string;
};

/** taxon_id → its selected photo. Photos whose files aren't on disk are left out. */
export async function readPhotos(content: Db, p: Paths): Promise<Map<string, SpeciesPhoto>> {
  const rows = await content.rows<MediaRow>(`
    SELECT media_id, taxon_id, source_id, external_id, width_px, height_px, credit, licence
    FROM media WHERE kind = 'photo' AND selected ORDER BY taxon_id, rank`);
  const out = new Map<string, SpeciesPhoto>();
  for (const r of rows) {
    if (out.has(r.taxon_id)) continue;
    const sm = photoKey(r.media_id, "sm");
    const lg = photoKey(r.media_id, "lg");
    if (!existsSync(localKey(p, sm)) || !existsSync(localKey(p, lg))) continue;
    const width = Number(r.width_px);
    const height = Number(r.height_px);
    out.set(r.taxon_id, {
      sm: { src: sm, ...smallSize(r.source_id, width, height) },
      lg: { src: lg, width, height },
      credit: r.credit,
      licence: r.licence,
      licenceUrl: licenceUrl(r.licence),
      source: r.source_id,
      sourceUrl: sourceUrl(r.source_id, r.external_id),
    });
  }
  return out;
}

type CallRow = {
  taxon_id: string;
  external_id: string;
  url: string;
  sound_type: SpeciesCall["type"];
  duration_s: number | null;
  credit: string;
  licence: string;
  place: string | null;
  recorded_on: string | null;
};

/** "CC BY-NC-ND 4.0" → its deed. Unlike photos, recordings may carry ND licences. */
const audioLicenceUrl = (licence: string): string | null => {
  const m = /^CC ((?:BY|NC|SA|ND)(?:-(?:NC|SA|ND))*) (\d\.\d)$/.exec(licence);
  if (m) return `https://creativecommons.org/licenses/${m[1]?.toLowerCase()}/${m[2]}/`;
  return licence.startsWith("CC0") ? "https://creativecommons.org/publicdomain/zero/1.0/" : null;
};

/** taxon_id → its selected recordings, in rank order (song first). */
export async function readCalls(content: Db): Promise<Map<string, SpeciesCall[]>> {
  const cols = new Set(
    (await content.rows<{ column_name: string }>("DESCRIBE media")).map((c) => c.column_name),
  );
  if (!cols.has("place")) return new Map(); // migration 002 not applied: no audio fetched yet
  const rows = await content.rows<CallRow>(`
    SELECT taxon_id, external_id, url, sound_type, duration_s, credit, licence, place, recorded_on
    FROM media WHERE kind = 'audio' AND selected ORDER BY taxon_id, rank`);
  const out = new Map<string, SpeciesCall[]>();
  for (const r of rows) {
    const list = out.get(r.taxon_id) ?? [];
    list.push({
      src: r.url,
      type: r.sound_type,
      durationS: r.duration_s === null ? null : Number(r.duration_s),
      credit: r.credit,
      licence: r.licence,
      licenceUrl: audioLicenceUrl(r.licence),
      sourceUrl: `https://xeno-canto.org/${r.external_id}`,
      place: r.place,
      recordedOn: r.recorded_on,
    });
    out.set(r.taxon_id, list);
  }
  return out;
}

/**
 * Copy the photo files into the site's dev data folder (site/public/data/media/…), so
 * `astro dev` shows them without R2. Skips files already there with the same size.
 */
export function copyPhotos(photos: Iterable<SpeciesPhoto>, p: Paths, publicDir: string): number {
  let copied = 0;
  for (const ph of photos) {
    for (const key of [ph.sm.src, ph.lg.src]) {
      const from = localKey(p, key);
      const to = join(publicDir, key);
      if (existsSync(to) && statSync(to).size === statSync(from).size) continue;
      mkdirSync(dirname(to), { recursive: true });
      copyFileSync(from, to);
      copied++;
    }
  }
  return copied;
}
