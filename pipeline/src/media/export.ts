/**
 * Selected photos from the content database, shaped for the site, and a dev copy of the files.
 */
import { copyFileSync, existsSync, mkdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { type PhotoSource, photoKey, type SpeciesCall, type SpeciesPhoto } from "@parava/shared";
import sharp from "sharp";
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

/** WebP quality for the site's copies (the JPEGs fetched from the source stay as they are). */
const WEBP_QUALITY = 80;

/** The site serves each photo as WebP, beside its source JPEG: media/photo/{id}/sm.webp. */
export const webpKey = (jpgKey: string): string => jpgKey.replace(/\.jpg$/, ".webp");
const jpgKey = (key: string): string => key.replace(/\.webp$/, ".jpg");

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
      sm: { src: webpKey(sm), ...smallSize(r.source_id, width, height) },
      lg: { src: webpKey(lg), width, height },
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
 * Write each photo into the site's data folder (site/public/data/media/…) as WebP. The WebP is
 * made once from the source JPEG and kept beside it in the warehouse (pipeline/.data/media/…),
 * so later exports only copy it. Returns how many files were converted and copied.
 */
export async function copyPhotos(
  photos: Iterable<SpeciesPhoto>,
  p: Paths,
  publicDir: string,
): Promise<{ converted: number; copied: number }> {
  let converted = 0;
  let copied = 0;
  for (const ph of photos) {
    for (const key of [ph.sm.src, ph.lg.src]) {
      const jpg = localKey(p, jpgKey(key));
      const webp = localKey(p, key);
      if (!existsSync(webp) || statSync(webp).mtimeMs < statSync(jpg).mtimeMs) {
        await sharp(jpg).webp({ quality: WEBP_QUALITY }).toFile(webp);
        converted++;
      }
      const to = join(publicDir, key);
      if (existsSync(to) && statSync(to).size === statSync(webp).size) continue;
      mkdirSync(dirname(to), { recursive: true });
      copyFileSync(webp, to);
      copied++;
    }
  }
  return { converted, copied };
}
