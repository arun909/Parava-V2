/**
 * The eBird refresh (docs/Parava — eBird data plan.md, "Commands"): builds the registered steps
 * for one release in order, skips those whose inputs haven't changed, runs every check, and
 * keeps only the current and previous release in L2 and L3. cli.ts wraps it as ebd:refresh.
 *
 * Skip if unchanged: a step reruns only when its version, its rules hash or its input
 * fingerprint differs from its last build for the release. The input fingerprint covers what the
 * step reads itself (its fingerprint function) and its dependencies' fingerprints, so a cube
 * rebuild reruns everything after it.
 */
import { createHash } from "node:crypto";
import { RESULT_STATUSES } from "@parava/shared";
import { type Db, lit } from "../db/duck.ts";
import type { Paths } from "../db/paths.ts";
import type { Feature, FeatureCheck, FeatureContext } from "./feature.ts";
import { FEATURES, ordered, withDependencies } from "./index.ts";

const sha = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 16);

/** JSON with object keys sorted, so the same rules always hash the same. */
export function stableJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableJson).join(",")}]`;
  if (v && typeof v === "object")
    return `{${Object.keys(v)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableJson((v as Record<string, unknown>)[k])}`)
      .join(",")}}`;
  return JSON.stringify(v ?? null);
}

export const rulesHash = (f: Feature): string => sha(stableJson(f.rules));

/** The step's own fingerprint combined with its dependencies' (by name). */
export const inputFingerprint = (own: string, deps: Record<string, string>): string =>
  sha(stableJson({ own, deps }));

/** A step's last build for a release: its last feature_run row that isn't a skip. */
export interface LastBuild {
  version: string;
  rules_hash: string | null;
  input_fingerprint: string | null;
  status: string;
  n_rows: number | null;
}

export interface Wanted {
  version: string;
  rulesHash: string;
  fingerprint: string;
}

/** What a dependent step sees of a dependency: its version, rules and inputs together. */
export const identity = (w: Wanted): string =>
  sha(stableJson({ v: w.version, r: w.rulesHash, f: w.fingerprint }));

/** Whether a step must be rebuilt, and why. */
export function decide(
  last: LastBuild | undefined,
  want: Wanted,
  force = false,
): { build: boolean; why: string } {
  if (force) return { build: true, why: "forced" };
  if (!last) return { build: true, why: "never built for this release" };
  if (last.status !== "ok") return { build: true, why: `last build ${last.status}` };
  if (last.version !== want.version)
    return { build: true, why: `version ${last.version} -> ${want.version}` };
  if (last.rules_hash !== want.rulesHash) return { build: true, why: "rules changed" };
  if (last.input_fingerprint !== want.fingerprint) return { build: true, why: "inputs changed" };
  return { build: false, why: "unchanged" };
}

export async function lastBuild(
  db: Db,
  feature: string,
  releaseId: string,
): Promise<LastBuild | undefined> {
  const [r] = await db.rows<{
    version: string;
    rules_hash: string | null;
    input_fingerprint: string | null;
    status: string;
    n_rows: number | string | null;
  }>(`
    SELECT version, rules_hash, input_fingerprint, status, n_rows FROM feature_run
    WHERE feature = ${lit(feature)} AND release_id = ${lit(releaseId)} AND status <> 'skipped'
    ORDER BY started_at DESC LIMIT 1`);
  return r ? { ...r, n_rows: r.n_rows === null ? null : Number(r.n_rows) } : undefined;
}

export interface StepResult {
  feature: string;
  version: string;
  action: "built" | "skipped" | "reused" | "failed";
  why: string;
  rows: number | null;
  seconds: number;
}

export interface LabelledCheck extends FeatureCheck {
  feature: string;
}

export interface RefreshOptions {
  features?: readonly Feature[];
  /** Build only this step (and check it), reusing its dependencies' last builds. */
  only?: string | undefined;
  /** Rebuild even when unchanged. */
  force?: boolean | undefined;
  log?: (s: string) => void;
  /** Seed for the per-refresh memo (tests stage their own species and sensitive list). */
  cache?: Map<string, unknown>;
}

export interface RefreshResult {
  steps: StepResult[];
  checks: LabelledCheck[];
  ok: boolean;
}

/** Insert a feature_run row; returns its started_at as text, the row's key with the names. */
async function logRun(
  db: Db,
  f: Feature,
  releaseId: string,
  w: Wanted,
  status: string,
  nRows: number | null,
): Promise<string> {
  const finished = status === "running" ? "NULL" : "current_timestamp::TIMESTAMP";
  const [r] = await db.rows<{ s: string }>(`
    INSERT INTO feature_run (feature, version, release_id, input_fingerprint, rules_hash, n_rows,
      started_at, finished_at, status)
    VALUES (${lit(f.name)}, ${lit(w.version)}, ${lit(releaseId)}, ${lit(w.fingerprint)},
      ${lit(w.rulesHash)}, ${nRows ?? "NULL"}, current_timestamp::TIMESTAMP, ${finished}, ${lit(status)})
    RETURNING CAST(started_at AS TEXT) AS s`);
  return r?.s ?? "";
}

async function finishRun(
  db: Db,
  f: Feature,
  releaseId: string,
  started: string,
  status: string,
  nRows: number | null,
): Promise<void> {
  await db.run(`
    UPDATE feature_run SET status = ${lit(status)}, n_rows = ${nRows ?? "NULL"},
      finished_at = current_timestamp::TIMESTAMP
    WHERE feature = ${lit(f.name)} AND release_id = ${lit(releaseId)}
      AND started_at = TIMESTAMP ${lit(started)}`);
}

/**
 * Build the steps for one release and check them. A step that throws stops the refresh (its
 * feature_run row says 'failed'); the error is rethrown. Checks fail softly: ok is false.
 */
export async function refreshRelease(
  db: Db,
  paths: Paths,
  releaseId: string,
  o: RefreshOptions = {},
): Promise<RefreshResult> {
  const all = ordered(o.features ?? FEATURES);
  const log = o.log ?? (() => {});
  const ctx: FeatureContext = { db, paths, releaseId, log, cache: o.cache ?? new Map() };
  const plan = o.only ? withDependencies(all, o.only) : all;
  const fingerprints: Record<string, string> = {};
  const steps: StepResult[] = [];

  for (const f of plan) {
    const t0 = performance.now();
    const seconds = () => Math.round((performance.now() - t0) / 100) / 10;
    const last = await lastBuild(db, f.name, releaseId);
    if (o.only && f.name !== o.only) {
      // A dependency of --only: reuse its last build, which must be good
      if (last?.status !== "ok")
        throw new Error(
          `--only ${o.only} needs ${f.name} built for ${releaseId}; run a full ebd:refresh first`,
        );
      fingerprints[f.name] = identity({
        version: last.version,
        rulesHash: last.rules_hash ?? "",
        fingerprint: last.input_fingerprint ?? "",
      });
      steps.push({
        feature: f.name,
        version: last.version,
        action: "reused",
        why: "dependency of --only",
        rows: last.n_rows,
        seconds: seconds(),
      });
      continue;
    }
    const deps = Object.fromEntries(f.dependsOn.map((d) => [d, fingerprints[d] ?? ""]));
    const want: Wanted = {
      version: f.version,
      rulesHash: rulesHash(f),
      fingerprint: inputFingerprint(await f.fingerprint(ctx), deps),
    };
    fingerprints[f.name] = identity(want);
    const d = decide(last, want, o.force);
    if (!d.build) {
      await logRun(db, f, releaseId, want, "skipped", last?.n_rows ?? null);
      log(`  ${f.name} ${f.version}: skipped (${d.why})`);
      steps.push({
        feature: f.name,
        version: f.version,
        action: "skipped",
        why: d.why,
        rows: last?.n_rows ?? null,
        seconds: seconds(),
      });
      continue;
    }
    log(`  ${f.name} ${f.version}: building (${d.why})`);
    const started = await logRun(db, f, releaseId, want, "running", null);
    let rows: number;
    try {
      rows = await f.build(ctx);
    } catch (e) {
      await finishRun(db, f, releaseId, started, "failed", null);
      steps.push({
        feature: f.name,
        version: f.version,
        action: "failed",
        why: (e as Error).message,
        rows: null,
        seconds: seconds(),
      });
      throw e;
    }
    await finishRun(db, f, releaseId, started, "ok", rows);
    log(`  ${f.name}: ${rows} rows [${seconds()} s]`);
    steps.push({
      feature: f.name,
      version: f.version,
      action: "built",
      why: d.why,
      rows,
      seconds: seconds(),
    });
  }

  log("  checking");
  const checks: LabelledCheck[] = [];
  for (const f of plan) for (const c of await f.check(ctx)) checks.push({ feature: f.name, ...c });
  for (const c of await completeness(db, releaseId, all)) checks.push({ feature: "runner", ...c });
  for (const c of await resultRows(db, releaseId, all)) checks.push({ feature: "runner", ...c });
  return { steps, checks, ok: checks.every((c) => c.ok) };
}

/**
 * Steps whose last build for the release isn't good and current: failed, never built, or
 * stale against their version, rules or inputs (dependencies included). ebd:publish refuses
 * while this is non-empty, so an --only run that failed or left later steps stale can't ship.
 */
export async function pendingBuilds(
  ctx: FeatureContext,
  features: readonly Feature[] = FEATURES,
): Promise<{ feature: string; why: string }[]> {
  const fingerprints: Record<string, string> = {};
  const out: { feature: string; why: string }[] = [];
  for (const f of ordered(features)) {
    const deps = Object.fromEntries(f.dependsOn.map((d) => [d, fingerprints[d] ?? ""]));
    const want: Wanted = {
      version: f.version,
      rulesHash: rulesHash(f),
      fingerprint: inputFingerprint(await f.fingerprint(ctx), deps),
    };
    fingerprints[f.name] = identity(want);
    const d = decide(await lastBuild(ctx.db, f.name, ctx.releaseId), want);
    if (d.build) out.push({ feature: f.name, why: d.why });
  }
  return out;
}

const speciesLevel = (features: readonly Feature[]) =>
  features.filter((f) => f.level === "species");

/**
 * Every species in species_profile has a feature_status row for every species-level feature,
 * at the feature's current version, and feature_status has no species outside the profile.
 */
export async function completeness(
  db: Db,
  releaseId: string,
  features: readonly Feature[],
): Promise<FeatureCheck[]> {
  const rel = lit(releaseId);
  const sp = speciesLevel(features);
  const active = await db.count(`SELECT count(*) FROM species_profile WHERE release_id = ${rel}`);
  const out: FeatureCheck[] = [
    {
      id: "profile.present",
      ok: active > 0,
      detail: `${active} species in species_profile; ${sp.length} species-level features registered`,
    },
  ];
  for (const f of sp) {
    const r = (
      await db.rows<{ missing: number; extra: number; stale: number }>(`
        SELECT
          (SELECT count(*) FROM species_profile p WHERE p.release_id = ${rel} AND NOT EXISTS (
             SELECT 1 FROM feature_status s WHERE s.release_id = ${rel}
               AND s.feature = ${lit(f.name)} AND s.taxon_id = p.taxon_id))::INTEGER AS missing,
          (SELECT count(*) FROM feature_status s WHERE s.release_id = ${rel}
             AND s.feature = ${lit(f.name)} AND NOT EXISTS (
               SELECT 1 FROM species_profile p WHERE p.release_id = ${rel}
                 AND p.taxon_id = s.taxon_id))::INTEGER AS extra,
          (SELECT count(*) FROM feature_status s WHERE s.release_id = ${rel}
             AND s.feature = ${lit(f.name)} AND s.model_version <> ${lit(f.version)})::INTEGER AS stale`)
    )[0] ?? { missing: 0, extra: 0, stale: 0 };
    out.push({
      id: `${f.name}.status-complete`,
      ok: r.missing === 0 && r.extra === 0 && r.stale === 0,
      detail: `${r.missing} species without a status, ${r.extra} not in the profile, ${r.stale} at an old version`,
    });
  }
  return out;
}

/**
 * Feature tables hold only 'ok' and 'limited' rows, and only for species whose feature_status
 * says so. Tables without a status or taxon_id column skip that part.
 */
export async function resultRows(
  db: Db,
  releaseId: string,
  features: readonly Feature[],
): Promise<FeatureCheck[]> {
  const rel = lit(releaseId);
  const keep = RESULT_STATUSES.map(lit).join(", ");
  const out: FeatureCheck[] = [];
  for (const f of speciesLevel(features)) {
    for (const t of f.tables) {
      const cols = new Set(
        (
          await db.rows<{ c: string }>(
            `SELECT column_name AS c FROM information_schema.columns WHERE table_name = ${lit(t)}`,
          )
        ).map((r) => r.c),
      );
      if (cols.has("status")) {
        const bad = await db.count(
          `SELECT count(*) FROM ${t} WHERE release_id = ${rel} AND status NOT IN (${keep})`,
        );
        out.push({
          id: `${f.name}.${t}.ok-or-limited`,
          ok: bad === 0,
          detail: `${bad} rows with another status`,
        });
      }
      if (cols.has("taxon_id")) {
        const orphan = await db.count(`
          SELECT count(*) FROM ${t} r WHERE r.release_id = ${rel} AND NOT EXISTS (
            SELECT 1 FROM feature_status s WHERE s.release_id = ${rel} AND s.feature = ${lit(f.name)}
              AND s.taxon_id = r.taxon_id AND s.status IN (${keep}))`);
        out.push({
          id: `${f.name}.${t}.status-agrees`,
          ok: orphan === 0,
          detail: `${orphan} rows for species whose status isn't ok or limited`,
        });
      }
    }
  }
  return out;
}

/**
 * The release to compare with: another one still in species_profile, the most recently loaded
 * first (a release whose load record is gone comes last).
 */
export async function previousRelease(db: Db, releaseId: string): Promise<string | null> {
  const [r] = await db.rows<{ release_id: string }>(`
    SELECT p.release_id FROM (SELECT DISTINCT release_id FROM species_profile) p
    LEFT JOIN source_load l ON l.release_id = p.release_id
    WHERE p.release_id <> ${lit(releaseId)}
    ORDER BY l.loaded_at DESC NULLS LAST, p.release_id DESC LIMIT 1`);
  return r?.release_id ?? null;
}

/** The release the site has now (newest ebd_publish row), or null. */
export async function liveRelease(db: Db): Promise<string | null> {
  const [r] = await db.rows<{ release_id: string }>(
    "SELECT release_id FROM ebd_publish ORDER BY published_at DESC LIMIT 1",
  );
  return r?.release_id ?? null;
}

/**
 * Keep L2 and L3 rows for the current release and one other (the live one if it differs, else
 * the previous), so a rollback needs no rebuild. Returns the releases removed.
 */
export async function pruneReleases(
  db: Db,
  releaseId: string,
  features: readonly Feature[],
  log: (s: string) => void = () => {},
): Promise<string[]> {
  const live = await liveRelease(db);
  const other = live && live !== releaseId ? live : await previousRelease(db, releaseId);
  const keep = new Set([releaseId, ...(other ? [other] : [])]);
  const tables = [...new Set([...features.flatMap((f) => f.tables), "feature_status"])];
  const removed = new Set<string>();
  for (const t of tables) {
    const rels = (await db.rows<{ r: string }>(`SELECT DISTINCT release_id AS r FROM ${t}`)).map(
      (x) => x.r,
    );
    const drop = rels.filter((r) => !keep.has(r));
    if (!drop.length) continue;
    await db.run(`DELETE FROM ${t} WHERE release_id IN (${drop.map(lit).join(", ")})`);
    for (const r of drop) removed.add(r);
    log(`  pruned ${t}: ${drop.join(", ")}`);
  }
  return [...removed];
}
