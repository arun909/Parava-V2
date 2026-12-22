/**
 * Apply schema.sql to a derived database that lacks it (tests and run.ts). Integration turns
 * schema.sql into a numbered migration; then this goes.
 */
import { readFileSync } from "node:fs";
import type { Db } from "../../db/duck.ts";

export async function applyYvnSchema(db: Db): Promise<boolean> {
  const has = await db.count(`SELECT count(*) FROM information_schema.columns
    WHERE table_name = 'year_vs_normal' AND column_name = 'label'`);
  if (has) return false;
  await db.run(readFileSync(new URL("./schema.sql", import.meta.url), "utf8"));
  return true;
}
