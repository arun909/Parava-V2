/**
 * Network calls for photos: Wikidata (eBird code → Commons image and iNaturalist taxon),
 * the Commons API (licence, author, thumbnail URLs) and the iNaturalist API (curated photos).
 *
 * Polite by design: one request at a time per host with a gap between them, an identifying
 * User-Agent (Wikimedia's policy), and a back-off on 429 and 5xx. Set WIKIMEDIA_CONTACT in
 * pipeline/.env to add a contact URL or address to the User-Agent, as Wikimedia asks.
 */
import type { CommonsPage, InatPhoto } from "./select.ts";

const contact = process.env.WIKIMEDIA_CONTACT;
export const USER_AGENT = `ParavaPipeline/0.1 (non-commercial birding site for India${
  contact ? `; ${contact}` : ""
})`;

/** Minimum gap between requests to one host. iNaturalist asks for about one a second. */
const GAP_MS: Record<string, number> = {
  "query.wikidata.org": 1000,
  "commons.wikimedia.org": 250,
  "thumb.wikimedia.org": 300,
  "upload.wikimedia.org": 1000,
  "api.inaturalist.org": 1100,
  "xeno-canto.org": 1000,
};
const DEFAULT_GAP_MS = 200;
const TIMEOUT_MS = 60_000;
const MAX_TRIES = 4;
const MAX_BACKOFF_MS = 60_000;
const lastAt = new Map<string, number>();

/** GET with throttling and retries. Returns the response, or throws after 4 tries. */
export async function politeGet(url: string, accept?: string): Promise<Response> {
  const host = new URL(url).host;
  for (let attempt = 1; ; attempt++) {
    const wait = (lastAt.get(host) ?? 0) + (GAP_MS[host] ?? DEFAULT_GAP_MS) - Date.now();
    if (wait > 0) await Bun.sleep(wait);
    lastAt.set(host, Date.now());
    let res: Response | null = null;
    let problem: string;
    try {
      res = await fetch(url, {
        headers: { "User-Agent": USER_AGENT, ...(accept ? { Accept: accept } : {}) },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (res.ok) return res;
      problem = `HTTP ${res.status}`;
      if (res.status !== 429 && res.status < 500) attempt = MAX_TRIES; // not worth retrying
    } catch (e) {
      problem = (e as Error).name === "TimeoutError" ? "timed out" : (e as Error).message;
    }
    if (attempt >= MAX_TRIES) throw new Error(`${host}: ${problem} for ${url.slice(0, 160)}`);
    const after = Number(res?.headers.get("retry-after"));
    const waitMs = Math.min(
      Number.isFinite(after) && after > 0 ? after * 1000 : 5000 * attempt,
      MAX_BACKOFF_MS,
    );
    console.warn(`  ${host}: ${problem}; retrying in ${Math.round(waitMs / 1000)} s`);
    await Bun.sleep(waitMs);
  }
}

async function getJson<T>(url: string, accept?: string): Promise<T> {
  return (await (await politeGet(url, accept)).json()) as T;
}

function chunks<T>(xs: T[], n: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n));
  return out;
}

// ---------------------------------------------------------------- Wikidata

export interface WikidataHit {
  qid: string;
  /** Commons file title, e.g. "File:Pitta brachyura.jpg" */
  image: string | null;
  inatTaxonId: number | null;
}

interface SparqlResult {
  results: { bindings: Record<string, { value: string } | undefined>[] };
}

/** eBird code → the Wikidata item that carries it (P3444), with its image and iNaturalist ID. */
export async function wikidataByEbird(codes: string[]): Promise<Map<string, WikidataHit>> {
  const out = new Map<string, WikidataHit>();
  for (const batch of chunks(codes, 150)) {
    const values = batch.map((c) => JSON.stringify(c)).join(" ");
    const query = `SELECT ?code ?item ?image ?inat WHERE {
      VALUES ?code { ${values} }
      ?item wdt:P3444 ?code .
      OPTIONAL { ?item wdt:P18 ?image }
      OPTIONAL { ?item wdt:P3151 ?inat }
    }`;
    const url = `https://query.wikidata.org/sparql?query=${encodeURIComponent(query)}`;
    const data = await getJson<SparqlResult>(url, "application/sparql-results+json");
    for (const b of data.results.bindings) {
      const code = b.code?.value;
      const item = b.item?.value;
      if (!code || !item) continue;
      const hit = out.get(code) ?? {
        qid: item.replace(/^.*\//, ""),
        image: null,
        inatTaxonId: null,
      };
      // An item can have several images; keep the first one returned.
      const file = b.image?.value.replace(/^.*\/Special:FilePath\//, "");
      if (!hit.image && file) hit.image = `File:${decodeURIComponent(file)}`;
      const inat = Number(b.inat?.value);
      if (!hit.inatTaxonId && Number.isInteger(inat) && inat > 0) hit.inatTaxonId = inat;
      out.set(code, hit);
    }
  }
  return out;
}

// ---------------------------------------------------------------- Commons

interface CommonsResponse {
  query?: {
    normalized?: { from: string; to: string }[];
    pages?: CommonsPage[];
  };
}

/** Commons file title (as given) → its imageinfo page, with 500 px and 1280 px thumbnails. */
export async function commonsPages(titles: string[]): Promise<Map<string, CommonsPage>> {
  const out = new Map<string, CommonsPage>();
  for (const batch of chunks(titles, 50)) {
    const params = new URLSearchParams({
      action: "query",
      format: "json",
      formatversion: "2",
      prop: "imageinfo",
      iiprop: "url|size|mime|extmetadata",
      iiextmetadatafilter: "Artist|LicenseShortName",
      iiurlwidth: "500",
      titles: batch.join("|"),
    });
    const data = await getJson<CommonsResponse>(
      `https://commons.wikimedia.org/w/api.php?${params}`,
    );
    const byTitle = new Map((data.query?.pages ?? []).map((p) => [p.title, p]));
    const renamed = new Map((data.query?.normalized ?? []).map((n) => [n.from, n.to]));
    for (const t of batch) {
      const page = byTitle.get(renamed.get(t) ?? t);
      if (page) out.set(t, page);
    }
  }
  return out;
}

// ---------------------------------------------------------------- iNaturalist

interface InatTaxon {
  id: number;
  name: string;
  rank: string;
  is_active: boolean;
  taxon_photos?: { photo: InatPhoto }[];
}

/** iNaturalist taxon ID → its curated photos, in iNaturalist's order. */
export async function inatTaxonPhotos(ids: number[]): Promise<Map<number, InatPhoto[]>> {
  const out = new Map<number, InatPhoto[]>();
  for (const batch of chunks(ids, 30)) {
    const data = await getJson<{ results: InatTaxon[] }>(
      `https://api.inaturalist.org/v1/taxa/${batch.join(",")}`,
    );
    for (const t of data.results)
      out.set(
        t.id,
        (t.taxon_photos ?? []).map((p) => p.photo),
      );
  }
  return out;
}

/** An active iNaturalist species whose name is exactly `sciName`, for items with no P3151. */
export async function inatTaxonByName(sciName: string): Promise<number | null> {
  const params = new URLSearchParams({ q: sciName, rank: "species", is_active: "true" });
  const data = await getJson<{ results: InatTaxon[] }>(
    `https://api.inaturalist.org/v1/taxa?${params}`,
  );
  const hit = data.results.find((t) => t.name.toLowerCase() === sciName.toLowerCase());
  return hit?.id ?? null;
}

// ---------------------------------------------------------------- files

/** Download one image to `dest`. Refuses anything that isn't a JPEG. */
export async function download(url: string, dest: string): Promise<number> {
  const res = await politeGet(url);
  const type = res.headers.get("content-type") ?? "";
  if (!/^image\/jpe?g/i.test(type)) throw new Error(`${url}: got ${type || "no type"}`);
  return Bun.write(dest, await res.arrayBuffer());
}
