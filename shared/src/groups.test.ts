import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { BIRD_GROUPS, groupOfFamily, OTHER_GROUP } from "./groups.ts";

describe("BIRD_GROUPS", () => {
  test("ids are unique and URL-safe", () => {
    const ids = BIRD_GROUPS.map((g) => g.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(id).toMatch(/^[a-z-]+$/);
    expect(ids).not.toContain(OTHER_GROUP.id);
  });

  test("no family is in two groups", () => {
    const all = BIRD_GROUPS.flatMap((g) => g.families);
    expect(new Set(all).size).toBe(all.length);
  });

  test("an unknown family falls into Other birds", () => {
    expect(groupOfFamily("Strigidae").id).toBe("owls");
    expect(groupOfFamily("Nonexistidae")).toBe(OTHER_GROUP);
  });

  // Runs only where the site data has been exported (bun run db:export-site).
  const index = join(import.meta.dir, "../../site/.data/species/index.json");
  test.skipIf(!existsSync(index))("every family on the India checklist has a group", () => {
    const species = JSON.parse(readFileSync(index, "utf8")) as { familySci: string }[];
    const unplaced = [...new Set(species.map((s) => s.familySci))].filter(
      (f) => groupOfFamily(f) === OTHER_GROUP,
    );
    expect(unplaced).toEqual([]);
  });
});
