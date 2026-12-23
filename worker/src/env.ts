export interface Env {
  /** Operational database: recent sightings, subscriptions, sent alerts. Not bound yet (wrangler.jsonc). */
  DB?: D1Database;
  /** Exported files (`v/{run}/`, `live/`) served behind the CDN. Not bound yet (wrangler.jsonc). */
  FILES?: R2Bucket;
  EBIRD_API_KEY: string;
}
