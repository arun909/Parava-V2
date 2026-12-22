/**
 * Choosing recordings from xeno-canto search results. Pure functions, no network.
 *
 * For each species we keep up to two recordings: the best song and the best call (one
 * recording if the same one is best at both, or if the species has only one kind). "Best"
 * ranks, in order: recorded in India, then nearby, then elsewhere; quality A to E; fewer
 * other species audible in the background; a length that suits a phone (5 to 90 seconds);
 * then the most recent.
 */

/** A recording as the xeno-canto API v3 returns it. Only the fields we use. */
export interface XcRecording {
  id: string;
  gen: string;
  sp: string;
  en?: string;
  rec: string;
  cnt: string;
  loc?: string;
  type?: string;
  q?: string;
  length?: string;
  file?: string;
  lic?: string;
  date?: string;
  also?: string[];
}

export type SoundType = "song" | "call" | "other";

export interface AudioCandidate {
  mediaId: string;
  externalId: string;
  fileUrl: string;
  soundType: SoundType;
  durationS: number | null;
  credit: string;
  licence: string;
  place: string | null;
  recordedOn: string | null;
}

export const NEARBY = new Set([
  "nepal",
  "bhutan",
  "bangladesh",
  "sri lanka",
  "pakistan",
  "myanmar",
  "china",
  "afghanistan",
  "maldives",
  "thailand",
]);

/** "1:05" or "1:02:03" → seconds. */
export function parseLength(s: string | undefined): number | null {
  if (!s) return null;
  const parts = s.split(":").map(Number);
  if (!parts.length || parts.some((n) => !Number.isFinite(n))) return null;
  return parts.reduce((t, n) => t * 60 + n, 0);
}

/** "//creativecommons.org/licenses/by-nc-sa/4.0/" → "CC BY-NC-SA 4.0". */
export function licenceName(url: string | undefined): string | null {
  if (!url) return null;
  const m = url.match(/creativecommons\.org\/(licenses|publicdomain)\/([a-z-]+)\/([\d.]+)/i);
  if (!m) return null;
  const [, kind, terms, version] = m as unknown as [string, string, string, string];
  if (kind === "publicdomain") return terms === "zero" ? `CC0 ${version}` : "Public domain";
  return `CC ${terms.toUpperCase()} ${version}`;
}

/** The licence's deed, for the credit link. */
export function licenceUrlOf(url: string | undefined): string | null {
  if (!url) return null;
  return url.startsWith("//") ? `https:${url}` : url;
}

export function soundType(type: string | undefined): SoundType {
  const t = (type ?? "").toLowerCase();
  if (/\bsong\b/.test(t)) return "song";
  if (/\bcall\b/.test(t)) return "call";
  return "other";
}

const QUALITY = ["A", "B", "C", "D", "E"];

/** Why a recording can't be used, or null if it can. */
export function unusable(r: XcRecording, gen: string, sp: string): string | null {
  if (r.gen.toLowerCase() !== gen.toLowerCase() || r.sp.toLowerCase() !== sp.toLowerCase())
    return "another species";
  if (!r.file) return "no file (restricted species)";
  if (!licenceName(r.lic)) return `unrecognised licence ${r.lic}`;
  if (r.q === "E" || r.q === "D") return `quality ${r.q}`;
  const len = parseLength(r.length);
  if (len !== null && len > 600) return "longer than 10 minutes";
  return null;
}

/** Sort key; lower is better. */
function rank(r: XcRecording): number[] {
  const cnt = r.cnt.toLowerCase();
  const where = cnt === "india" ? 0 : NEARBY.has(cnt) ? 1 : 2;
  const q = QUALITY.indexOf(r.q ?? "");
  const len = parseLength(r.length);
  const lenFit = len === null ? 2 : len >= 5 && len <= 90 ? 0 : 1;
  const date = Number((r.date ?? "").replaceAll("-", "").slice(0, 8)) || 0;
  return [where, q < 0 ? 5 : q, Math.min(r.also?.filter(Boolean).length ?? 0, 3), lenFit, -date];
}

function compare(a: XcRecording, b: XcRecording): number {
  const ra = rank(a);
  const rb = rank(b);
  for (let i = 0; i < ra.length; i++) {
    const d = (ra[i] ?? 0) - (rb[i] ?? 0);
    if (d) return d;
  }
  return Number(a.id) - Number(b.id);
}

/** "Kaziranga, Assam" + "India" → "Kaziranga, Assam, India"; the country only once. */
export function placeOf(loc: string | undefined, cnt: string | undefined): string | null {
  const l = (loc ?? "").replace(/\s+/g, " ").trim();
  const c = (cnt ?? "").trim();
  if (!l) return c || null;
  return c && !l.toLowerCase().endsWith(c.toLowerCase()) ? `${l}, ${c}` : l;
}

export function toCandidate(r: XcRecording): AudioCandidate {
  const file = r.file ?? "";
  return {
    mediaId: `xc-${r.id}`,
    externalId: r.id,
    fileUrl: file.startsWith("//") ? `https:${file}` : file,
    soundType: soundType(r.type),
    durationS: parseLength(r.length),
    credit: r.rec,
    licence: licenceName(r.lic) ?? "",
    place: placeOf(r.loc, r.cnt),
    recordedOn: r.date && r.date !== "0000-00-00" ? r.date : null,
  };
}

/** Up to two picks, song first, from one species' recordings. */
export function chooseRecordings(recs: XcRecording[], gen: string, sp: string): AudioCandidate[] {
  const ok = recs.filter((r) => !unusable(r, gen, sp)).sort(compare);
  const song = ok.find((r) => soundType(r.type) === "song");
  const call = ok.find((r) => soundType(r.type) === "call");
  const picks = [song, call].filter((r): r is XcRecording => !!r);
  if (!picks.length && ok[0]) picks.push(ok[0]);
  return [...new Map(picks.map((r) => [r.id, r])).values()].map(toCandidate);
}
