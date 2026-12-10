/**
 * Choosing one openly licensed photo per species. Pure functions: the network calls are in
 * sources.ts, so everything here is tested without fetching.
 *
 * Order of preference:
 *   1. The species' Wikidata image (P18) on Wikimedia Commons, which editors pick by hand.
 *   2. iNaturalist's curated photos for the taxon, in their order.
 * Only licences that allow reuse with credit and resizing are kept (no ND, no "all rights
 * reserved"). NC is fine because Parava is non-commercial.
 */
import type { PhotoSource } from "@parava/shared";

/** Files smaller than this on their long edge look poor on a species page. */
export const MIN_LONG_EDGE = 640;
/** Width of Commons' small thumbnail; iNaturalist's "medium" is 500 px on the long edge. */
export const SM_PX = 500;
/** Large-copy widths Commons will serve, widest first. */
const COMMONS_LG_WIDTHS = [1280, 960] as const;
const INAT_LG_PX = 1024;

export interface PhotoCandidate {
  mediaId: string; // commons-49736189, inat-5719826
  source: PhotoSource;
  externalId: string; // Commons file title, or iNaturalist photo id
  smUrl: string;
  lgUrl: string;
  /** Size of the large copy. */
  width: number;
  height: number;
  credit: string;
  licence: string;
}

export type Verdict = { ok: true; photo: PhotoCandidate } | { ok: false; reason: string };

// ---------------------------------------------------------------- licences

const CC_URL = "https://creativecommons.org";

/** A Commons LicenseShortName we can reuse, normalised; null if not reusable. */
export function commonsLicence(short: string | null | undefined): string | null {
  const s = (short ?? "").trim();
  if (/^cc0\b/i.test(s)) return "CC0 1.0";
  if (/^(public domain|pd\b)/i.test(s)) return "Public domain";
  const m = /^cc[ -]by(-sa)?[ -](\d\.\d)\b/i.exec(s);
  return m ? `CC BY${m[1] ? "-SA" : ""} ${m[2]}` : null;
}

/** iNaturalist licence codes we can reuse. iNaturalist's licences are version 4.0. */
const INAT_LICENCES: Record<string, string> = {
  cc0: "CC0 1.0",
  pd: "Public domain",
  "cc-by": "CC BY",
  "cc-by-sa": "CC BY-SA",
  "cc-by-nc": "CC BY-NC",
  "cc-by-nc-sa": "CC BY-NC-SA",
};
export const inatLicence = (code: string | null | undefined): string | null =>
  (code && INAT_LICENCES[code.toLowerCase()]) || null;

/** The deed for a licence as normalised above. */
export function licenceUrl(licence: string): string | null {
  if (licence === "CC0 1.0") return `${CC_URL}/publicdomain/zero/1.0/`;
  if (licence === "Public domain") return `${CC_URL}/publicdomain/mark/1.0/`;
  const m = /^CC (BY(?:-NC)?(?:-SA)?)(?: (\d\.\d))?$/.exec(licence);
  return m ? `${CC_URL}/licenses/${m[1]?.toLowerCase()}/${m[2] ?? "4.0"}/` : null;
}

const needsCredit = (licence: string) => licence.startsWith("CC BY");

// ---------------------------------------------------------------- credits

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

/** Commons' Artist field is HTML; keep the text. */
export function plainText(html: string | null | undefined): string {
  return (html ?? "")
    .replace(/<[^>]*>/g, " ")
    .replace(/&(#\d+|#x[\da-f]+|\w+);/gi, (all, e: string) => {
      if (e[0] !== "#") return ENTITIES[e.toLowerCase()] ?? all;
      const n = e[1]?.toLowerCase() === "x" ? Number.parseInt(e.slice(2), 16) : Number(e.slice(1));
      return Number.isFinite(n) ? String.fromCodePoint(n) : all;
    })
    .replace(/\s+/g, " ")
    .trim();
}

const MAX_CREDIT = 120;
const clip = (s: string) => (s.length > MAX_CREDIT ? `${s.slice(0, MAX_CREDIT - 1)}…` : s);

// ---------------------------------------------------------------- sizes

/** Scale a size down so its width is at most `w`. */
const toWidth = (width: number, height: number, w: number) =>
  width <= w ? { width, height } : { width: w, height: Math.round((height * w) / width) };

/** Scale a size down so its long edge is at most `edge`. */
function toLongEdge(width: number, height: number, edge: number) {
  const long = Math.max(width, height);
  if (long <= edge) return { width, height };
  const k = edge / long;
  return { width: Math.round(width * k), height: Math.round(height * k) };
}

/** Size of the small copy, from the large one. Same rule the source uses to make it. */
export function smallSize(source: PhotoSource, width: number, height: number) {
  return source === "commons" ? toWidth(width, height, SM_PX) : toLongEdge(width, height, SM_PX);
}

// ---------------------------------------------------------------- Commons

/** The parts of a Commons `imageinfo` page (formatversion=2) that we read. */
export interface CommonsPage {
  pageid?: number;
  title: string;
  missing?: boolean;
  imageinfo?: {
    width: number;
    height: number;
    mime: string;
    url: string;
    thumburl?: string;
    thumbwidth?: number;
    responsiveUrls?: Record<string, string>;
    extmetadata?: Record<string, { value: string } | undefined>;
  }[];
}

/** Drop Commons' tracking parameters so URLs are stable. */
const bare = (url: string) => url.split("?")[0] ?? url;

/** One Commons file, fetched with iiurlwidth=500, as a candidate or the reason it isn't one. */
export function fromCommons(page: CommonsPage): Verdict {
  const info = page.imageinfo?.[0];
  if (page.missing || !info || !page.pageid) return { ok: false, reason: "file not found" };
  if (!/^image\/(jpeg|tiff)$/.test(info.mime)) return { ok: false, reason: `type ${info.mime}` };
  if (Math.max(info.width, info.height) < MIN_LONG_EDGE) {
    return { ok: false, reason: `too small (${info.width}×${info.height})` };
  }
  const meta = info.extmetadata ?? {};
  const licence = commonsLicence(meta.LicenseShortName?.value);
  if (!licence) {
    return { ok: false, reason: `licence ${meta.LicenseShortName?.value ?? "missing"}` };
  }
  const artist = clip(plainText(meta.Artist?.value));
  if (!artist && needsCredit(licence)) return { ok: false, reason: "no author to credit" };

  // Only thumbnails, never originals: Commons rate-limits original downloads hard, and since
  // 2026 serves thumbnails only at fixed widths (500, 960 and 1280 work; 800 and 1000 don't).
  const lgPx = COMMONS_LG_WIDTHS.find((w) => info.width > w);
  if (!lgPx)
    return {
      ok: false,
      reason: `too narrow for a ${COMMONS_LG_WIDTHS.at(-1)} px copy (${info.width} px)`,
    };
  const smUrl = info.thumburl && info.thumbwidth === SM_PX ? bare(info.thumburl) : null;
  if (!smUrl?.includes(`/${SM_PX}px-`)) return { ok: false, reason: "no thumbnail" };
  const lgUrl = smUrl.replace(`/${SM_PX}px-`, `/${lgPx}px-`);
  const size = toWidth(info.width, info.height, lgPx);

  return {
    ok: true,
    photo: {
      mediaId: `commons-${page.pageid}`,
      source: "commons",
      externalId: page.title,
      smUrl,
      lgUrl,
      width: size.width,
      height: size.height,
      credit: artist || "Unknown author",
      licence,
    },
  };
}

// ---------------------------------------------------------------- iNaturalist

/** The parts of an iNaturalist photo record that we read. */
export interface InatPhoto {
  id: number;
  license_code: string | null;
  attribution?: string;
  attribution_name?: string | null;
  url: string; // the "square" size
  original_dimensions?: { width: number; height: number } | null;
}

/** "(c) Daniel George, some rights reserved (CC BY-NC)" → "Daniel George" */
function nameFromAttribution(a: string | undefined): string {
  const m = /^\(c\)\s*(.+?),\s*(some|all|no) rights/i.exec(a ?? "");
  return m?.[1]?.trim() ?? "";
}

export function fromInat(p: InatPhoto): Verdict {
  const licence = inatLicence(p.license_code);
  if (!licence) return { ok: false, reason: `licence ${p.license_code ?? "all rights reserved"}` };
  const dims = p.original_dimensions;
  if (!dims) return { ok: false, reason: "no size" };
  if (Math.max(dims.width, dims.height) < MIN_LONG_EDGE) {
    return { ok: false, reason: `too small (${dims.width}×${dims.height})` };
  }
  if (!/\/square\.jpe?g$/i.test(p.url)) return { ok: false, reason: "not a JPEG" };
  const credit = clip((p.attribution_name ?? "").trim() || nameFromAttribution(p.attribution));
  if (!credit && needsCredit(licence)) return { ok: false, reason: "no author to credit" };
  const size = toLongEdge(dims.width, dims.height, INAT_LG_PX);
  return {
    ok: true,
    photo: {
      mediaId: `inat-${p.id}`,
      source: "inat",
      externalId: String(p.id),
      smUrl: p.url.replace(/\/square\./i, "/medium."),
      lgUrl: p.url.replace(/\/square\./i, "/large."),
      ...size,
      credit: credit || "Unknown author",
      licence,
    },
  };
}

// ---------------------------------------------------------------- choice

export interface Choice {
  photo: PhotoCandidate | null;
  /** Why each candidate looked at was passed over, for the run report. */
  rejected: string[];
}

/** The first acceptable candidate, in order of preference. */
export function choose(candidates: { label: string; verdict: Verdict }[]): Choice {
  const rejected: string[] = [];
  for (const { label, verdict } of candidates) {
    if (verdict.ok) return { photo: verdict.photo, rejected };
    rejected.push(`${label}: ${verdict.reason}`);
  }
  return { photo: null, rejected };
}

/** The page a photo's credit links to. */
export function sourceUrl(source: PhotoSource, externalId: string): string {
  return source === "commons"
    ? `https://commons.wikimedia.org/wiki/${encodeURIComponent(externalId.replaceAll(" ", "_")).replace("%3A", ":")}`
    : `https://www.inaturalist.org/photos/${externalId}`;
}
