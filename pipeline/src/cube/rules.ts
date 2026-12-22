/**
 * Rules for the L2 cube (effort_cube, detect_cube) and species_profile. See
 * docs/Parava — eBird data plan.md, "L2: cube". Bump a version when its output would change:
 * the input fingerprint in feature_run carries it, so later steps know to rebuild.
 */
import { EBD_ERAS, EBD_NOT_BREEDING_CODES, EBD_TIERS } from "@parava/shared";

export const CUBE_VERSION = "cube-1";
export const PROFILE_VERSION = "profile-1";

/** Everything the cube's output depends on besides the data, for the fingerprint. */
export const CUBE_RULES = {
  notBreeding: EBD_NOT_BREEDING_CODES,
  /** Copies of one shared outing: the place and date of the lowest list id. */
  sharedCopy: "lowest-list-id",
} as const;

export const PROFILE_RULES = {
  tiers: EBD_TIERS,
  fromYear: EBD_ERAS[0]?.from ?? 2000,
  /** species_india_status holds a release per source: movement is read from SoIB's current one. */
  movementSource: "soib",
} as const;

/**
 * DuckDB limits: the cube reads 85M observations, so keep well inside a 30 GB machine and
 * spill to disk. PARAVA_DUCKDB_MEMORY overrides it.
 */
export const MEMORY_LIMIT = process.env.PARAVA_DUCKDB_MEMORY ?? "13GB";

/** SQL: the centre latitude and longitude of a 25 km cell key ('g25_<lat>_<lon>', cell.ts). */
export const cellLatSql = (cell: string): string =>
  `(CAST(split_part(${cell}, '_', 2) AS INTEGER) * 0.25 - 90 + 0.125)`;
export const cellLonSql = (cell: string): string =>
  `(CAST(split_part(${cell}, '_', 3) AS INTEGER) * 0.25 - 180 + 0.125)`;

/** SQL: the state of a scope code ('IN-KL-TV' or 'IN-KL' gives 'IN-KL'). */
export const stateOfScopeSql = (scope: string): string =>
  `regexp_extract(${scope}, '^[A-Z]+-[A-Z0-9]+')`;
