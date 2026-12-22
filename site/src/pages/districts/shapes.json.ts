/**
 * /districts/shapes.json: every district's shape, name and number of birds, for the Districts
 * page's map. The shapes are the Survey of India's, from public/borders/areas/.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { MultiPolygonCoords } from "@parava/shared";
import { districtNames, ebdDistricts, indiaStates } from "../../lib/data";
import { coarse, type DistrictShape } from "../../lib/district-shapes";
import type { AreaFile } from "../../lib/ww-place";

export function GET() {
  const dir = join(process.cwd(), "public", "borders", "areas");
  const areas: Record<string, MultiPolygonCoords> = {};
  for (const f of existsSync(dir) ? readdirSync(dir) : []) {
    Object.assign(areas, (JSON.parse(readFileSync(join(dir, f), "utf8")) as AreaFile).districts);
  }
  const birds = new Map(ebdDistricts().map((d) => [d.code, d.nSpecies]));
  const states = indiaStates();
  const out: DistrictShape[] = [...districtNames()]
    .map(([code, name]) => ({
      code,
      name,
      state: states.find((s) => code.startsWith(`${s.code}-`))?.name ?? "",
      n: birds.get(code) ?? 0,
      area: areas[code] ? coarse(areas[code]) : null,
    }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.state.localeCompare(b.state));
  return new Response(JSON.stringify(out), { headers: { "Content-Type": "application/json" } });
}
