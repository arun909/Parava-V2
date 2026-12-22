/**
 * Built "where and when" files (pipeline/.data/where-when/) and modelled ranges
 * (pipeline/.data/ranges/) live in the pipeline's data folder, so they survive db:export-site,
 * which clears site/public/data. These copy them into the site's public data.
 */
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { Paths } from "../db/paths.ts";

export const wherewhenDir = (p: Paths): string => join(p.dataDir, "where-when");
export const rangesDir = (p: Paths): string => join(p.dataDir, "ranges");

/** Copy a built folder to publicDir/<name>, replacing what was there; returns the file count. */
export function copyBuilt(from: string, publicDir: string, name: string): number {
  const to = join(publicDir, name);
  rmSync(to, { recursive: true, force: true });
  if (!existsSync(from)) return 0;
  mkdirSync(to, { recursive: true });
  cpSync(from, to, { recursive: true });
  return readdirSync(to).filter((f) => f.endsWith(".json") && f !== "index.json").length;
}

export const copyWhereWhen = (p: Paths, publicDir: string): number =>
  copyBuilt(wherewhenDir(p), publicDir, "where-when");
export const copyRanges = (p: Paths, publicDir: string): number =>
  copyBuilt(rangesDir(p), publicDir, "ranges");
