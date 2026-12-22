/**
 * Words and shapes for "When" on the species page (islands/SpeciesWhen.svelte): the chance of
 * seeing a bird in a month, what it is doing now, and how it lives in India. Pure functions.
 */
import {
  type BinShare,
  type DmDistrictFile,
  migrantKind,
  type PhenologySeason,
} from "@parava/shared";
import { KIND_LABEL, monthRuns } from "./migration";
import { weekDates } from "./weeks";

/** A share of bird trips as odds, with the words before it: 0.02 → "Seen on", "1 in 50". */
export function oddsWords(share: number): [lead: string, odds: string] {
  if (share >= 0.95) return ["Seen on", "nearly all"];
  if (share >= 0.4) return ["Seen on", `${Math.round(share * 10)} in 10`];
  if (share < 0.001) return ["Fewer than", "1 in 1,000"];
  const n = 1 / share;
  // Past 20 the last digits mean nothing: 1 in 47 → 1 in 50, 1 in 134 → 1 in 130
  const step = n < 20 ? 1 : n < 100 ? 5 : n < 200 ? 10 : 50;
  return ["Seen on", `1 in ${(Math.round(n / step) * step).toLocaleString("en-IN")}`];
}

/** A best month is one whose share is at least this part of the top month's. */
const BEST = 0.75;
const top = (bins: BinShare[]) => Math.max(0, ...bins.map((b) => b.share ?? 0));

/** How a month compares with the bird's own best; null when it can't be told. */
export function monthWords(bins: BinShare[], month: number): string | null {
  const share = bins[month]?.share;
  const max = top(bins);
  if (share === null || share === undefined || max === 0) return null;
  if (share === 0) return "Not reported in this month";
  if (share >= BEST * max) return "One of its best months";
  return share >= 0.25 * max ? "A fair month for it" : "A poor month for it";
}

/** The months it is seen most: "Nov–Jan", or that there is little between them. */
export function bestMonths(bins: BinShare[]): string | null {
  const max = top(bins);
  if (max === 0) return null;
  const good = bins.map((b) => (b.share ?? 0) >= BEST * max);
  return good.filter(Boolean).length >= 10 ? "Much the same all year" : monthRuns(good);
}

const ahead = (from: number, to: number) => (to - from + 48) % 48;

/** What the bird is usually doing in a week: here until when, or back when. */
export function nowWords(seasons: PhenologySeason[], week: number): string {
  if (seasons.length === 0) return "Here all year";
  const here = seasons.find((s) => ahead(s.arriveWeek, week) <= ahead(s.arriveWeek, s.departWeek));
  if (here) return `In season now, usually until ${weekDates(here.departWeek)}`;
  const next = seasons.reduce((a, b) =>
    ahead(week, b.arriveWeek) < ahead(week, a.arriveWeek) ? b : a,
  );
  return `Out of season now, expected around ${weekDates(next.arriveWeek)}`;
}

/** How the bird lives in India, from the India Checklist's migratory status. */
export function movementWords(status: string | null): string {
  const kind = migrantKind(status);
  if (kind)
    return (
      KIND_LABEL[kind.kind] +
      (kind.note
        ? `. ${kind.note
            .toLowerCase()
            .replace(/india/g, "India")
            .replace(/^./, (c) => c.toUpperCase())}`
        : "")
    );
  if (!status || status.includes("uncertain")) return "Not known whether it migrates";
  if (status.includes("extirpated")) return "No longer comes to India";
  if (status.includes("altitudinal")) return "Moves up and down the hills with the seasons";
  if (status.includes("local-migrant")) return "Moves about locally";
  return "Resident: lives here all year";
}

/** Whether the bird stays put: a resident that doesn't move about as well. */
export const staysPut = (status: string | null): boolean => status === "resident";

/** One bird's year in a district; null when it isn't on the district's calendar. */
export function districtBins(
  file: DmDistrictFile,
  taxonId: string,
): { bins: BinShare[]; resident: boolean; limited: boolean[] } | null {
  const s = file.species.find((x) => x.taxonId === taxonId);
  if (!s) return null;
  return {
    bins: file.months.map((m, i) => {
      const lists = m.nLists ?? 0;
      const share = s.share[i] ?? null;
      // A counted month without a share is one eBird hides the bird in
      const status = share !== null ? "ok" : m.nLists === null ? "thin" : "hidden";
      return { lists, det: Math.round((share ?? 0) * lists), share, status };
    }),
    resident: s.local === "resident",
    limited: file.months.map((m) => m.limited),
  };
}

/**
 * A slice of the dial for a month (0-11, January at the top, clockwise), from radius r0 out to
 * the point that gives it `t` (0-1) of the full slice's area, so size is true to the share.
 */
export function slicePath(month: number, t: number, r0: number, r1: number, gap = 1.5): string {
  const r = Math.sqrt(r0 ** 2 + (r1 ** 2 - r0 ** 2) * Math.min(1, Math.max(0, t)));
  const at = (deg: number, rad: number) => {
    const a = ((deg - 90) * Math.PI) / 180;
    return `${(rad * Math.cos(a)).toFixed(2)} ${(rad * Math.sin(a)).toFixed(2)}`;
  };
  const a = month * 30 - 15 + gap;
  const b = month * 30 + 15 - gap;
  return `M${at(a, r0)}L${at(a, r)}A${r.toFixed(2)} ${r.toFixed(2)} 0 0 1 ${at(b, r)}L${at(b, r0)}A${r0} ${r0} 0 0 0 ${at(a, r0)}Z`;
}

/** The "Where and when" calendar's colours, light to strong green around the brand's
 *  --green-light (#3fae7a) and --green (#1f7a4d): the dial's slices (SpeciesWhen.svelte) and the
 *  bars in the best-places list (SpeciesPlaces.svelte); a longer slice or bar reaches a deeper
 *  green. The map's squares use the same (STEP_COLORS.light in ww-map.ts, kept the same by hand). Light cards only. */
export const DIAL_COLOURS = ["#8fd3b0", "#3fae7a", "#2c9463", "#1f7a4d", "#145536"] as const;
