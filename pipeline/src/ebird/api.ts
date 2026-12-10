/**
 * Minimal eBird API 2.0 client: one request at a time, at most one a second (eBird's guidance),
 * with a short retry on transient errors. Needs EBIRD_API_KEY (pipeline/.env).
 */
export const EBIRD_API = "https://api.ebird.org/v2";

export function ebirdKey(): string {
  const key = process.env.EBIRD_API_KEY;
  if (!key) {
    console.error("EBIRD_API_KEY is not set. Run with: bun --env-file=pipeline/.env ...");
    process.exit(2);
  }
  return key;
}

export function ebirdClient(key: string, minGapMs = 1000) {
  let last = 0;
  return async function get(path: string): Promise<string> {
    const wait = last + minGapMs - Date.now();
    if (wait > 0) await Bun.sleep(wait);
    for (let attempt = 1; ; attempt++) {
      last = Date.now();
      const res = await fetch(`${EBIRD_API}/${path}`, { headers: { "X-eBirdApiToken": key } });
      if (res.ok) return res.text();
      if (attempt >= 3 || res.status === 403 || res.status === 400) {
        throw new Error(`${path}: HTTP ${res.status}`);
      }
      await Bun.sleep(3000 * attempt);
    }
  };
}
