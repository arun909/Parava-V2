/**
 * eBird Status & Trends downloads (the API the ebirdst R package uses):
 *
 *   GET https://st-download.ebird.org/v1/list-obj/{version}/{species}?key=KEY  → JSON array of object keys
 *   GET https://st-download.ebird.org/v1/fetch?objKey={objectKey}&key=KEY       → the file
 *
 * The key (EBIRDST_KEY, from https://ebird.org/st/request; free for non-commercial use, valid
 * 6 months) goes in the query string, so URLs are never printed. Every file is saved under
 * the raw folder at its object key, so asking again reads from disk.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { USER_AGENT } from "../media/sources.ts";

const API = "https://st-download.ebird.org/v1";
/** The S&T data version the ebirdst package (release 2025) serves. */
export const ST_VERSION = 2023;
const GAP_MS = 300;
const TRIES = 3;

let lastAt = 0;

export class StClient {
  constructor(
    private key: string,
    /** Where files are kept, by object key. */
    private rawDir: string,
  ) {}

  private async get(url: string, what: string): Promise<Response | null> {
    for (let attempt = 1; ; attempt++) {
      const wait = lastAt + GAP_MS - Date.now();
      if (wait > 0) await Bun.sleep(wait);
      lastAt = Date.now();
      let problem: string;
      try {
        const res = await fetch(url, {
          headers: { "User-Agent": USER_AGENT },
          signal: AbortSignal.timeout(120_000),
        });
        if (res.ok) return res;
        if (res.status === 404) return null;
        if (res.status === 401 || res.status === 403) {
          throw new Error(
            `eBird Status & Trends refused the key (HTTP ${res.status}); keys last 6 months, request a new one at https://ebird.org/st/request`,
          );
        }
        problem = `HTTP ${res.status}`;
        if (res.status !== 429 && res.status < 500) attempt = TRIES;
      } catch (e) {
        if ((e as Error).message.includes("refused the key")) throw e;
        problem = (e as Error).message.replaceAll(this.key, "***");
      }
      if (attempt >= TRIES) throw new Error(`eBird Status & Trends: ${problem} for ${what}`);
      await Bun.sleep(3000 * attempt);
    }
  }

  /** The object keys S&T has for a species (empty when it has no model for it). Cached. */
  async list(species: string): Promise<string[]> {
    const file = join(this.rawDir, String(ST_VERSION), species, "_list.json");
    if (existsSync(file)) return JSON.parse(readFileSync(file, "utf8")) as string[];
    const res = await this.get(
      `${API}/list-obj/${ST_VERSION}/${encodeURIComponent(species)}?key=${encodeURIComponent(this.key)}`,
      `the file list of ${species}`,
    );
    const body = res ? ((await res.json()) as unknown) : [];
    // The API can return a related species' files (e.g. leafly2 for leafly): keep our own
    const keys = (Array.isArray(body) ? body : [])
      .filter((k): k is string => typeof k === "string")
      .filter((k) => k.includes(`/${species}/`) && !k.includes("web_download"));
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(keys));
    return keys;
  }

  /** The local path of an object, downloaded if it isn't on disk yet; null if S&T has none. */
  async fetch(objKey: string): Promise<string | null> {
    const file = join(this.rawDir, objKey);
    if (existsSync(file)) return file;
    const res = await this.get(
      `${API}/fetch?objKey=${encodeURIComponent(objKey)}&key=${encodeURIComponent(this.key)}`,
      objKey,
    );
    if (!res) return null;
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, new Uint8Array(await res.arrayBuffer()));
    return file;
  }
}
