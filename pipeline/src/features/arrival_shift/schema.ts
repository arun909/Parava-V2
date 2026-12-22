/**
 * Apply schema.sql to a database that doesn't have it yet (arrival_shift without a season
 * column), for the run script and the tests before integration makes it a migration.
 */
import { readFileSync } from "node:fs";
import type { Db } from "../../db/duck.ts";

export async function applyArrivalShiftSchema(db: Db): Promise<boolean> {
  const has = await db.count(`SELECT count(*) FROM information_schema.columns
    WHERE table_name = 'arrival_shift' AND column_name = 'season'`);
  if (has) return false;
  await db.run(readFileSync(new URL("./schema.sql", import.meta.url), "utf8"));
  return true;
}
