/**
 * Built paths live in the pipeline's data folder (pipeline/.data/paths/{code}.json), so they
 * survive db:export-site, which clears site/public/data. This writes their index and copies
 * them to the site's public data (paths/index.json, paths/{code}.json).
 */
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { NOT_MODELLED, type PathFile, type PathIndexEntry } from "@parava/shared";
import type { Paths } from "../db/paths.ts";

export const pathsDir = (p: Paths): string => join(p.dataDir, "paths");

/** Species S&T was asked for but has no model for (unmodelled.json in the paths folder). */
export const UNMODELLED_FILE = "unmodelled.json";

export function readUnmodelled(dir: string): string[] {
  const f = join(dir, UNMODELLED_FILE);
  return existsSync(f) ? (JSON.parse(readFileSync(f, "utf8")) as string[]) : [];
}

/**
 * Record which of the species asked for have no S&T model (and that the others now do), so
 * the site can say why a bird has no path. Keeps what earlier runs found for other species.
 */
export function writeUnmodelled(dir: string, asked: string[], missing: string[]): void {
  const set = new Set(readUnmodelled(dir));
  for (const c of asked) set.delete(c);
  for (const c of missing) set.add(c);
  writeFileSync(join(dir, UNMODELLED_FILE), JSON.stringify([...set].sort()));
}

/**
 * Rewrite index.json from the files in the folder, plus an entry (no file, model false) for
 * each species S&T has no model for; returns the entries.
 */
export function writePathIndex(dir: string): PathIndexEntry[] {
  if (!existsSync(dir)) return [];
  const built: PathIndexEntry[] = readdirSync(dir)
    .filter((f) => f.endsWith(".json") && f !== "index.json" && f !== UNMODELLED_FILE)
    .map((f) => JSON.parse(readFileSync(join(dir, f), "utf8")) as PathFile)
    .map((p) => ({ code: p.code, path: p.trust.ok, model: true, reason: p.trust.reason }));
  const have = new Set(built.map((e) => e.code));
  const index = [
    ...built,
    ...readUnmodelled(dir)
      .filter((c) => !have.has(c))
      .map((code) => ({ code, path: false, model: false, reason: NOT_MODELLED })),
  ].sort((a, b) => a.code.localeCompare(b.code));
  writeFileSync(join(dir, "index.json"), JSON.stringify(index));
  return index;
}

/** Copy the built paths into publicDir/paths (replacing what was there); returns how many. */
export function copyPaths(p: Paths, publicDir: string): number {
  const from = pathsDir(p);
  const to = join(publicDir, "paths");
  rmSync(to, { recursive: true, force: true });
  if (!existsSync(from)) return 0;
  const index = writePathIndex(from);
  mkdirSync(to, { recursive: true });
  cpSync(from, to, { recursive: true });
  return index.filter((e) => e.model).length;
}
