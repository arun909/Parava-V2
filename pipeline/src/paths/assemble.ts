/**
 * Turn one species' eBird Status & Trends files into the site's PathFile. Pure: the files'
 * text goes in, so it can be tested without the API.
 *
 *  - config.json: season dates, whether each passed review, quality 0-3, resident or not
 *  - weekly/{code}_centroids.csv: S&T's weekly centre of the population
 *  - regional_stats.csv: the share of the population in each country, by season (India's row)
 *  - the range outlines (gpkg.ts), already simplified
 */
import {
  type BBox,
  type PathFile,
  type PathIndiaShare,
  type PathRange,
  type PathSeason,
  type PathSeasonName,
  type PathWeek,
  pathTrust,
} from "@parava/shared";

const SEASONS: PathSeasonName[] = [
  "breeding",
  "nonbreeding",
  "prebreeding_migration",
  "postbreeding_migration",
  "resident",
];

/** S&T's config wraps single values in arrays (R's JSON); take the value. */
const one = (v: unknown): unknown => (Array.isArray(v) && v.length === 1 ? v[0] : v);
const mmdd = (date: unknown): string | null =>
  typeof date === "string" && /^\d{4}-\d{2}-\d{2}/.test(date) ? date.slice(5, 10) : null;

export interface StConfig {
  resident: boolean;
  seasons: PathSeason[];
}

export function parseConfig(text: string): StConfig {
  const c = JSON.parse(text) as Record<string, unknown>;
  const resident = one(c.summarize_as_resident) === true;
  const quality = (c.quality ?? {}) as Record<string, unknown>;
  const raw = Array.isArray(c.season_dates) ? (c.season_dates as Record<string, unknown>[]) : [];
  const seasons = raw.flatMap((s): PathSeason[] => {
    const season = one(s.season) as PathSeasonName;
    const start = mmdd(one(s.start_date));
    const end = mmdd(one(s.end_date));
    if (!SEASONS.includes(season) || !start || !end) return [];
    const q = one(s.quality) ?? one(quality[season]);
    return [
      {
        season,
        start,
        end,
        pass: one(s.pass) !== false,
        quality: typeof q === "number" ? q : null,
      },
    ];
  });
  return { resident, seasons };
}

/** One CSV line into fields, with double-quoted fields (which may hold commas). */
export function csvFields(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") {
      out.push(cur);
      cur = "";
    } else cur += ch;
  }
  out.push(cur);
  return out;
}

/** A CSV with a header row as records. */
export function parseCsv(text: string): Record<string, string>[] {
  const lines = text.split(/\r?\n/).filter((l) => l.trim() !== "");
  const head = csvFields(lines[0] ?? "");
  return lines.slice(1).map((l) => {
    const f = csvFields(l);
    return Object.fromEntries(head.map((h, i) => [h, f[i] ?? ""]));
  });
}

/** S&T's weekly centroids, in week order. */
export function parseCentroids(text: string): PathWeek[] {
  const round = (v: number) => Math.round(v * 100) / 100;
  return parseCsv(text)
    .flatMap((r): PathWeek[] => {
      const week = mmdd(r.date);
      const lon = Number(r.longitude);
      const lat = Number(r.latitude);
      return week && Number.isFinite(lon) && Number.isFinite(lat)
        ? [[week, round(lon), round(lat)]]
        : [];
    })
    .sort((a, b) => a[0].localeCompare(b[0]));
}

/** India's row of S&T's regional statistics, one entry per season. */
export function parseIndiaShare(text: string): PathIndiaShare[] {
  const num = (v: string | undefined) =>
    v === undefined || v === "" || v === "NA" ? null : Number(v);
  return parseCsv(text)
    .filter((r) => r.region_type === "country" && r.region_code === "IND")
    .flatMap((r): PathIndiaShare[] => {
      const share = num(r.total_pop_percent);
      if (
        share === null ||
        !Number.isFinite(share) ||
        !SEASONS.includes(r.season as PathSeasonName)
      )
        return [];
      return [
        {
          season: r.season as PathSeasonName,
          share,
          peak: mmdd(r.max_week),
          peakShare: num(r.max_week_percent_pop),
        },
      ];
    });
}

/** The weekly centres of one population, from raster.ts, with the weeks' dates. */
export interface Windowed {
  population: string;
  window: BBox;
  /** 'MM-DD' of each band, in band order. */
  dates: string[];
  centres: ({ lon: number; lat: number; share: number } | null)[];
}

export interface StFiles {
  code: string;
  version: number;
  config: string | null;
  centroids: string | null;
  regionalStats: string | null;
  ranges: PathRange[];
  /** Centres of the population in a window; when absent, S&T's world centroids are used. */
  windowed?: Windowed | null;
  built: string;
}

/** The weeks of a windowed population, skipping weeks with nothing in the window. */
export function windowedWeeks(w: Windowed): PathWeek[] {
  const round = (v: number) => Math.round(v * 100) / 100;
  return w.centres.flatMap((c, i): PathWeek[] => {
    const date = w.dates[i];
    return c && date ? [[date, round(c.lon), round(c.lat), round(c.share)]] : [];
  });
}

/** Band dates: band-dates.csv ('band,date'), or the 52 weeks from 4 January when absent. */
export function bandDates(text: string | null): string[] {
  const fromFile = text
    ? parseCsv(text)
        .map((r) => mmdd(r.date))
        .filter((d): d is string => d !== null)
    : [];
  if (fromFile.length) return fromFile;
  return Array.from({ length: 52 }, (_, i) =>
    new Date(Date.UTC(2023, 0, 4 + i * 7)).toISOString().slice(5, 10),
  );
}

/** Fewer weeks than this with birds in the window, and the window isn't used. */
export const MIN_WEEKS = 40;

export function assemblePath(f: StFiles): PathFile {
  const cfg = f.config ? parseConfig(f.config) : { resident: false, seasons: [] };
  const world = f.centroids ? parseCentroids(f.centroids) : [];
  // The window's population, unless it is missing from the window for much of the year (a
  // seabird, an East Asian bird that only straggles to India): then the window is wrong for
  // it, and S&T's centroid of the whole world population is used instead
  const inWindow = f.windowed ? windowedWeeks(f.windowed) : [];
  const windowed =
    inWindow.length >= MIN_WEEKS || world.length < MIN_WEEKS ? (f.windowed ?? null) : null;
  const weeks = windowed ? inWindow : world;
  const ranges = f.ranges.filter((r) => r.coords.length > 0);
  const base = { resident: cfg.resident, weeks, seasons: cfg.seasons, ranges };
  return {
    code: f.code,
    version: f.version,
    ...base,
    population: windowed?.population ?? null,
    window: windowed?.window ?? null,
    india: f.regionalStats ? parseIndiaShare(f.regionalStats) : [],
    trust: pathTrust(base),
    built: f.built,
  };
}
