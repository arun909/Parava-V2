/**
 * Export migration routes (route_week in the derived database) for the map:
 * routes/index.json lists the species that have one, routes/{code}.json holds each route.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { BBox, PackedRoutePoint, RouteFile, RouteIndexEntry } from "@parava/shared";
import type { Db } from "./duck.ts";

type RouteRow = {
  taxon_id: string;
  population: string;
  week48: number;
  lon: number;
  lat: number;
  n_records: number;
  n_bins: number;
  release_id: string;
};

/** The window each species was built with, from content/flyways/routes.json. */
export type Windows = Map<string, BBox>;

export async function writeRoutes(
  base: Db,
  derived: Db,
  publicDir: string,
  windows: Windows,
): Promise<number> {
  const codeOf = new Map(
    (
      await base.rows<{ taxon_id: string; code: string }>(
        "SELECT taxon_id, external_id AS code FROM taxon_xref WHERE system = 'ebird'",
      )
    ).map((r) => [r.taxon_id, r.code]),
  );
  const rows = await derived.rows<RouteRow>(`
    SELECT taxon_id, population, week48, lon, lat, n_records, n_bins, release_id
    FROM route_week WHERE source = 'gbif-map' ORDER BY taxon_id, week48`);

  const files = new Map<string, RouteFile>();
  for (const r of rows) {
    const code = codeOf.get(r.taxon_id);
    if (!code) continue;
    let f = files.get(code);
    if (!f) {
      f = {
        code,
        population: r.population,
        window: windows.get(code) ?? [-180, -90, 180, 90],
        release: r.release_id,
        points: [],
      };
      files.set(code, f);
    }
    const month = Math.floor((Number(r.week48) - 1) / 4) + 1;
    const p: PackedRoutePoint = [
      month,
      Math.round(Number(r.lon) * 100) / 100,
      Math.round(Number(r.lat) * 100) / 100,
      Number(r.n_records),
      Number(r.n_bins),
    ];
    f.points.push(p);
  }

  const dir = join(publicDir, "routes");
  mkdirSync(dir, { recursive: true });
  const index: RouteIndexEntry[] = [];
  for (const f of files.values()) {
    writeFileSync(join(dir, `${f.code}.json`), JSON.stringify(f));
    index.push({ code: f.code, population: f.population });
  }
  writeFileSync(join(dir, "index.json"), JSON.stringify(index));
  return files.size;
}
