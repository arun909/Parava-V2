/**
 * The shape of one step in the eBird refresh (docs/Parava — eBird data plan.md, "Feature
 * modules"). The registry (index.ts) lists them; the runner (runner.ts) builds them in order.
 */
import type { Db } from "../db/duck.ts";
import type { Paths } from "../db/paths.ts";

export interface FeatureCheck {
  id: string;
  ok: boolean;
  detail: string;
}

export interface FeatureContext {
  db: Db;
  paths: Paths;
  releaseId: string;
  log: (s: string) => void;
  /** Per-refresh memo, so steps can share work (e.g. the cube checks for cube and profile). */
  cache: Map<string, unknown>;
}

/** What a feature adds to each species bundle: taxon id → its result for ok and limited rows. */
export type PublishedResults = Map<string, unknown>;

export interface Feature {
  /** Registry name; also feature_status.feature and feature_run.feature. */
  name: string;
  /** model_version; bump it when the output would change. */
  version: string;
  /** Steps whose output this one reads; they come earlier in the registry. */
  dependsOn: string[];
  /**
   * 'species': writes a feature_status row for every active species (the completeness check
   * holds it to that). 'base': a shared input (cube, profile) with no per-species status.
   */
  level: "species" | "base";
  /** Thresholds and settings; hashed into feature_run.rules_hash, so a change reruns it. */
  rules: unknown;
  /** Tables holding this step's rows, keyed by release_id: row counts, pruning, the report. */
  tables: string[];
  /** Hash of what the step reads besides its dependencies (e.g. the loaded release). */
  fingerprint: (ctx: FeatureContext) => Promise<string>;
  /** Replace the release's rows; returns the rows written. */
  build: (ctx: FeatureContext) => Promise<number>;
  /** Sanity checks on the release's rows; any failure fails the refresh. */
  check: (ctx: FeatureContext) => Promise<FeatureCheck[]>;
  /** Results for the species bundles; species-level features only. */
  publish?: (ctx: FeatureContext) => Promise<PublishedResults>;
}
