/**
 * Data for the greyscale species-page wireframe (/wireframe/species/…).
 *
 * Real data comes from the exported database and the recent-sightings files. Anything the
 * pipeline doesn't produce yet (local names, seasonality, place status) is SAMPLE content,
 * defined here and labelled as such on the page. Delete this file with the wireframe.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { type RecentFile, unpackRecent } from "@parava/shared";

export interface LocalName {
  lang: string; // BCP 47, for :lang() line height
  language: string;
  name: string;
}

export interface WireframeSample {
  /** The place the page is read against (a birder's saved place). */
  place: { code: string; name: string };
  /** Status in that place, in Almanac's five-status vocabulary. */
  placeStatus: Status;
  /** Sample local names (unverified); empty to show the "no local name yet" state. */
  localNames: LocalName[];
  /** Twelve monthly values (Jan–Dec), 0–1, interpolated to 48 weeks. Illustrative only. */
  months: number[];
}

export type Status = "resident" | "winter" | "summer" | "passage" | "vagrant";

export const STATUS: Record<Status, { label: string; glyph: string }> = {
  resident: { label: "Resident", glyph: "●" },
  winter: { label: "Winter visitor", glyph: "▼" },
  summer: { label: "Summer visitor", glyph: "▲" },
  passage: { label: "Passage migrant", glyph: "◆" },
  vagrant: { label: "Vagrant", glyph: "✱" },
};

export const SAMPLES: Record<string, WireframeSample> = {
  indpit1: {
    place: { code: "IN-KL", name: "Kerala" },
    placeStatus: "winter",
    localNames: [
      { lang: "ml", language: "Malayalam", name: "കാവി" },
      { lang: "hi", language: "Hindi", name: "नवरंग" },
      { lang: "ta", language: "Tamil", name: "ஆறுமணிக் குருவி" },
    ],
    months: [0.55, 0.5, 0.4, 0.2, 0.02, 0, 0, 0, 0.05, 0.35, 0.6, 0.6],
  },
  bahgoo: {
    place: { code: "IN-RJ", name: "Rajasthan" },
    placeStatus: "winter",
    localNames: [{ lang: "hi", language: "Hindi", name: "राजहंस" }],
    months: [0.7, 0.6, 0.3, 0.05, 0, 0, 0, 0, 0, 0.15, 0.5, 0.7],
  },
  asikoe2: {
    place: { code: "IN-TN", name: "Tamil Nadu" },
    placeStatus: "resident",
    localNames: [
      { lang: "ta", language: "Tamil", name: "குயில்" },
      { lang: "hi", language: "Hindi", name: "कोयल" },
      { lang: "bn", language: "Bengali", name: "কোকিল" },
      { lang: "ml", language: "Malayalam", name: "കുയിൽ" },
    ],
    months: [0.35, 0.4, 0.55, 0.7, 0.7, 0.6, 0.45, 0.35, 0.3, 0.3, 0.3, 0.3],
  },
  amufal1: {
    place: { code: "IN-NL", name: "Nagaland" },
    placeStatus: "passage",
    localNames: [],
    months: [0, 0, 0, 0, 0, 0, 0, 0, 0.05, 0.5, 0.4, 0],
  },
};

export const WIREFRAME_SLUGS = Object.keys(SAMPLES);

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const ORD = ["1st", "2nd", "3rd", "4th"];

/** Forty-eight "weeks" (four per month, as eBird does), linearly interpolated from months. */
export function weeksFrom(months: number[]): number[] {
  return Array.from({ length: 48 }, (_, w) => {
    const t = (w + 0.5) / 4 - 0.5; // position in months, centred on each month
    const i = Math.floor(t);
    const f = t - i;
    const a = months[(i + 12) % 12] ?? 0;
    const b = months[(i + 13) % 12] ?? 0;
    return Math.max(0, a + (b - a) * f);
  });
}

/** eBird-style week index (0–47) of a date. */
export function weekOf(d: Date): number {
  const days = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
  return d.getMonth() * 4 + Math.min(3, Math.floor(((d.getDate() - 1) / days) * 4));
}

export const weekLabel = (w: number): string =>
  `${ORD[w % 4]} week of ${MONTHS[Math.floor(w / 4)]}`;
export const weekShort = (w: number): string => `${ORD[w % 4]} wk ${MONTHS[Math.floor(w / 4)]}`;

const ON = 0.1;
/** First week the bird is usually present after an absence, and the last before it leaves. */
export function arrivalDeparture(weeks: number[]): { arrive: number; leave: number } | null {
  if (weeks.every((v) => v >= ON) || weeks.every((v) => v < ON)) return null;
  let arrive = -1;
  let leave = -1;
  for (let w = 0; w < 48; w++) {
    const prev = weeks[(w + 47) % 48] ?? 0;
    const cur = weeks[w] ?? 0;
    if (prev < ON && cur >= ON) arrive = w;
    if (prev >= ON && cur < ON) leave = (w + 47) % 48;
  }
  return arrive < 0 || leave < 0 ? null : { arrive, leave };
}

export const isThin = (v: number): boolean => v > 0 && v < 0.08;

export function likelihood(v: number): string {
  if (v >= 0.4) return "Likely";
  if (v >= 0.15) return "Possible";
  if (v > 0) return "Unlikely";
  return "Not expected";
}

export interface RecentByState {
  state: string;
  nReports: number;
  nPlaces: number;
  lastAt: string;
  places: string[]; // named places, most recent first
}

/** Real eBird reports of one species in the recent window, grouped by state. */
export function recentFor(code: string): { fetchedAt: string | null; states: RecentByState[] } {
  const dir = join(process.cwd(), "public", "data", "recent");
  if (!existsSync(dir)) return { fetchedAt: null, states: [] };
  let fetchedAt: string | null = null;
  const states: RecentByState[] = [];
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".json"))) {
    const file = JSON.parse(readFileSync(join(dir, f), "utf8")) as RecentFile & {
      region: string;
      fetchedAt: string;
    };
    if (!file.region.includes("-")) continue; // the all-India file repeats the state files
    fetchedAt ??= file.fetchedAt;
    const rows = unpackRecent(file)
      .filter((s) => s.code === code)
      .sort((a, b) => b.at.localeCompare(a.at));
    if (rows.length === 0) continue;
    const places = [...new Set(rows.map((r) => r.locName).filter((n): n is string => !!n))];
    states.push({
      state: file.region,
      nReports: rows.length,
      nPlaces: new Set(rows.map((r) => r.locId)).size,
      lastAt: rows[0]?.at ?? "",
      places: places.slice(0, 3),
    });
  }
  states.sort((a, b) => b.nReports - a.nReports);
  return { fetchedAt, states };
}

export function stateNames(): Record<string, string> {
  const file = join(process.cwd(), ".data", "places", "index.json");
  if (!existsSync(file)) return {};
  const idx = JSON.parse(readFileSync(file, "utf8")) as {
    states: { code: string; name: string }[];
  };
  return Object.fromEntries(idx.states.map((s) => [s.code, s.name]));
}

/** '2026-11-22 07:07' → '22 Nov' */
export function shortDate(at: string): string {
  const [, m, d] = at.slice(0, 10).split("-");
  return `${Number(d)} ${MONTHS[Number(m) - 1]}`;
}
