/**
 * Rules for "this year vs normal". The thresholds live in shared/src/year_vs_normal.ts, since
 * the site explains them; this adds what only the pipeline needs.
 *
 * Integration: once shared/src/index.ts exports year_vs_normal.ts, import from "@parava/shared".
 */
import { YVN_INDIA, YVN_RULES } from "../../../../shared/src/year_vs_normal.ts";

export { YVN_INDIA, YVN_RULES };

/** model_version; bump it when the output would change. */
export const YVN_VERSION = "1";

/** Registry name: feature_status.feature and feature_run.feature. */
export const YVN_FEATURE = "year_vs_normal";

/** Hashed into feature_run.rules_hash. */
export const RULES = {
  ...YVN_RULES,
  /** Shares from rate-usable outings (effort_cube.n_rate, detect_cube.hits_rate). */
  share: "hits_rate / n_rate",
  /** Regions: India and states (districts are too thin week by week). */
  regions: "india+state",
  /** India's normal years: state shares weighted by this year's outings. */
  india: "state-weighted",
} as const;
