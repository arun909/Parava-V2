/**
 * Dev export of places, hotspots and recent sightings for the site.
 *
 *  - Build time (site/.data/places/): index.json and {state}.json, for the static place pages.
 *  - Run time (site/public/data/, a local stand-in for R2): what the map island fetches —
 *    places.json, species-names.json, hotspots/{state}.json, recent/{state}.json,
 *    recent/species/{code}.json and recent/notable.json.
 *
 * Recent sightings come from the latest complete eBird API fetch (src/ebird/fetch-recent.ts).
 * Called from export-site.ts; buildPlaces() is pure so it can be tested without a database.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import {
  type BBox,
  type DistrictSummary,
  type EbirdObs,
  fromEbird,
  type Hotspot,
  type HotspotsFile,
  mergeSightings,
  type PlacesIndex,
  packRecent,
  type RecentFile,
  type Sighting,
  type StateDetail,
  type StateSummary,
  stateOf,
} from "@parava/shared";
import { type Db, lit } from "./duck.ts";
import { defaultPaths, type Paths, sourcesDir } from "./paths.ts";

export interface RecentInput {
  fetchedAt: string;
  back: number;
  plain: Sighting[];
  notable: Sighting[];
}

export interface PlacesInput {
  states: { code: string; name: string }[];
  districts: { code: string; name: string; state: string }[];
  hotspots: Hotspot[];
  recent: RecentInput | null;
  /** eBird codes of species on our checklist; sightings of anything else are dropped. */
  knownSpecies: Set<string>;
  /** eBird's REPORT_AS: subspecies groups and forms → their species ('perfal9' → 'perfal'). */
  reportAs: Map<string, string>;
}

export interface PlacesOutput {
  index: PlacesIndex;
  details: StateDetail[];
  hotspotFiles: HotspotsFile[];
  recentByState: RecentFile[];
  recentBySpecies: { code: string; file: RecentFile }[];
  notable: RecentFile | null;
  /**
   * eBird codes dropped because they aren't species on our checklist: hybrids, escapes, and
   * species from a newer eBird taxonomy than ours.
   */
  unmatched: Map<string, number>;
  /** Sightings of a subspecies group or form, counted as their species. */
  rolledUp: number;
}

const TOP_HOTSPOTS = 15;
const MOST_REPORTED = 25;
const NOTABLE_ON_PAGE = 30;

function groupBy<T>(items: T[], key: (t: T) => string): Map<string, T[]> {
  const m = new Map<string, T[]>();
  for (const it of items) {
    const k = key(it);
    const list = m.get(k);
    if (list) list.push(it);
    else m.set(k, [it]);
  }
  return m;
}

function bboxOf(points: { lat: number; lon: number }[]): BBox | null {
  if (!points.length) return null;
  let [w, s, e, n] = [180, 90, -180, -90];
  for (const p of points) {
    w = Math.min(w, p.lon);
    e = Math.max(e, p.lon);
    s = Math.min(s, p.lat);
    n = Math.max(n, p.lat);
  }
  const r = (x: number) => Math.round(x * 1000) / 1000;
  return [r(w), r(s), r(e), r(n)];
}

export function buildPlaces(input: PlacesInput): PlacesOutput {
  const unmatched = new Map<string, number>();
  let rolledUp = 0;
  /** The sighting under a checklist species code, or null if it isn't one. */
  const toSpecies = (s: Sighting): Sighting | null => {
    if (input.knownSpecies.has(s.code)) return s;
    const parent = input.reportAs.get(s.code);
    if (parent && input.knownSpecies.has(parent)) {
      rolledUp++;
      return { ...s, code: parent };
    }
    unmatched.set(s.code, (unmatched.get(s.code) ?? 0) + 1);
    return null;
  };
  const species = (list: Sighting[]) =>
    list.map(toSpecies).filter((s): s is Sighting => s !== null);
  const recent = input.recent;
  const plain = recent ? species(recent.plain) : [];
  const notableOnly = recent ? species(recent.notable) : [];
  const all = mergeSightings(plain, notableOnly);
  const fetchedAt = recent?.fetchedAt ?? "";
  const back = recent?.back ?? 0;

  const sightingsByState = groupBy(all, (s) => stateOf(s.district));
  const hotspotsByState = groupBy(input.hotspots, (h) => stateOf(h.district));
  const districtsByState = groupBy(input.districts, (d) => d.state);
  const hotspotsPerDistrict = new Map<string, number>();
  for (const h of input.hotspots) {
    hotspotsPerDistrict.set(h.district, (hotspotsPerDistrict.get(h.district) ?? 0) + 1);
  }

  const districts: DistrictSummary[] = input.districts.map((d) => ({
    code: d.code,
    name: d.name,
    state: d.state,
    nHotspots: hotspotsPerDistrict.get(d.code) ?? 0,
  }));

  const states: StateSummary[] = [];
  const details: StateDetail[] = [];
  const hotspotFiles: HotspotsFile[] = [];
  const recentByState: RecentFile[] = [];

  for (const st of [...input.states].sort((a, b) => a.name.localeCompare(b.name))) {
    const hs = [...(hotspotsByState.get(st.code) ?? [])].sort(
      (a, b) => b.nSpecies - a.nSpecies || b.nLists - a.nLists,
    );
    const sightings = sightingsByState.get(st.code) ?? [];
    const summary: StateSummary = {
      code: st.code,
      name: st.name,
      nDistricts: districtsByState.get(st.code)?.length ?? 0,
      nHotspots: hs.length,
      bbox: bboxOf(hs.length ? hs : sightings),
      nRecentSpecies: new Set(sightings.map((s) => s.code)).size,
      nRecent: sightings.length,
    };
    states.push(summary);

    // Species seen at the most distinct places: a fair "what's about" ranking for this data,
    // since eBird returns only the latest report per species per district
    const locsBySpecies = new Map<string, { locs: Set<string>; lastAt: string }>();
    for (const s of sightings) {
      const e = locsBySpecies.get(s.code) ?? { locs: new Set(), lastAt: s.at };
      e.locs.add(s.locId);
      if (s.at > e.lastAt) e.lastAt = s.at;
      locsBySpecies.set(s.code, e);
    }
    const mostReported = [...locsBySpecies]
      .map(([code, e]) => ({ code, nLocs: e.locs.size, lastAt: e.lastAt }))
      .sort((a, b) => b.nLocs - a.nLocs || (a.lastAt < b.lastAt ? 1 : -1))
      .slice(0, MOST_REPORTED);

    details.push({
      state: summary,
      districts: districts
        .filter((d) => d.state === st.code)
        .sort((a, b) => a.name.localeCompare(b.name)),
      topHotspots: hs.slice(0, TOP_HOTSPOTS),
      notable: sightings.filter((s) => s.notable).slice(0, NOTABLE_ON_PAGE),
      mostReported,
    });
    hotspotFiles.push({
      state: st.code,
      hotspots: hs.map((h) => [h.id, h.name, h.lat, h.lon, h.district, h.nSpecies, h.nLists]),
    });
    if (recent) recentByState.push(packRecent(st.code, fetchedAt, back, sightings));
  }

  const recentBySpecies = recent
    ? [...groupBy(all, (s) => s.code)].map(([code, list]) => ({
        code,
        file: packRecent("IN", fetchedAt, back, list),
      }))
    : [];

  return {
    index: {
      states,
      districts,
      recentFetchedAt: recent?.fetchedAt ?? null,
      recentBack: recent?.back ?? null,
    },
    details,
    hotspotFiles,
    recentByState,
    recentBySpecies,
    notable: recent
      ? packRecent(
          "IN",
          fetchedAt,
          14,
          all.filter((s) => s.notable),
        )
      : null,
    unmatched,
    rolledUp,
  };
}

/** The latest eBird recent-sightings fetch that finished (has meta.json), parsed; or null. */
export function readLatestRecent(paths: Paths): RecentInput | null {
  const root = join(sourcesDir(paths), "ebird-recent");
  if (!existsSync(root)) return null;
  const day = readdirSync(root)
    .sort()
    .reverse()
    .find((d) => existsSync(join(root, d, "meta.json")));
  if (!day) return null;
  const dir = join(root, day);
  const meta = JSON.parse(readFileSync(join(dir, "meta.json"), "utf8")) as {
    fetchedAt: string;
    back: number;
  };
  const plain: Sighting[] = [];
  for (const f of readdirSync(join(dir, "districts"))) {
    const district = f.replace(/\.json$/, "");
    const list = JSON.parse(readFileSync(join(dir, "districts", f), "utf8")) as EbirdObs[];
    for (const o of list) plain.push(fromEbird(o, district));
  }
  const notableRaw = JSON.parse(readFileSync(join(dir, "notable.json"), "utf8")) as EbirdObs[];
  const notable = notableRaw.map((o) =>
    fromEbird(o, o.subnational2Code ?? o.subnational1Code ?? "IN", true),
  );
  return { fetchedAt: meta.fetchedAt, back: meta.back, plain, notable };
}

export async function readPlacesInput(
  base: Db,
  derived: Db,
  recent: RecentInput | null,
): Promise<PlacesInput> {
  const states = (
    await base.rows(
      "SELECT scope_code AS code, name_en AS name FROM scope WHERE kind = 'state' ORDER BY 1",
    )
  ).map((r) => ({ code: String(r.code), name: String(r.name) }));
  const districts = (
    await base.rows(`SELECT scope_code AS code, name_en AS name, parent_code AS state
                     FROM scope WHERE kind = 'district' ORDER BY 1`)
  ).map((r) => ({ code: String(r.code), name: String(r.name), state: String(r.state) }));
  const hotspots = (
    await derived.rows(`SELECT site_id, name, lat, lon, scope_code,
                          coalesce(n_species_all_time, 0) AS n_species,
                          coalesce(n_checklists_all_time, 0) AS n_lists
                        FROM site WHERE lat IS NOT NULL AND lon IS NOT NULL AND scope_code IS NOT NULL`)
  ).map(
    (r): Hotspot => ({
      id: String(r.site_id),
      name: String(r.name),
      lat: Number(r.lat),
      lon: Number(r.lon),
      district: String(r.scope_code),
      nSpecies: Number(r.n_species),
      nLists: Number(r.n_lists),
    }),
  );
  const knownSpecies = new Set(
    (await base.rows("SELECT external_id FROM taxon_xref WHERE system = 'ebird'")).map((r) =>
      String(r.external_id),
    ),
  );
  return { states, districts, hotspots, recent, knownSpecies, reportAs: await reportAsMap(base) };
}

/**
 * REPORT_AS from the taxonomy the eBird API currently uses (fetched by fetch-reference.ts), so
 * the codes match what the API returns. Empty if it hasn't been fetched.
 */
async function reportAsMap(db: Db): Promise<Map<string, string>> {
  const root = join(sourcesDir(defaultPaths()), "ebird-api");
  const day = existsSync(root) ? readdirSync(root).sort().at(-1) : undefined;
  const file = day ? join(root, day, "taxonomy.csv") : "";
  if (!file || !existsSync(file)) return new Map();
  const rows = await db.rows(`
    SELECT SPECIES_CODE AS code, REPORT_AS AS parent
    FROM read_csv(${lit(file)}, header = true, all_varchar = true)
    WHERE REPORT_AS IS NOT NULL AND REPORT_AS <> ''`);
  return new Map(rows.map((r) => [String(r.code), String(r.parent)]));
}

/** Size budgets (gzipped) from the plan; over-budget files are reported, not fatal, for now. */
const BUDGET = { recentState: 30_000, hotspots: 40_000, species: 15_000 };

export function writePlaces(
  out: PlacesOutput,
  buildDir: string,
  publicDir: string,
  speciesNames: Record<string, [string, string]>,
): string[] {
  const warnings: string[] = [];
  const write = (file: string, data: unknown, budget?: number) => {
    const body = JSON.stringify(data);
    writeFileSync(file, body);
    if (budget) {
      const gz = gzipSync(body).length;
      if (gz > budget) warnings.push(`${file}: ${(gz / 1000).toFixed(1)} KB gz > ${budget / 1000}`);
    }
  };

  const placesDir = join(buildDir, "places");
  rmSync(placesDir, { recursive: true, force: true });
  mkdirSync(placesDir, { recursive: true });
  write(join(placesDir, "index.json"), out.index);
  for (const d of out.details) write(join(placesDir, `${d.state.code}.json`), d);

  rmSync(publicDir, { recursive: true, force: true });
  for (const sub of ["hotspots", "recent/species"]) {
    mkdirSync(join(publicDir, sub), { recursive: true });
  }
  write(join(publicDir, "places.json"), out.index);
  write(join(publicDir, "species-names.json"), speciesNames);
  for (const h of out.hotspotFiles) {
    write(join(publicDir, "hotspots", `${h.state}.json`), h, BUDGET.hotspots);
  }
  for (const r of out.recentByState) {
    write(join(publicDir, "recent", `${r.region}.json`), r, BUDGET.recentState);
  }
  for (const { code, file } of out.recentBySpecies) {
    write(join(publicDir, "recent", "species", `${code}.json`), file, BUDGET.species);
  }
  if (out.notable) write(join(publicDir, "recent", "notable.json"), out.notable);
  return warnings;
}
