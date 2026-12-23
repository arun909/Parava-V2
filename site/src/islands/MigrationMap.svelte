<script lang="ts">
/**
 * The Migration page: where each migrant was seen recently (eBird sightings, a dot per place
 * in the colour of its type). Routes are drawn too when SHOW_ROUTES is on.
 * Pick a bird (card or map) to follow its route. Three pills centred on the map filter it, each
 * showing its choice: "Where" narrows to one state (the map frames it, and only the birds
 * reported there in the last week, and only their dots in that state, are shown); "When" shows
 * the sightings of the last 7 or 30 days; "This week" keeps the birds that usually arrive or leave
 * about now in the chosen state, or India as a whole (eBird weeks, migrantSeasons). The map key
 * filters by migrant type. Shareable state is in the URL: ?state&kind&species&days&moving (days
 * is 7; 30 when absent; moving is arriving or leaving).
 *
 * "Arriving near me" swaps the list for the birds to expect in the visitor's district
 * (ArrivingNear.svelte); the map then frames the district and shows those birds' dots. It is
 * ?near=1 in the URL, without the district, so a shared link doesn't say where someone is.
 *
 * The birds come from the page at build time (migration-data.ts); the map draws them.
 */
import { type BirdRecent, type PathFile, type RangeSeasonResult, week48 } from "@parava/shared";
import {
  type GeoJSONSource,
  LngLatBounds,
  Map as MapLibreMap,
  NavigationControl,
  Popup,
  setWorkerUrl,
} from "maplibre-gl";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";
import "maplibre-gl/dist/maplibre-gl.css";
import { onMount, tick } from "svelte";
import { type ArrivingFile, arrivingNear } from "../lib/arriving";
import { BASEMAP_STYLE, MAP_OPTIONS, tuneBasemap } from "../lib/basemap";
import { addBorders, BORDERS_ATTRIBUTION } from "../lib/borders";
import { loadEbd } from "../lib/ebd-client";
import { type HomePart, type Homes, homesOf, rangesFrame } from "../lib/homes";
import { routeLegs, routePointsGeoJson } from "../lib/map-data";
import {
  inIndiaIn,
  inIndiaMonths,
  isMoving,
  KIND_LABEL,
  KIND_PLURAL,
  KIND_SHORT,
  KINDS,
  type MigrantBird,
  type MigrantKind,
  type MigrantSeason,
  type MigrantSeasons,
  type MigrantSightings,
  type MigrationPlace,
  type Moving,
  monthRuns,
  SEEN_STRIDE,
} from "../lib/migration";
import {
  addPathLayers,
  loadPath,
  PATH_ATTRIBUTION,
  pathFrame,
  setPathData,
  setPathRanges,
  showPathParts,
} from "../lib/path-map";
import ArrivingNear from "./ArrivingNear.svelte";
import GlassSelect from "./GlassSelect.svelte";
import KindIcon from "./KindIcon.svelte";
import Loader from "./Loader.svelte";

setWorkerUrl(workerUrl);

let { birds, places }: { birds: MigrantBird[]; places: MigrationPlace[] } = $props();

const INDIA: [number, number, number, number] = [68, 6.5, 97.5, 37.2];
const FONT = ["Noto Sans Regular"];
const MONTH_LONG = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];
const NOW = new Date().getMonth() + 1;
/** Route lines are hidden for now while the base map is worked on; flip to show them again. */
const SHOW_ROUTES = false;

// From the URL
const params = new URLSearchParams(location.search);
const kindParam = params.get("kind");
const stateParam = params.get("state");
// "IN" is all of India; an unknown state code falls back to it
let where = $state(places.some((p) => p.code === stateParam) ? (stateParam as string) : "IN");
const daysParam = params.get("days");
/** The picked type is remembered on this device until it is unpicked or cleared; a link's
 *  ?kind= wins over it. */
const KIND_KEY = "parava-migrant-kind";
const kindSaved = (() => {
  try {
    return localStorage.getItem(KIND_KEY);
  } catch {
    return null;
  }
})();
const kindStart = kindParam ?? kindSaved;
let kind = $state<MigrantKind | "all">(
  KINDS.includes(kindStart as MigrantKind) ? (kindStart as MigrantKind) : "all",
);
/** The species page's other filters, as chips over the list (?endemic&threatened&priority). */
type Flag = "endemic" | "threatened" | "priority";
const FLAGS: { key: Flag; label: string; title: string }[] = [
  { key: "endemic", label: "Endemic to India", title: "Found only in India" },
  { key: "threatened", label: "Threatened", title: "IUCN Red List: Critically Endangered, Endangered or Vulnerable" },
  { key: "priority", label: "SoIB high priority", title: "High conservation priority in State of India's Birds 2023" },
];
let flags = $state<Record<Flag, boolean>>({
  endemic: params.has("endemic"),
  threatened: params.has("threatened"),
  priority: params.has("priority"),
});
const passesFlags = (b: MigrantBird, f: Record<Flag, boolean> = flags): boolean =>
  (!f.endemic || b.endemic) && (!f.threatened || b.threatened) && (!f.priority || b.priority);
/** "When": the sightings of the last 7 or 30 days (?days=7; 30 by default). */
let recentDays = $state<7 | 30>(daysParam === "7" ? 7 : 30);
/** "This week" (was "Moving"): birds usually arriving or leaving about now (?moving=arriving|leaving). */
const MOVING_LABEL: Record<Moving | "all", string> = {
  all: "All birds",
  arriving: "Arriving now",
  leaving: "Leaving now",
};
const movingParam = params.get("moving");
let moving = $state<Moving | "all">(
  movingParam === "arriving" || movingParam === "leaving" ? movingParam : "all",
);
/** "Arriving near me" is open (?near=1), and its district's birds once they are here. */
let near = $state(params.get("near") === "1");
let nearFile = $state.raw<ArrivingFile | null>(null);
/** This week in India (week48), for "now". */
const WEEK = week48(new Date(Date.now() + 5.5 * 3_600_000));
/** The birds its panel lists; null when it is closed or has no district yet. */
const nearCodes = $derived.by(() => {
  if (!near || !nearFile) return null;
  const { soon, expected } = arrivingNear(nearFile.birds, WEEK);
  return new Set([...soon, ...expected].map((r) => r.bird.code));
});
/** Usual arrival and departure weeks, fetched after the page loads; "error" if that failed. */
let seasons = $state<MigrantSeasons | "error" | null>(null);
/** The routes and the "in India" check go by this month. */
const month = NOW;
// An unknown code just selects nothing: `sel` only finds birds that are shown
let selected = $state<string | null>(params.get("species"));
let noWebgl = $state(false);
let mapReady = $state(false);
/** The list panel on the map: open on tablets and up, folded to its heading on phones. */
const WIDE = "(min-width: 60rem)";
let listOpen = $state(matchMedia(WIDE).matches);
/** Phones: the Endemic / Threatened / SoIB chips fold behind a filter button by the search. */
let chipsOpen = $state(false);

let container: HTMLDivElement;
let listEl: HTMLDivElement;
let birdsEl: HTMLElement;
let keyEl: HTMLElement | undefined = $state();
let prevEl: HTMLElement | undefined = $state();
/** Phones: the card's two slides, details then photo, swiped sideways; which one shows. */
let prevInEl: HTMLElement | undefined = $state();
let prevSlide = $state(0);
/** Phones: the card folded to a small tab with the bird's name, for a clear view of the map. */
let prevMin = $state(false);
/** Phones: the "Near me" card folded to its heading, for a clear view of the map. */
let nearMin = $state(false);
function showSlide(i: number) {
  prevInEl?.scrollTo({ left: i * prevInEl.clientWidth, behavior: "smooth" });
}
// Each newly picked bird starts on its details
$effect(() => {
  void sel?.code;
  prevSlide = 0;
  prevMin = false;
  if (prevInEl) prevInEl.scrollLeft = 0;
});
/** The picked bird's photo viewer. */
let photoDialog: HTMLDialogElement | undefined = $state();
let map: MapLibreMap | undefined;

const place = $derived(places.find((p) => p.code === where) ?? null);
const reported = $derived(place ? new Set(place.reported) : null);
/** The birds for the chosen place, before the kind filter. */
const inPlace = $derived(reported ? birds.filter((b) => reported.has(b.code)) : birds);
/** Where the birds were seen in the last few weeks (eBird), fetched after the page loads. */
let recentSeen = $state<MigrantSightings | null>(null);
/** The dots on the map: the chosen window's sightings (the last 7 days are a subset). */
const seen = $derived.by((): MigrantSightings | null => {
  if (!recentSeen) return null;
  if (recentDays === 30) return recentSeen;
  const to = new Date(recentSeen.to);
  const from = new Date(to.getTime() - 6 * 86_400_000).toISOString().slice(0, 10);
  return { ...recentSeen, from, pts: recentSeen.pts7 };
});
/** Reported in India in the chosen window (from its sightings). */
const reportedIn = (code: string): boolean => (seen?.pts[code]?.length ?? 0) > 0;
/**
 * ...and of those, the ones in India in the chosen month (all of them for the whole year): its
 * route's centre is in or near India then, or eBird has reports of it in India that month.
 */
const inMonth = $derived(inPlace.filter((b) => inIndiaIn(b, month - 1) || reportedIn(b.code)));
/** A bird's usual weeks in the chosen state, or in India as a whole. */
const seasonOf = (code: string): MigrantSeason | undefined =>
  seasons && seasons !== "error" ? seasons[code]?.[where] : undefined;
/** Passes "This week". While the weeks are on their way every bird does, so a picked one stays. */
const isMovingNow = (b: MigrantBird): boolean =>
  moving === "all" || seasons === null || isMoving(seasonOf(b.code), moving, WEEK);
/** The list's search: by any part of the English or scientific name. */
let birdQuery = $state("");
/** Whether a bird passes the type and "This week" filters and the search (the place is in inPlace). */
function matches(b: MigrantBird): boolean {
  const q = birdQuery.trim().toLowerCase();
  return (
    (kind === "all" || b.kind === kind) &&
    passesFlags(b) &&
    isMovingNow(b) &&
    (!nearCodes || nearCodes.has(b.code)) &&
    (!q || b.name.toLowerCase().includes(q) || b.sci.toLowerCase().includes(q))
  );
}
/**
 * The picked bird. The month never unpicks it: it is the bird being looked at, and the card
 * says when it is away. Where, type and search do when they rule it out (see the effect below).
 */
const sel = $derived(inPlace.find((b) => b.code === selected && matches(b)) ?? null);
/** Whether this month says nothing for the picked bird: no recent reports, no route centre. */
const selNoData = $derived(sel !== null && !sel.hasMonth[month - 1] && !reportedIn(sel.code));
/** Whether the picked bird is away from India in the chosen month (or not reported there). */
const selAway = $derived(
  sel !== null && !selNoData && !inIndiaIn(sel, month - 1) && !reportedIn(sel.code),
);
/** The list and the map's birds: the filters' birds, and the picked one even when it is away. */
const shown = $derived(inPlace.filter((b) => matches(b) && (b === sel || inMonth.includes(b))));
/** The count button's peek: the first three birds in the list, those with photos first. */
const faces = $derived(
  [...shown.filter((b) => b.photo), ...shown.filter((b) => !b.photo)].slice(0, 3),
);
/** Each chip's count: how many birds the list would have with that chip on (the search aside),
 *  so a chip that would leave nothing is dimmed, as on the species page. */
const flagCount = $derived(
  Object.fromEntries(
    FLAGS.map((f) => [
      f.key,
      inMonth.filter(
        (b) =>
          (kind === "all" || b.kind === kind) &&
          passesFlags(b, { ...flags, [f.key]: true }) &&
          isMovingNow(b) &&
          (!nearCodes || nearCodes.has(b.code)),
      ).length,
    ]),
  ) as Record<Flag, number>,
);
/**
 * The picked bird's two grounds and the route between them, shown on request from its card: its
 * files are fetched then, and cleared when another bird is picked (lib/homes.ts). The recent
 * sightings make way for them; each part can be switched on and off in the card.
 */
let homesFor = $state<string | null>(null);
let homes = $state.raw<Homes | null>(null);
let homesPath = $state.raw<PathFile | null>(null);
let homesState = $state<"idle" | "loading" | "error">("idle");
let partsOff = $state<HomePart[]>([]);
let dotsToo = $state(false);
const homesShown = $derived(homesFor !== null && homesFor === sel?.code && homes !== null);

/** With only, the card that was clicked: just that ground is drawn (the others can be added). */
async function toggleHomes(only?: HomePart) {
  if (!sel) return;
  if (homesShown) {
    homesFor = null;
    homes = null;
    frameBird(700);
    return;
  }
  const { code, path, inSeasons, pathReason } = sel;
  homesFor = code;
  homesState = "loading";
  homes = null;
  const [file, bundle] = await Promise.all([
    path === null ? null : loadPath(code),
    inSeasons ? loadEbd(code) : null,
  ]);
  if (homesFor !== code) return;
  const sightings = bundle?.features.range_season?.result as RangeSeasonResult | undefined;
  // A modelled bird whose file didn't load is an error, not a bird without a model
  homes = path !== null && !file ? null : homesOf(file, sightings ?? null, pathReason);
  homesPath = file;
  // One ground picked: the other grounds start off (and so the route, which needs both)
  partsOff = only ? (["breeding", "nonbreeding", "resident"] as const).filter((p) => p !== only) : [];
  dotsToo = false;
  homesState = homes ? "idle" : "error";
  if (!homes) {
    homesFor = null;
    return;
  }
  const frame = file ? pathFrame(file) : rangesFrame(homes.ranges);
  await tick(); // the card has grown: on phones the map must clear it
  if (frame && map) map.fitBounds(frame, { padding: framePad(40), maxZoom: 5, duration: 700 });
}
/** A ground's card: draws the grounds with just that one, or once drawn, switches it on or off. */
function pickGround(part: HomePart) {
  if (homesState === "loading") return;
  if (!homesShown) {
    void toggleHomes(part);
    return;
  }
  partsOff = partsOff.includes(part) ? partsOff.filter((p) => p !== part) : [...partsOff, part];
  // Every ground switched off: back to its sightings, as the old "Back to sightings" button did
  if ((["breeding", "nonbreeding", "resident"] as const).every((p) => partsOff.includes(p))) void toggleHomes();
}
/** A no-route reason cut to its first clause ("…, so there is no data…" goes); the whole
 * reason is in the tooltip. */
function shortReason(reason: string | null): string {
  if (!reason) return "No data to draw it";
  if (reason.startsWith("eBird Status & Trends hasn't modelled")) return "Not modelled yet";
  return reason.split(/, so |\. /)[0].replace(/\.$/, "");
}
const groundOn = (part: HomePart): boolean => homesShown && !partsOff.includes(part);

// They go into the map when shown, and out when hidden or another bird is picked
$effect(() => {
  if (!mapReady || !map) return;
  if (homesShown && homes?.source === "sightings") setPathRanges(map, homes.ranges);
  else setPathData(map, homesShown ? homesPath : null);
});
$effect(() => {
  if (!mapReady || !map) return;
  const on = (["breeding", "nonbreeding", "resident"] as const).filter(
    (p) => !partsOff.includes(p),
  );
  // The route between the two grounds shows when both their cards are on
  showPathParts(map, on, on.includes("breeding") && on.includes("nonbreeding"));
  const dots = !homesShown || dotsToo ? "visible" : "none";
  for (const id of ["seen", "seen-pulse"]) map.setLayoutProperty(id, "visibility", dots);
});
$effect(() => {
  if (sel?.code !== homesFor) {
    homesFor = null;
    homesState = "idle";
  }
});

// Where, type or search ruled the picked bird out: unpick it, so it does not come back
// unexpectedly when the filter is undone
$effect(() => {
  if (selected && !sel) selected = null;
});
/** The index of the chosen state in the sightings' states; -1 for all of India. */
const seenState = $derived(place && seen ? seen.states.indexOf(place.code) : -1);
/**
 * The picked bird's own sightings, asked of eBird (through our Worker, which caches them) when
 * it is picked: the latest report at each place in the last 30 days, with its date, in India or
 * the chosen state. Keyed 'code|region'; "error" when eBird couldn't be reached.
 */
let birdRecent = $state<Record<string, BirdRecent | "error">>({});
const recentKey = $derived(sel ? `${sel.code}|${place?.code ?? "IN"}` : "");
$effect(() => {
  const key = recentKey;
  if (!key || key in birdRecent) return;
  const [code, region] = key.split("|");
  fetch(`/api/recent/${code}?region=${region}`)
    .then((r) => (r.ok ? (r.json() as Promise<BirdRecent>) : ("error" as const)))
    .catch(() => "error" as const)
    .then((d) => {
      birdRecent = { ...birdRecent, [key]: d };
    });
});
const selRecent = $derived.by(() => {
  const d = recentKey ? birdRecent[recentKey] : undefined;
  return d && d !== "error" ? d : null;
});
/** The first day of the chosen window, 'YYYY-MM-DD', counted back from the day eBird was asked. */
const recentFrom = $derived.by(() => {
  if (!selRecent) return "";
  const asked = new Date(new Date(selRecent.fetchedAt).getTime() + 5.5 * 3_600_000);
  return new Date(asked.getTime() - (recentDays - 1) * 86_400_000).toISOString().slice(0, 10);
});
/** The picked bird's sightings in the chosen window. */
const selRows = $derived(
  selRecent ? selRecent.rows.filter((r) => r[2].slice(0, 10) >= recentFrom) : [],
);
const DATE_LONG = new Intl.DateTimeFormat("en-IN", {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});
/** '14 Dec 2026, 7:10 am' from eBird's local '2026-12-14 07:10' (or just the date). */
function formatWhen(at: string): string {
  const [d, t] = at.split(" ");
  const date = DATE_LONG.format(new Date(`${d}T00:00:00Z`));
  if (!t) return date;
  const [h, m] = t.split(":").map(Number) as [number, number];
  return `${date}, ${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "am" : "pm"}`;
}

/** The places a bird was seen, kept to the chosen state: [lon, lat, checklists][]. */
function seenAt(code: string): [number, number, number][] {
  // The picked bird: its own sightings from eBird, once they are here
  if (code === sel?.code && selRecent) return selRows.map((r) => [r[0], r[1], 1]);
  const flat = seen?.pts[code];
  const out: [number, number, number][] = [];
  if (!flat) return out;
  for (let i = 0; i < flat.length; i += SEEN_STRIDE) {
    if (place && flat[i + 3] !== seenState) continue;
    out.push([flat[i], flat[i + 1], flat[i + 2]]);
  }
  return out;
}
/** For the map key: of the birds in the list before the type filter, how many of each type
 *  have dots on the map. */
const seenByKind = $derived(
  Object.fromEntries(
    KINDS.map((k) => [
      k,
      inMonth.filter(
        (b) =>
          b.kind === k &&
          passesFlags(b) &&
          isMovingNow(b) &&
          (!nearCodes || nearCodes.has(b.code)) &&
          seenAt(b.code).length > 0,
      ).length,
    ]),
  ) as Record<MigrantKind, number>,
);
const seenAll = $derived(KINDS.reduce((n, k) => n + seenByKind[k], 0));
const DAY_MONTH = new Intl.DateTimeFormat("en-IN", {
  day: "numeric",
  month: "short",
  timeZone: "UTC",
});
/** '8 Dec – 14 Dec', the chosen window. */
const seenWindow = $derived(
  seen ? `${DAY_MONTH.format(new Date(seen.from))} – ${DAY_MONTH.format(new Date(seen.to))}` : "",
);

// The filters keep the picked bird while it still matches them (the effect above unpicks it
// otherwise); the month always keeps it
function setWhere(code: string) {
  closeNear();
  where = code;
}
/** Where the map was before "Arriving near me", to go back to. */
let whereBefore = "IN";
function toggleNear() {
  if (near) {
    closeNear();
    return;
  }
  whereBefore = where;
  openMenu = null;
  selected = null;
  birdQuery = "";
  moving = "all";
  near = true;
  nearMin = false;
  listOpen = true;
}
function closeNear() {
  if (!near) return;
  near = false;
  nearFile = null;
  where = whereBefore;
}
/** The district is known: the map goes to it, with its state's dots. */
function showNear(f: ArrivingFile | null) {
  nearFile = f;
  if (!f) return;
  selected = null;
  where = places.some((p) => p.code === f.state) ? f.state : "IN";
}
function setKind(k: MigrantKind | "all") {
  kind = k;
  try {
    if (k === "all") localStorage.removeItem(KIND_KEY);
    else localStorage.setItem(KIND_KEY, k);
  } catch {
    // Storage off (private mode): the pick lasts for this visit only
  }
}
/** From the list: select (or clear). On phones the list covers the map, so fold it away. */
function pick(code: string) {
  selected = selected === code ? null : code;
  if (selected && !matchMedia(WIDE).matches) listOpen = false;
}
function setDays(d: 7 | 30) {
  recentDays = d;
}

function setMoving(m: Moving | "all") {
  closeNear();
  moving = m;
}
/** Any filter off its default: the bar then shows a delete button that clears them all. */
const filtered = $derived(where !== "IN" || recentDays !== 30 || moving !== "all");
function clearFilters() {
  closeNear();
  openMenu = null;
  where = "IN";
  recentDays = 30;
  moving = "all";
}

// The three filters (where, when, moving) are pills on the map, each opening a short list of options.
type Menu = "where" | "when" | "moving";
let openMenu = $state<Menu | null>(null);
let pillsEl: HTMLDivElement;
function toggleMenu(m: Menu) {
  openMenu = openMenu === m ? null : m;
}
/** Pick an option and close its list, handing focus back to the pill. */
function choose(fn: () => void) {
  const m = openMenu;
  fn();
  openMenu = null;
  if (m) pillsEl.querySelector<HTMLElement>(`[data-menu="${m}"]`)?.focus();
}
function onWindowPointer(e: PointerEvent) {
  if (openMenu && !pillsEl?.contains(e.target as Node)) openMenu = null;
}
/** Esc closes an open filter list; with none open, it clears the picked bird. */
function onWindowKey(e: KeyboardEvent) {
  if (e.key !== "Escape") return;
  if (openMenu) choose(() => {});
  else if (selected) selected = null;
}
// Searching the states in the "Where" list: by any part of the name, cleared when it closes
let placeQuery = $state("");
let searchEl: HTMLInputElement | undefined = $state();
const foundPlaces = $derived.by(() => {
  const q = placeQuery.trim().toLowerCase();
  return q ? places.filter((p) => p.name.toLowerCase().includes(q)) : places;
});
$effect(() => {
  if (openMenu !== "where") {
    placeQuery = "";
    return;
  }
  // Ready to type; not on touch screens, where it would throw up the keyboard
  if (matchMedia("(hover: hover)").matches) searchEl?.focus();
});
/** Enter picks the first match; the down arrow moves into the list. */
function onSearchKey(e: KeyboardEvent) {
  if (e.key === "Enter") {
    e.preventDefault();
    const first = foundPlaces[0];
    if (first) choose(() => setWhere(first.code));
  } else if (e.key === "ArrowDown") {
    e.preventDefault();
    pillsEl.querySelector<HTMLElement>("#mm-menu-where .mm-place")?.focus();
  }
}
// Scroll the chosen option into view when a long list (the states) opens
$effect(() => {
  if (!openMenu) return;
  pillsEl
    .querySelector<HTMLElement>(`#mm-menu-${openMenu} [aria-checked="true"]`)
    ?.scrollIntoView({ block: "nearest" });
});
const whenLabel = $derived(`Last ${recentDays} days`);

// Keep the selected bird in view in the list (e.g. when it was picked on the map)
$effect(() => {
  const code = sel?.code;
  if (!code || !listEl || !listOpen) return;
  const row = listEl.querySelector<HTMLElement>(`[data-code="${CSS.escape(code)}"]`);
  if (!row) return;
  const r = row.getBoundingClientRect();
  const box = listEl.getBoundingClientRect();
  if (r.top < box.top || r.bottom > box.bottom) {
    listEl.scrollTop += r.top - box.top - box.height / 3;
  }
});

// Keep the URL in step
$effect(() => {
  const q = new URLSearchParams();
  if (near) q.set("near", "1");
  else if (where !== "IN") q.set("state", where);
  if (kind !== "all") q.set("kind", kind);
  if (selected) q.set("species", selected);
  if (recentDays !== 30) q.set("days", String(recentDays));
  if (moving !== "all") q.set("moving", moving);
  for (const f of FLAGS) if (flags[f.key]) q.set(f.key, "");
  const s = q.toString().replace(/=(?=&|$)/g, "");
  history.replaceState(null, "", `${location.pathname}${s ? `?${s}` : ""}`);
});

/** A flat month tag for the route: a square box in fill with a 1px edge, stretchable round its
 * text (24×24 at 2x: a 2px edge, a 4px margin the stretch leaves alone). */
function monthTag(fill: string, edge: string): ImageData {
  const n = 24;
  const ctx = document.createElement("canvas").getContext("2d") as CanvasRenderingContext2D;
  ctx.canvas.width = n;
  ctx.canvas.height = n;
  ctx.fillStyle = edge;
  ctx.fillRect(0, 0, n, n);
  ctx.fillStyle = fill;
  ctx.fillRect(2, 2, n - 4, n - 4);
  return ctx.getImageData(0, 0, n, n);
}
function cssVar(name: string, fallback: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
}
function source(id: string): GeoJSONSource | undefined {
  return map?.getSource(id) as GeoJSONSource | undefined;
}

// Push the routes and the selected bird's month labels into the map: with a bird picked, only
// its route
$effect(() => {
  if (!mapReady) return;
  const legs = (sel ? [sel] : shown).flatMap((b) => {
    const isSel = b.code === sel?.code;
    const op = isSel ? 0.95 : 0.4;
    const width = isSel ? 4.5 : 2.5;
    return routeLegs(b.points, month).features.map((f) => ({
      ...f,
      id: undefined,
      properties: { ...f.properties, code: b.code, kind: b.kind, op, width, sel: isSel },
    }));
  });
  source("routes")?.setData({ type: "FeatureCollection", features: legs });
  source("sel-points")?.setData(routePointsGeoJson(sel ? sel.points : [], month));
});

// The sightings go into the map once; the filters only change what the layer shows. The
// picked bird's dots come from its own eBird answer once that is here, with dates and places.
$effect(() => {
  if (!mapReady || (!seen && !selRecent)) return;
  const { states, pts } = seen ?? { states: [], pts: {} };
  const byCode = new Map(birds.map((b) => [b.code, b]));
  const own = sel && selRecent ? sel : null;
  const mine = own
    ? selRows.map(([lon, lat, at, where]) => ({
        type: "Feature" as const,
        geometry: { type: "Point" as const, coordinates: [lon, lat] },
        properties: {
          code: own.code,
          name: own.name,
          kind: own.kind,
          n: 1,
          st: place?.code ?? "",
          at,
          where: where ?? "",
        },
      }))
    : [];
  const features = Object.entries(pts).flatMap(([code, flat]) => {
    const b = byCode.get(code);
    if (!b || code === own?.code) return [];
    const out = [];
    for (let i = 0; i < flat.length; i += SEEN_STRIDE) {
      out.push({
        type: "Feature" as const,
        geometry: { type: "Point" as const, coordinates: [flat[i], flat[i + 1]] },
        properties: { code, name: b.name, kind: b.kind, n: flat[i + 2], st: states[flat[i + 3]] },
      });
    }
    return out;
  });
  source("seen")?.setData({ type: "FeatureCollection", features: [...features, ...mine] });
});
// Show only the birds in the list, and with a state chosen only their dots in it; with one
// picked, only its sightings
$effect(() => {
  if (!mapReady || !map) return;
  const codes = sel ? [sel.code] : shown.map((b) => b.code);
  const inList = ["in", ["get", "code"], ["literal", codes]];
  const filter = (place ? ["all", inList, ["==", ["get", "st"], place.code]] : inList) as never;
  const isSel = ["==", ["get", "code"], sel?.code ?? ""] as never;
  map.setFilter("seen", filter);
  // The picked bird's dots are bigger, and pulse; the pulse layer shows only them
  const r = dotRadius(sel ? isSel : undefined);
  map.setPaintProperty("seen", "circle-radius", r);
  map.setPaintProperty("seen-pulse", "circle-radius", r);
  map.setFilter("seen-pulse", (sel ? ["all", filter, isSel] : NO_DOTS) as never);
});

/**
 * A picked bird's dots pulse so they stand out: a ring of the dot's colour
 * grows out from its white edge and fades, every PULSE_MS. Runs only while a bird is picked,
 * and not at all when the visitor asks for reduced motion.
 */
const PULSE_MS = 1400;
const PULSE_GROW = 10; // px the ring grows out to
const PULSE_OPACITY = 0.7;
/** On each beat the dots also bump: swell by BUMP and ease back over the first BUMP_PART of it. */
const BUMP = 0.2;
const BUMP_PART = 0.45;
$effect(() => {
  if (!mapReady || !map || !sel) return;
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const m = map;
  const isSel = ["==", ["get", "code"], sel.code];
  let frame = requestAnimationFrame(function tick(now) {
    frame = requestAnimationFrame(tick);
    const t = (now % PULSE_MS) / PULSE_MS;
    m.setPaintProperty("seen-pulse", "circle-stroke-width", 1.2 + t * PULSE_GROW);
    m.setPaintProperty("seen-pulse", "circle-stroke-opacity", PULSE_OPACITY * (1 - t) ** 1.5);
    // A smooth bump: sin² rises and falls with no sudden start or stop
    const bump = t < BUMP_PART ? Math.sin((Math.PI * t) / BUMP_PART) ** 2 : 0;
    const r = dotRadius(isSel, SEL_SCALE * (1 + BUMP * bump));
    m.setPaintProperty("seen", "circle-radius", r);
    m.setPaintProperty("seen-pulse", "circle-radius", r);
  });
  return () => {
    cancelAnimationFrame(frame);
    // The map may already be gone when the page is left
    if (map === m) m.setPaintProperty("seen-pulse", "circle-stroke-opacity", 0);
  };
});

/** A layer filter that matches no dot (no species code is empty). */
const NO_DOTS = ["==", ["get", "code"], ""] as never;
/** The dots' radius by zoom: [zoom, px] stops. A picked bird's dots are SEL_SCALE times bigger. */
const DOT_STOPS: [number, number][] = [
  [3, 4],
  [6, 5.3],
  [9, 7.3],
  [12, 8.8],
];
const SEL_SCALE = 1.75;
/** The radius paint value: by zoom, and `scale` times bigger for the picked bird when `isSel`
 *  is given. */
function dotRadius(isSel?: unknown, scale = SEL_SCALE) {
  return [
    "interpolate",
    ["linear"],
    ["zoom"],
    ...DOT_STOPS.flatMap(([z, r]) => [z, isSel ? ["case", isSel, r * scale, r] : r]),
  ] as never;
}

/** Map padding that keeps a framed area clear of what floats on the map. */
function framePad(base: number) {
  const pills = 48;
  const prev = sel ? (prevEl?.offsetWidth ?? 0) + 8 : 0;
  if (matchMedia(WIDE).matches) {
    const list = listOpen ? (birdsEl?.offsetWidth ?? 0) + 8 : 0;
    // The type key sits in the bottom-right corner: keep clear of its column
    const key = keyEl ? keyEl.offsetWidth + 8 : 0;
    return { top: base + pills, left: base + list + prev, right: base + key, bottom: base };
  }
  // On phones a picked bird's preview is a sheet along the bottom
  const h = container?.clientHeight ?? 0;
  const sheet = sel ? Math.min(prevEl?.offsetHeight ?? 0, h * 0.55) : 0;
  return { top: base + pills, left: base, right: base, bottom: base + sheet };
}

// Frame the selected bird's whole route; with none picked, the chosen state, or India
let lastFramed: string | undefined;
/** A dot clicked on the map: the bird is picked and the map goes to that dot, not all its dots. */
let focusDot: [number, number] | null = null;
$effect(() => {
  if (!mapReady || !map) return;
  // The place is in a bird's key too: a new state reframes on the bird's dots there. The
  // sightings are in a state's key: when they arrive, the state is framed by them.
  const key = sel
    ? `bird:${sel.code}:${where}`
    : nearFile?.bbox
      ? `near:${nearFile.district}`
      : `place:${where}:${seen ? 1 : 0}`;
  if (key === lastFramed) return;
  const first = lastFramed === undefined;
  lastFramed = key;
  const duration = first ? 0 : 700;
  if (sel && focusDot) {
    goToDot(focusDot);
    focusDot = null;
  } else if (sel) {
    frameBird(duration);
  } else if (nearFile?.bbox) {
    map.fitBounds(nearFile.bbox, { padding: framePad(30), maxZoom: 10, duration });
  } else if (place) {
    map.fitBounds(placeFrame(place), { padding: framePad(30), maxZoom: 8, duration });
  } else {
    frameIndia(duration);
  }
});

/** Frame where the picked bird was seen (in the chosen state), if it was; else its whole route. */
function frameBird(duration: number) {
  if (!sel) return;
  const b = new LngLatBounds();
  const at = seenAt(sel.code);
  if (at.length) for (const [lon, lat] of at) b.extend([lon, lat]);
  else for (const p of sel.points) b.extend([p.lon, p.lat]);
  map?.fitBounds(b, { padding: framePad(40), maxZoom: at.length ? 7 : 5, duration });
}

/**
 * What to frame for a state: where its birds were reported, which is on land, rather than its
 * bounding box, which for a long coastal state like Kerala is half sea. Every dot is in the
 * state (they come from its own sightings file). Before the sightings arrive, or with too few,
 * the box.
 */
function placeFrame(p: MigrationPlace): [number, number, number, number] {
  const si = seen ? seen.states.indexOf(p.code) : -1;
  if (!seen || si < 0) return p.bbox;
  let [w, south, e, north] = [180, 90, -180, -90];
  let n = 0;
  for (const flat of Object.values(seen.pts)) {
    for (let i = 0; i < flat.length; i += SEEN_STRIDE) {
      if (flat[i + 3] !== si) continue;
      w = Math.min(w, flat[i]);
      e = Math.max(e, flat[i]);
      south = Math.min(south, flat[i + 1]);
      north = Math.max(north, flat[i + 1]);
      n++;
    }
  }
  return n < 5 ? p.bbox : [w, south, e, north];
}

/** Centre the map on a dot, zoomed in to it, clear of the list and the card. */
function goToDot(at: [number, number]) {
  map?.easeTo({
    center: at,
    zoom: Math.max(map.getZoom(), 8),
    padding: framePad(40),
    duration: 700,
  });
}

/** The home view: all of India, clear of the pills and the list. */
function frameIndia(duration: number) {
  map?.fitBounds(INDIA, { padding: framePad(20), duration });
}

/** A "Show all of India" button between the zoom buttons. */
function addHomeButton(m: MapLibreMap) {
  const zoomOut = m.getContainer().querySelector(".maplibregl-ctrl-zoom-out");
  if (!zoomOut?.parentElement) return;
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "mm-home";
  btn.title = btn.ariaLabel = "Show all of India";
  btn.innerHTML =
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"/><circle cx="12" cy="12" r="2.5"/></svg>';
  btn.addEventListener("click", () => frameIndia(700));
  zoomOut.parentElement.insertBefore(btn, zoomOut);
}

onMount(() => {
  // MapLibre needs WebGL2. Without it, say so; the list still works.
  if (!document.createElement("canvas").getContext("webgl2")) {
    noWebgl = true;
    return;
  }
  map = new MapLibreMap({
    ...MAP_OPTIONS,
    container,
    style: BASEMAP_STYLE,
    bounds: INDIA,
    fitBoundsOptions: { padding: 30 },
    // The credits behind the "i" button: folded at first (see below), and a tap opens them.
    // The licences ask for them, so they can't go altogether.
    attributionControl: {
      compact: true,
      customAttribution: `Sightings: eBird · Routes: GBIF.org · ${PATH_ATTRIBUTION} · ${BORDERS_ATTRIBUTION}`,
    },
  });
  // MapLibre opens the compact credits on its own; start them folded behind the "i"
  const foldCredits = () =>
    container.querySelector(".maplibregl-ctrl-attrib")?.classList.remove("maplibregl-compact-show");
  foldCredits();
  map.once("load", foldCredits);
  map.addControl(new NavigationControl({ showCompass: false }), "top-right");
  addHomeButton(map);
  fetch("/migration/sightings.json")
    .then((r) => (r.ok ? r.json() : null))
    .then((d: MigrantSightings | null) => {
      recentSeen = d;
    })
    .catch(() => {});
  fetch("/migration/seasons.json")
    .then((r) => (r.ok ? (r.json() as Promise<MigrantSeasons>) : ("error" as const)))
    .catch(() => "error" as const)
    .then((d) => {
      seasons = d;
    });

  // Set up as soon as the style is read, not on "load": that waits for every tile, and one
  // slow or stalled tile server (the hill shading) would leave the map without our layers.
  map.once("style.load", () => {
    if (!map) return;
    // No rotating; then official borders in place of the basemap's own
    tuneBasemap(map);
    addBorders(map);
    const kindColor = [
      "match",
      ["get", "kind"],
      "winter",
      cssVar("--color-kind-winter", "#1f7bff"),
      "summer",
      cssVar("--color-kind-summer", "#00a99d"),
      "passage",
      cssVar("--color-kind-passage", "#f000b8"),
      cssVar("--color-kind-within", "#ff7a00"),
    ] as never;
    const white = cssVar("--color-background", "#ffffff");
    const ink = cssVar("--color-text", "#0e1b16");
    const empty = { type: "FeatureCollection" as const, features: [] };
    map.addSource("routes", { type: "geojson", data: empty });
    map.addSource("seen", { type: "geojson", data: empty });
    map.addSource("sel-points", { type: "geojson", data: empty });
    const lineLayout = {
      "line-cap": "round" as const,
      "line-join": "round" as const,
      visibility: SHOW_ROUTES ? ("visible" as const) : ("none" as const),
    };
    const dashed = ["any", ["==", ["get", "kind"], "passage"], ["get", "thin"]] as never;
    map.addLayer({
      id: "routes-solid",
      type: "line",
      source: "routes",
      filter: ["!", dashed] as never,
      layout: lineLayout,
      paint: {
        "line-color": kindColor,
        "line-width": ["get", "width"],
        "line-opacity": ["get", "op"],
      },
    });
    map.addLayer({
      id: "routes-dashed",
      type: "line",
      source: "routes",
      filter: dashed,
      layout: lineLayout,
      paint: {
        "line-color": kindColor,
        "line-width": ["get", "width"],
        "line-opacity": ["get", "op"],
        "line-dasharray": [2, 1.5],
      },
    });
    map.addLayer({
      id: "sel-points",
      type: "circle",
      source: "sel-points",
      layout: { visibility: lineLayout.visibility },
      paint: {
        "circle-color": ["case", ["get", "thin"], white, ink],
        "circle-radius": 4,
        "circle-stroke-width": 1.5,
        "circle-stroke-color": ["case", ["get", "thin"], ink, white],
      },
    });
    map.addLayer({
      id: "sel-labels",
      type: "symbol",
      source: "sel-points",
      layout: {
        "text-field": ["get", "label"],
        "text-font": FONT,
        "text-size": ["case", ["get", "current"], 14, 12],
        "text-offset": [0, 1.1],
        "text-anchor": "top",
        "symbol-sort-key": ["case", ["get", "current"], 0, 1],
        visibility: lineLayout.visibility,
      },
      paint: { "text-color": ink, "text-halo-color": white, "text-halo-width": 1.5 },
    });
    // Where the birds were seen: a solid dot in the bird's type colour at each place, with a
    // white edge so it stands out on land and sea.
    // Bigger as you zoom in. Under the basemap's place names, so the names stay readable.
    const placeNames = map.getStyle().layers?.find((l) => l.type === "symbol")?.id;
    const radius = dotRadius();
    // The picked bird's pulse (see PULSE_MS), under the dots
    map.addLayer(
      {
        id: "seen-pulse",
        type: "circle",
        source: "seen",
        filter: NO_DOTS,
        paint: {
          "circle-color": "transparent",
          "circle-radius": radius,
          "circle-stroke-width": 0,
          "circle-stroke-color": kindColor,
          "circle-stroke-opacity": 0,
        },
      },
      placeNames,
    );
    map.addLayer(
      {
        id: "seen",
        type: "circle",
        source: "seen",
        paint: {
          "circle-color": kindColor,
          "circle-radius": radius,
          "circle-opacity": 1,
          "circle-stroke-width": 1.2,
          "circle-stroke-color": white,
          "circle-stroke-opacity": 1,
        },
      },
      placeNames,
    );
    // Hovering a dot names the bird, its type and when it was reported there (a tap selects it)
    if (matchMedia("(hover: hover)").matches) {
      const tip = new Popup({
        closeButton: false,
        closeOnClick: false,
        offset: 10,
        className: "mm-tip",
        maxWidth: "24rem",
      });
      map.on("mousemove", "seen", (e) => {
        const f = e.features?.[0];
        if (!f || !map) return;
        const p = f.properties as {
          name: string;
          kind: MigrantKind;
          n: number;
          at?: string;
          where?: string;
        };
        // Three rows: the bird, then when and where, each with a small label
        const el = document.createElement("div");
        el.className = "mm-tip-card";
        // Each row is its own block, so they stack even before any styling applies
        const name = document.createElement("div");
        name.className = "mm-tip-name";
        name.textContent = p.name;
        el.append(name);
        const row = (label: string, value: string) => {
          const r = document.createElement("div");
          r.className = "mm-tip-row";
          const k = document.createElement("span");
          k.className = "mm-tip-k";
          k.textContent = label;
          const v = document.createElement("span");
          v.className = label === "When" ? "mm-tip-v mm-tip-nowrap" : "mm-tip-v";
          v.textContent = value;
          r.append(k, v);
          el.append(r);
        };
        if (p.at) {
          row("When", formatWhen(p.at));
          row("Where", p.where || "A private location");
        } else {
          row("Type", KIND_LABEL[p.kind]);
          row("Seen", `Reported here, ${seenWindow}`);
        }
        tip
          .setLngLat((f.geometry as GeoJSON.Point).coordinates as [number, number])
          .setDOMContent(el)
          .addTo(map);
      });
      map.on("mouseleave", "seen", () => tip.remove());
    }
    // The picked bird's eBird path (on request), under the sightings
    addPathLayers(map, "seen-pulse");
    // Here the grounds are what a card switches on, so they are drawn deeper and with a thicker
    // edge than on the species page, to be noticed at once
    map.setPaintProperty("path-ranges-fill", "fill-opacity", 0.5);
    map.setPaintProperty("path-ranges-edge", "line-width", 3);
    map.setPaintProperty("path-ranges-edge", "line-opacity", 1);
    // The route's months as flat yellow tags with ink capitals (the palette's yellow-with-ink,
    // as on the primary buttons), so they can't be taken for the basemap's place names
    map.addImage("month-tag", monthTag(cssVar("--color-accent", "#ffd23f"), cssVar("--color-text", "#0e1b16")), {
      pixelRatio: 2,
      stretchX: [[4, 20]],
      stretchY: [[4, 20]],
      content: [4, 4, 20, 20],
    });
    map.setLayoutProperty("path-months-label", "icon-image", "month-tag");
    map.setLayoutProperty("path-months-label", "icon-text-fit", "both");
    map.setLayoutProperty("path-months-label", "icon-text-fit-padding", [3, 6, 2, 6]);
    map.setLayoutProperty("path-months-label", "text-font", ["Noto Sans Bold"]);
    map.setLayoutProperty("path-months-label", "text-transform", "uppercase");
    map.setLayoutProperty("path-months-label", "text-letter-spacing", 0.08);
    map.setLayoutProperty("path-months-label", "text-size", 11);
    map.setLayoutProperty("path-months-label", "text-offset", [0, 1.2]);
    map.setPaintProperty("path-months-label", "text-color", cssVar("--color-text", "#0e1b16"));
    map.setPaintProperty("path-months-label", "text-halo-width", 0);
    const canvas = map.getCanvas();
    // A dot: pick its bird and go to that dot
    map.on("click", "seen", (e) => {
      const f = e.features?.[0];
      const code = f?.properties.code as string | undefined;
      if (!f || !code) return;
      const at = (f.geometry as unknown as { coordinates: [number, number] }).coordinates;
      if (code === selected) goToDot(at);
      else {
        focusDot = at;
        selected = code;
      }
    });
    for (const layer of ["seen", "routes-solid", "routes-dashed"]) {
      if (layer !== "seen") {
        map.on("click", layer, (e) => {
          const code = e.features?.[0]?.properties.code as string | undefined;
          if (code) selected = code;
        });
      }
      map.on("mouseenter", layer, () => {
        canvas.style.cursor = "pointer";
      });
      map.on("mouseleave", layer, () => {
        canvas.style.cursor = "";
      });
    }
    mapReady = true;
  });
  return () => {
    map?.remove();
    map = undefined;
  };
});
</script>

<svelte:window onpointerdown={onWindowPointer} onkeydown={onWindowKey} />

<div class="mm" class:mm-list-open={listOpen} class:mm-has-sel={sel !== null} class:mm-near={near} class:mm-near-min={near && nearMin}>
  <div class="mm-map" bind:this={container} role="region" aria-label="Map of migration routes">
    {#if noWebgl}
      <p class="mm-nomap">This browser can't draw the map (it needs WebGL). The birds are still listed.</p>
    {/if}
  </div>
  <!-- Filters: a pill per question, showing only its heading; the options drop down. -->
  <div class="mm-pills" role="group" aria-label="Filters" bind:this={pillsEl}>
    <div class="mm-pill-wrap">
      <button type="button" class="mm-pill mm-pill-near" class:mm-pill-on={near} aria-pressed={near} aria-label="Arriving near me" title="Arriving near me" onclick={toggleNear}>
        <svg class="mm-pin" viewBox="0 0 24 24" aria-hidden="true">
          <circle cx="12" cy="12" r="6.5"></circle>
          <circle cx="12" cy="12" r="1.6"></circle>
          <path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3"></path>
        </svg>
        <span><span class="mm-near-long">Arriving near</span><span class="mm-near-short">Near</span> me</span>
      </button>
    </div>
    <!-- The bar: on wide screens its pills sit in the row as they are (display: contents); on
         phones it is the frosted box at the top, as wide as its pills, with the bird count -->
    <div class="mm-bar">
      <!-- Phones: the count opens the list of these birds (and closes it) -->
      <button
        type="button"
        class="mm-bar-n"
        aria-expanded={near ? !nearMin : listOpen}
        aria-controls={near ? undefined : "mm-grid"}
        aria-label={(near ? !nearMin : listOpen) ? "Hide the list of birds" : `Show the ${shown.length} birds as a list`}
        title={(near ? !nearMin : listOpen) ? "Hide the list" : "Show the list"}
        onclick={() => {
          openMenu = null;
          if (near) nearMin = !nearMin;
          else listOpen = !listOpen;
        }}
      >
        <!-- A peek at the list: three of its birds' faces, then the count -->
        {#if !(near ? !nearMin : listOpen)}
          <span class="mm-bar-faces" aria-hidden="true">
            {#each faces as b (b.code)}
              {#if b.photo}
                <img src={b.photo.url} alt="" decoding="async" />
              {:else}
                <span class="mm-bar-face bird-icon-{b.kind}"><KindIcon kind={b.kind} /></span>
              {/if}
            {/each}
          </span>
        {/if}
        <span class="mm-bar-text">
          {#if near ? !nearMin : listOpen}
            <span class="mm-bar-num">Close</span>
          {:else}
            {#key shown.length}<span class="mm-bar-num">{shown.length}</span>{/key}
            <span class="mm-bar-word">birds</span>
          {/if}
        </span>
        <svg class="mm-bar-icon" viewBox="0 0 24 24" aria-hidden="true">
          {#if near ? !nearMin : listOpen}<path d="M6 6l12 12M18 6L6 18"></path>{:else}<path d="M6 9l6 6 6-6"></path>{/if}
        </svg>
      </button>
    <!-- Phones: "Where" is the glass list the Districts page uses for its states -->
    <div class="mm-pill-wrap mm-where-glass">
      <GlassSelect
        class={`mm-gpill${where !== "IN" ? " mm-gpill-on" : ""}`}
        label="Where"
        heading="State"
        value={where}
        options={[{ value: "IN", label: "All of India" }, ...places.map((p) => ({ value: p.code, label: p.name }))]}
        onchange={(v) => setWhere(v)}
      />
    </div>
    <div class="mm-pill-wrap mm-where-menu">
      <button
        type="button"
        class="mm-pill"
        class:mm-pill-on={where !== "IN"}
        data-menu="where"
        aria-expanded={openMenu === "where"}
        aria-controls="mm-menu-where"
        aria-label={`Where: ${place?.name ?? "All of India"}`}
        title={place?.name ?? "All of India"}
        onclick={() => toggleMenu("where")}
      >
        <svg class="mm-pin" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11Z"></path>
          <circle cx="12" cy="10" r="2.4"></circle>
        </svg>
        <span class="mm-pill-k">Where</span>
        <span class="mm-pill-v">{place?.name ?? "All of India"}</span>
        <svg class="mm-chevron" viewBox="0 0 12 12" aria-hidden="true"><path d="M2.5 4.5 6 8l3.5-3.5"></path></svg>
      </button>
      {#if openMenu === "where"}
        <div class="mm-menu mm-menu-long" id="mm-menu-where" role="menu" aria-label="Where">
          <div class="mm-menu-top">
            <input
              class="mm-search"
              type="search"
              placeholder="Search states"
              aria-label="Search states"
              autocomplete="off"
              bind:value={placeQuery}
              bind:this={searchEl}
              onkeydown={onSearchKey}
            />
            <button type="button" class="mm-menu-all" role="menuitemradio" aria-checked={where === "IN"} onclick={() => choose(() => setWhere("IN"))}>
              All of India
            </button>
          </div>
          {#each foundPlaces as p (p.code)}
            <button type="button" class="mm-place" role="menuitemradio" aria-checked={where === p.code} onclick={() => choose(() => setWhere(p.code))}>
              {p.name}
            </button>
          {:else}
            <p class="mm-none">No state matches “{placeQuery.trim()}”</p>
          {/each}
        </div>
      {/if}
    </div>
    <div class="mm-pill-wrap">
      <button
        type="button"
        class="mm-pill"
        class:mm-pill-on={recentDays !== 30}
        data-menu="when"
        aria-expanded={openMenu === "when"}
        aria-controls="mm-menu-when"
        aria-label={`When: ${whenLabel}`}
        title={whenLabel}
        onclick={() => toggleMenu("when")}
      >
        <span class="mm-pill-k">When</span>
        <span class="mm-pill-v"><span class="mm-when-last">{"Last "}</span>{recentDays} days</span>
        <svg class="mm-chevron" viewBox="0 0 12 12" aria-hidden="true"><path d="M2.5 4.5 6 8l3.5-3.5"></path></svg>
      </button>
      {#if openMenu === "when"}
        <div class="mm-menu" id="mm-menu-when" role="menu" aria-label="When">
          {#each [7, 30] as const as d (d)}
            <button type="button" role="menuitemradio" aria-checked={recentDays === d} onclick={() => choose(() => setDays(d))}>
              Last {d} days
            </button>
          {/each}
        </div>
      {/if}
    </div>
    <div class="mm-pill-wrap">
      <button
        type="button"
        class="mm-pill"
        class:mm-pill-on={moving !== "all"}
        data-menu="moving"
        aria-expanded={openMenu === "moving"}
        aria-controls="mm-menu-moving"
        aria-label={`This week: ${MOVING_LABEL[moving]}`}
        title={MOVING_LABEL[moving]}
        onclick={() => toggleMenu("moving")}
      >
        <span class="mm-pill-k">This week</span>
        <span class="mm-pill-v">{MOVING_LABEL[moving].replace(/ now$/, "")}{#if moving !== "all"}<span class="mm-when-last">{" now"}</span>{/if}</span>
        <svg class="mm-chevron" viewBox="0 0 12 12" aria-hidden="true"><path d="M2.5 4.5 6 8l3.5-3.5"></path></svg>
      </button>
      {#if openMenu === "moving"}
        <div class="mm-menu" id="mm-menu-moving" role="menu" aria-label="This week">
          {#each ["all", "arriving", "leaving"] as const as m (m)}
            <button type="button" role="menuitemradio" aria-checked={moving === m} onclick={() => choose(() => setMoving(m))}>
              {MOVING_LABEL[m]}
            </button>
          {/each}
        </div>
      {/if}
    </div>
    <!-- Phones: with any filter on, a delete button at the bar's end clears them all -->
    {#if filtered}
      <button type="button" class="mm-clear" aria-label="Clear all filters" title="Clear filters" onclick={clearFilters}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3"></path></svg>
      </button>
    {/if}
    </div>
  </div>
  <!-- The birds: a panel on the map's left edge; it folds to its heading. -->
  <section class="mm-birds" aria-label="Birds" bind:this={birdsEl}>
    {#if near}
      <ArrivingNear {kind} onfile={showNear} onclose={closeNear} folded={nearMin} onfold={() => (nearMin = !nearMin)} />
    {:else}
    <div class="mm-list">
      <div class="mm-birds-head">
        <div>
          <h2>{shown.length} {kind === "all" ? "migrants" : KIND_PLURAL[kind].toLowerCase()}{moving === "all" ? "" : ` ${moving}`}{place ? ` in ${place.name}` : ""}</h2>
        </div>
        <button
          type="button"
          class="mm-fold"
          aria-expanded={listOpen}
          aria-controls="mm-grid"
          aria-label={listOpen ? "Hide the list of birds" : "Show the list of birds"}
          onclick={() => (listOpen = !listOpen)}
        >
          <svg class="mm-chevron" viewBox="0 0 12 12" aria-hidden="true"><path d="M2.5 4.5 6 8l3.5-3.5"></path></svg>
          <svg class="mm-fold-x" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"></path></svg>
        </button>
      </div>
      {#if listOpen}
        <!-- The search box; with a bird picked it shows its name. Typing starts a new search
             (the name is selected on focus, so it is typed over); × clears both. -->
        <div class="mm-search-row">
        <div class="mm-bird-search">
          <input
            class="mm-search"
            class:mm-search-sel={sel !== null}
            type="search"
            placeholder="Search birds"
            aria-label={sel ? `Selected: ${sel.name}. Type to search birds` : "Search birds"}
            autocomplete="off"
            value={sel ? sel.name : birdQuery}
            oninput={(e) => {
              birdQuery = e.currentTarget.value;
              selected = null;
            }}
            onfocus={(e) => {
              if (sel) e.currentTarget.select();
            }}
          />
          {#if sel || birdQuery}
            <button
              type="button"
              class="mm-search-clear"
              aria-label={sel ? "Clear the selected bird" : "Clear the search"}
              title={sel ? "Clear selection" : "Clear search"}
              onclick={() => {
                selected = null;
                birdQuery = "";
              }}
            >
              <svg viewBox="0 0 12 12" aria-hidden="true"><path d="M3 3l6 6M9 3l-6 6"></path></svg>
            </button>
          {/if}
        </div>
          <!-- Phones: shows or hides the chips; the dot says some are on -->
          <button
            type="button"
            class="mm-filter-btn"
            class:mm-filter-on={FLAGS.some((f) => flags[f.key])}
            aria-expanded={chipsOpen}
            aria-controls="mm-chips"
            aria-label="Filters"
            title="Filters"
            onclick={() => (chipsOpen = !chipsOpen)}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 5h18l-7 8.5V19l-4 2v-7.5z"></path></svg>
          </button>
        </div>
        <div class="mm-chips" class:mm-chips-open={chipsOpen} id="mm-chips" role="group" aria-label="Filter birds">
          {#each FLAGS as f (f.key)}
            <button
              type="button"
              class="mm-chip"
              aria-pressed={flags[f.key]}
              title={f.title}
              disabled={!flags[f.key] && flagCount[f.key] === 0}
              onclick={() => (flags = { ...flags, [f.key]: !flags[f.key] })}
            >
              {f.label} <span class="mm-chip-n">{flagCount[f.key]}</span>
            </button>
          {/each}
        </div>
      {/if}
      <!-- Names only; the type is the icon, and the rest is on the map's card. The picked
           bird's icon pulses, as its dots do on the map. -->
      <div class="mm-grid" id="mm-grid" bind:this={listEl} hidden={!listOpen}>
        {#each shown as b (b.code)}
          <button
            type="button"
            class="bird"
            aria-pressed={b.code === selected}
            data-code={b.code}
            title={`${KIND_LABEL[b.kind]} · in India ${monthRuns(inIndiaMonths(b)) || "rarely"}`}
            onclick={() => pick(b.code)}
          >
            <span class="bird-icon bird-icon-{b.kind}"><KindIcon kind={b.kind} /></span>
            <span class="bird-name">{b.name}</span>
            {#if b === sel && selAway}<span class="bird-away">away</span>{/if}
            {#if b === sel && selNoData}<span class="bird-away">no data</span>{/if}
            <span class="visually-hidden">
              , {KIND_LABEL[b.kind]}{b === sel && selAway ? `, away from India in ${MONTH_LONG[month - 1]}` : ""}{b === sel && selNoData ? `, no data for ${MONTH_LONG[month - 1]}` : ""}
            </span>
          </button>
        {:else}
          <p class="mm-none">
            {birdQuery.trim() ? `No bird matches “${birdQuery.trim()}”` : moving !== "all" && seasons === "error"
                ? "Couldn't load the arrival dates. Try again later."
                : moving !== "all"
                  ? `No birds here are usually ${moving} this week`
                  : "No birds for these filters"}
          </p>
        {/each}
      </div>
    </div>
    {/if}
  </section>
  <!-- A picked bird's preview: a second window beside the list, under the filters. -->
  {#if sel}
    <aside class="mm-prev" class:mm-prev--homes={homesShown} class:mm-prev--min={prevMin} aria-label="Selected bird" bind:this={prevEl}>
      {#if prevMin}
        <!-- Folded: just the name; a tap opens the card again -->
        <button type="button" class="mm-prev-mini" aria-label={`Show the card for the ${sel.name}`} onclick={() => (prevMin = false)}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 15l6-6 6 6"></path></svg>
          <span>{sel.name}</span>
        </button>
      {/if}
      <!-- Phones: fold the card away to see the map; the × unpicks the bird -->
      <button type="button" class="mm-hide" aria-label="Hide the card" title="Hide" onclick={() => (prevMin = true)}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6"></path></svg>
      </button>
      <button type="button" class="mm-close" aria-label="Close" title="Close" onclick={() => (selected = null)}>×</button>
      <!-- The card's content; it scrolls when the screen is short -->
      <div
        class="mm-prev-in"
        bind:this={prevInEl}
        onscroll={(e) => {
          const el = e.currentTarget;
          prevSlide = el.scrollLeft > el.clientWidth / 2 ? 1 : 0;
        }}
      >
      <figure class="mm-photo">
        {#if sel.photo}
          <!-- The same photo, blurred, fills the space round a letterboxed one: frosted glass
               in the photo's own colours instead of a grey band -->
          <img class="mm-photo-glass" src={sel.photo.url} alt="" aria-hidden="true" decoding="async" />
          <button type="button" class="mm-photo-open" aria-label={`View the photo of the ${sel.name} larger`} title="View larger" onclick={() => photoDialog?.showModal()}>
            <img
              class="mm-photo-main"
              src={sel.photo.url}
              width={sel.photo.width}
              height={sel.photo.height}
              alt={`${sel.name} (${sel.sci})`}
              title={`Photo: ${sel.photo.credit}`}
              decoding="async"
            />
          </button>
        {:else}
          <div class="mm-nophoto">No photo yet</div>
        {/if}
      </figure>
      {#if sel.photo}
        <!-- The photo viewer: the large photo over a dimmed, blurred page, with its credit.
             Esc, the × or a click outside the photo closes it. -->
        <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions (Esc closes a dialog already) -->
        <dialog
          class="mm-viewer"
          bind:this={photoDialog}
          aria-label={`Photo of the ${sel.name}`}
          onclick={(e) => {
            if (e.target === e.currentTarget) photoDialog?.close();
          }}
        >
          <figure>
            <img src={sel.photo.large} alt={`${sel.name} (${sel.sci})`} decoding="async" />
            <figcaption><strong>{sel.name}</strong> · Photo: {sel.photo.credit}</figcaption>
          </figure>
          <button type="button" class="mm-viewer-close" aria-label="Close the photo" onclick={() => photoDialog?.close()}>×</button>
        </dialog>
      {/if}
      <div class="mm-prev-body">
        <!-- The name with its type's icon; the type is in the tooltip and for screen readers -->
        <h2 class="mm-prev-name">{sel.name}</h2>
        {#if selAway}
          <p class="mm-away-note">
            Away from India in {MONTH_LONG[month - 1]}
          </p>
        {:else if selNoData}
          <p class="mm-away-note">Too few records to place it in {MONTH_LONG[month - 1]}</p>
        {/if}
        <!-- Its grounds, in a box like the dates': a summer and a winter card in their map
             colours, named only (one card for a bird with one range); clicking a card draws or
             hides that ground. With no grounds, the box says why. -->
        <div class="mm-grounds" class:mm-grounds--none={!sel.grounds}>
        {#if sel.grounds}
          <ul class="mm-gcards" aria-label="Its grounds">
            {#if sel.grounds === "two"}
              <li>
                <button type="button" class="mm-gcard mm-gcard-breeding" aria-pressed={groundOn("breeding")}
                  title={groundOn("breeding") ? "Hide its breeding ground" : "Show its breeding ground"}
                  onclick={() => pickGround("breeding")}>
                  <span class="mm-gdot" aria-hidden="true"></span>Breeding ground
                </button>
              </li>
              <li>
                <button type="button" class="mm-gcard mm-gcard-nonbreeding" aria-pressed={groundOn("nonbreeding")}
                  title={groundOn("nonbreeding") ? "Hide its winter ground" : "Show its winter ground"}
                  onclick={() => pickGround("nonbreeding")}>
                  <span class="mm-gdot" aria-hidden="true"></span>Winter ground
                </button>
              </li>
            {:else}
              <li class="mm-gcard-wide">
                <button type="button" class="mm-gcard mm-gcard-resident" aria-pressed={groundOn("resident")}
                  title={groundOn("resident") ? "Hide where it lives" : "Show where it lives"}
                  onclick={() => pickGround("resident")}>
                  <span class="mm-gdot" aria-hidden="true"></span>Where it lives
                </button>
              </li>
            {/if}
          </ul>
          {#if homesState === "loading"}
            <p class="mm-count-note" role="status"><Loader size="sm" label="Loading its grounds…" /></p>
          {:else if homesState === "error"}
            <p class="mm-count-note">Couldn't load its grounds. Try again later.</p>
          {/if}
        {:else}
          <p class="mm-grounds-err"><strong>No grounds or route</strong></p>
          <p class="mm-grounds-why" title={sel.pathReason ?? undefined}>{shortReason(sel.pathReason)}</p>
        {/if}
        </div>
        <!-- Side by side: its usual arrival and departure (on its species page, "Where and
             when"), and the species page itself -->
        <div class="mm-actions">
          <a class="cbtn cbtn--outline mm-details" href={`/species/${sel.code}/#when`}>
            Arrival &amp; departure
          </a>
          <a class="cbtn cbtn--primary mm-details" href={`/species/${sel.code}/`}>
            See details <span class="cbtn__arrow" aria-hidden="true">→</span>
          </a>
        </div>
      </div>
      </div>
      {#if sel.photo}
        <!-- Phones: which slide shows; a tap goes to the other -->
        <div class="mm-slides" aria-label="Card pages">
          <button type="button" aria-pressed={prevSlide === 0} onclick={() => showSlide(0)}>Details</button>
          <button type="button" aria-pressed={prevSlide === 1} onclick={() => showSlide(1)}>Photo</button>
        </div>
      {/if}
    </aside>
  {/if}
  <!-- The map key and the type filter: the icon of each type with how many of its birds were
       seen (each a button that shows only that type). -->
    <div class="mm-key" role="group" aria-label="Migrant type" bind:this={keyEl}>
      <div class="mm-key-head">
        <p class="mm-key-title">Migrant type</p>
      </div>
      <ul>
        <li>
          <button
            type="button"
            class="mm-key-row"
            aria-pressed={kind === "all"}
            title="Show all migrant types"
            onclick={() => setKind("all")}
          >
            <span class="mm-key-all" aria-hidden="true"></span>
            <span class="mm-key-label">All migrants</span>
            <span class="mm-key-short">All</span>
            {#if seen}<span class="mm-key-n" title="Birds seen">{seenAll}</span>{/if}
          </button>
        </li>
        {#each KINDS as k (k)}
          <li>
            <button
              type="button"
              class="mm-key-row"
              aria-pressed={kind === k}
              title={kind === k ? "Show all types" : `Show only ${KIND_PLURAL[k].toLowerCase()}`}
              onclick={() => setKind(kind === k ? "all" : k)}
            >
              <KindIcon kind={k} />
              <span class="mm-key-label">{KIND_PLURAL[k]}</span>
              <span class="mm-key-short">{KIND_SHORT[k]}</span>
              {#if seen}<span class="mm-key-n" title="Birds seen">{seenByKind[k]}</span>{/if}
            </button>
          </li>
        {/each}
      </ul>
    </div>
</div>

<style>
  /* The whole page under the header is the map; the filters, the bird list and a bird's card
     float on it. Full-bleed: the box reaches both screen edges. */
  .mm {
    --gap: var(--space-2);
    --panel-w: 17rem;
    --pill-h: 40px;
    /* Where things right of the list panel start */
    --beside: var(--gap);
    position: relative;
    height: calc(100dvh - var(--header-h));
    margin-inline: calc(50% - 50vw);
    overflow: hidden;
  }
  .mm-list-open {
    --beside: calc(var(--panel-w) + 2 * var(--gap));
  }
  /* The filters: three pills centred along the top of the map, each showing its choice; a pill
     opens its options. The same inset both sides keeps them clear of the list on the left. */
  .mm-pills {
    position: absolute;
    top: var(--gap);
    left: calc(var(--panel-w) + 2 * var(--gap));
    right: calc(var(--panel-w) + 2 * var(--gap));
    z-index: 4;
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    gap: var(--space-2);
    pointer-events: none; /* the map stays draggable between the pills */
  }
  .mm-pill-wrap {
    position: relative;
    pointer-events: auto;
  }
  /* A phone or tablet showing the laptop layout ("Desktop site"): the filters wrap to two
     centred rows, the bird's card drops below both, and the zoom and "all of India" buttons
     leave the top for the bottom right, just left of the Migrant type key, so nothing meets.
     Real laptops (a mouse or trackpad) keep the layout as it was. */
  @media (min-width: 60rem) and (pointer: coarse) {
    .mm-pills {
      right: var(--gap);
      gap: var(--space-1) var(--space-2);
    }
    .mm .mm-prev {
      top: calc(var(--gap) * 2 + var(--space-1) + var(--pill-h) * 2);
      max-height: calc(100% - var(--gap) * 3 - var(--space-1) - var(--pill-h) * 2);
    }
    .mm :global(.maplibregl-ctrl-top-right) {
      top: auto;
      right: calc(15rem + 2 * var(--gap) - 10px); /* the key's width; MapLibre adds 10px of margin */
      bottom: calc(var(--gap) + 1.75rem); /* level with the key's foot */
    }
  }
  .mm-bar {
    display: contents;
  }
  /* Laptop keeps its own "Where" list; phones use the glass one */
  .mm-where-glass {
    display: none;
  }
  .mm-bar-n,
  .mm-filter-btn,
  .mm-slides,
  .mm-hide {
    display: none;
  }
  .mm-search-row {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .mm-search-row .mm-bird-search {
    flex: 1;
    min-width: 0;
  }
  .mm-pill {
    min-height: var(--pill-h);
    padding: 0 0.85rem;
    border-radius: 999px;
    border: 1.5px solid var(--color-border-strong);
    background: var(--color-background);
    color: var(--color-text);
    font: 600 0.9rem/1 var(--font-text);
    display: inline-flex;
    align-items: center;
    gap: var(--space-2);
    white-space: nowrap;
    cursor: pointer;
    box-shadow: 0 1px 4px rgb(0 0 0 / 0.15);
  }
  .mm-near-short {
    display: none;
  }
  /* The filter's name, quiet, then its choice */
  .mm-pill-k {
    font-weight: 400;
    opacity: 0.75;
  }
  .mm-pill-v {
    max-width: 11rem;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .mm-pill:hover,
  .mm-pill[aria-expanded="true"] {
    border-color: var(--color-text);
  }
  /* A filter that isn't at its default is filled, so a changed filter shows at a glance. */
  .mm-pill-on {
    background: var(--yellow);
    border-color: var(--yellow);
    color: var(--ink);
  }
  .mm-pill-on:hover,
  .mm-pill-on[aria-expanded="true"] {
    border-color: var(--ink);
  }
  .mm-pill-on .mm-pill-k {
    opacity: 0.8;
  }
  .mm-pin,
  .mm-chevron {
    flex: none;
    fill: none;
    stroke: currentColor;
    stroke-linecap: round;
    stroke-linejoin: round;
  }
  .mm-pin {
    width: 1.05rem;
    height: 1.05rem;
    stroke-width: 1.8;
  }
  .mm-chevron {
    width: 0.75rem;
    height: 0.75rem;
    stroke-width: 1.6;
    transition: transform 0.15s;
  }
  .mm-pill[aria-expanded="true"] .mm-chevron {
    transform: rotate(180deg);
  }
  .mm-menu {
    position: absolute;
    top: calc(100% + var(--space-1));
    left: 0;
    min-width: 13rem;
    max-width: min(20rem, 80vw);
    padding: var(--space-1);
    display: flex;
    flex-direction: column;
    background: var(--color-background);
    border: 1.5px solid var(--color-text);
    border-radius: 0; /* flat, like the bird list and the key */
  }
  /* The places list scrolls edge to edge: no inner padding, square rows. */
  .mm-menu-long {
    padding: 0;
    min-width: 11rem;
    max-width: min(15rem, 80vw);
    max-height: min(18rem, 45vh);
    overflow-y: auto;
    overscroll-behavior: contain;
    scroll-padding-top: 76px; /* clear of the pinned search box and "All of India" row */
    /* Frosted glass, like the bird list and the key */
    background: color-mix(in srgb, var(--color-background) 72%, transparent);
    -webkit-backdrop-filter: blur(14px) saturate(1.4);
    backdrop-filter: blur(14px) saturate(1.4);
  }
  .mm-menu-long button {
    flex-shrink: 0;
    border-radius: 0;
    min-height: 32px;
    font-size: 0.85rem;
  }
  .mm-menu button {
    all: unset;
    box-sizing: border-box;
    display: flex;
    align-items: center;
    gap: var(--space-2);
    min-height: 40px;
    padding: 0 var(--space-3) 0 1.75rem;
    position: relative;
    border-radius: 0;
    font-size: 0.9rem;
    cursor: pointer;
  }
  .mm-menu button:hover {
    background: var(--color-surface);
  }
  .mm-menu button[aria-checked="true"] {
    font-weight: 700;
  }
  .mm-menu button[aria-checked="true"]::before {
    content: "✓";
    position: absolute;
    left: 0.6rem;
  }
  .mm-menu button:disabled {
    opacity: 0.45;
    cursor: not-allowed;
  }
  .mm-menu button:focus-visible,
  .mm-pill:focus-visible {
    outline: 3px solid var(--color-focus);
    outline-offset: 2px;
  }
  /* The search box and "All of India" stay pinned while the states, in alternate solid
     shades, scroll under them. */
  .mm-menu-top {
    position: sticky;
    top: 0;
    z-index: 1;
    display: flex;
    flex-direction: column;
    background: color-mix(in srgb, var(--color-background) 85%, transparent);
    -webkit-backdrop-filter: blur(10px);
    backdrop-filter: blur(10px); /* states scrolling under it blur out */
    border-bottom: 1px solid var(--color-border);
  }
  .mm-search {
    box-sizing: border-box;
    margin: var(--space-2) var(--space-2) var(--space-1);
    min-height: 36px;
    padding: 0 var(--space-2);
    border: 1px solid var(--color-border-strong);
    border-radius: 0;
    background: var(--color-background);
    color: var(--color-text);
    font: inherit;
    font-size: 0.9rem;
  }
  .mm-search:focus-visible {
    outline: 3px solid var(--color-focus);
    outline-offset: 0;
  }
  .mm-none {
    margin: 0;
    padding: var(--space-3);
    color: var(--color-text-soft);
    font-size: 0.85rem;
  }
  /* Zebra rows in flat, solid shades: mint on every other state, a deeper mint on hover */
  .mm-menu .mm-place:nth-child(odd) {
    background: color-mix(in srgb, var(--color-surface) 70%, transparent);
  }
  .mm-menu .mm-menu-all:hover,
  .mm-menu .mm-place:hover {
    background: var(--color-surface-hover);
  }
  .mm-map {
    position: absolute;
    inset: 0;
  }
  .mm-nomap {
    padding: var(--space-4);
    color: var(--color-text-muted);
  }
  /* A picked bird's preview: a second window right of the list, under the filters, with a
     photo, names, type, its year in India and a way to the species page. */
  /* The same size whichever bird it shows: the photo frame is fixed (a short screen can
     squeeze the card, and then it scrolls). */
  .mm-prev {
    --prev-w: 17rem;
    --photo-h: 12rem;
    position: absolute;
    top: calc(var(--gap) * 2 + var(--pill-h));
    left: var(--beside);
    z-index: 3;
    display: flex;
    flex-direction: column;
    width: var(--prev-w);
    max-height: calc(100% - var(--gap) * 3 - var(--pill-h));
    box-sizing: border-box;
    /* A flat rectangle: square corners, a thin edge, no shadow; frosted mint, like the list */
    background: color-mix(in srgb, var(--color-surface) 72%, transparent);
    -webkit-backdrop-filter: blur(14px) saturate(1.4);
    backdrop-filter: blur(14px) saturate(1.4);
    border: 1px solid var(--color-border-strong);
    border-radius: 0;
  }
  .mm-prev-in {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
    overflow-y: auto;
    overscroll-behavior: contain;
  }
  .mm-list {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
  }
  .mm-close {
    position: absolute;
    top: var(--space-1);
    right: var(--space-1);
    z-index: 1;
    width: 36px;
    height: 36px;
    border: 0;
    border-radius: 0;
    /* Frosted glass over the photo, like the card */
    background: color-mix(in srgb, var(--color-background) 55%, transparent);
    -webkit-backdrop-filter: blur(10px) saturate(1.4);
    backdrop-filter: blur(10px) saturate(1.4);
    font-size: 1.3rem;
    line-height: 1;
    color: var(--color-text);
    cursor: pointer;
  }
  .mm-close:hover {
    background: color-mix(in srgb, var(--color-background) 80%, transparent);
  }
  .mm-prev p {
    margin: 0;
  }
  /* The whole photo, never cropped (a crop can cut off the bird's head); round a tall or wide
     one, the same photo blurred like frosted glass, not a grey band. */
  .mm-photo {
    flex: none;
    position: relative;
    margin: 0;
    height: var(--photo-h);
    overflow: hidden;
  }
  .mm-photo img,
  .mm-nophoto {
    display: block;
    width: 100%;
    height: 100%;
  }
  .mm-photo-glass {
    position: absolute;
    inset: 0;
    object-fit: cover;
    filter: blur(18px) saturate(1.3);
    opacity: 0.8;
    transform: scale(1.15); /* hides the blur's soft edge */
  }
  .mm-photo-main {
    position: relative;
    object-fit: contain;
    background: transparent;
  }
  /* The photo is a button that opens the viewer; a magnifier cursor says so */
  .mm-photo-open {
    all: unset;
    position: relative;
    display: block;
    width: 100%;
    height: 100%;
    cursor: zoom-in;
  }
  .mm-photo-open:focus-visible {
    outline: 3px solid var(--color-focus);
    outline-offset: -3px;
  }
  /* The viewer: the photo as large as the screen allows, on a dark frosted backdrop */
  .mm-viewer {
    max-width: min(92vw, 80rem);
    max-height: 92vh;
    padding: 0;
    border: 0;
    border-radius: 0;
    background: transparent;
    overflow: visible;
  }
  .mm-viewer::backdrop {
    background: rgb(14 27 22 / 0.7);
    -webkit-backdrop-filter: blur(10px);
    backdrop-filter: blur(10px);
  }
  .mm-viewer figure {
    margin: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: var(--space-2);
  }
  .mm-viewer img {
    display: block;
    max-width: min(92vw, 80rem);
    max-height: calc(92vh - 3rem);
    width: auto;
    height: auto;
    object-fit: contain;
  }
  .mm-viewer figcaption {
    color: #fff;
    font-size: 0.85rem;
    text-align: center;
  }
  .mm-viewer-close {
    position: fixed;
    top: var(--space-3);
    right: var(--space-3);
    width: 44px;
    height: 44px;
    border: 0;
    border-radius: 0;
    background: color-mix(in srgb, #fff 25%, transparent);
    -webkit-backdrop-filter: blur(10px);
    backdrop-filter: blur(10px);
    color: #fff;
    font-size: 1.6rem;
    line-height: 1;
    cursor: pointer;
  }
  .mm-viewer-close:hover {
    background: color-mix(in srgb, #fff 40%, transparent);
  }
  .mm-viewer-close:focus-visible {
    outline: 3px solid var(--color-accent);
    outline-offset: 2px;
  }
  .mm-nophoto {
    background: transparent;
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 0.85rem;
    color: var(--color-text-soft);
  }
  .mm-prev-body {
    flex: 1 0 auto;
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    padding: 0.625rem var(--space-3) var(--space-3);
    font-size: 0.9rem;
    text-align: center;
  }
  .mm-prev-name {
    margin: 0;
    font-weight: 600;
    font-size: 1.25rem;
    line-height: 1.25;
  }
  /* Room for the grounds' details */
  .mm-prev--homes {
    --photo-h: 7rem;
  }
  .mm-actions {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: var(--space-2);
    margin-top: var(--space-1);
  }
  .mm-details {
    --cbtn-height: 40px;
    min-width: 0;
    padding: 6px 8px;
    font-size: 0.82rem;
    line-height: 1.2;
    text-align: center;
    white-space: normal; /* "Arrival & departure" may take two lines in half the card */
  }



  /* The bird list: a panel on the map's left edge, full height; folded, just its heading. */
  .mm-birds {
    position: absolute;
    top: var(--gap);
    left: var(--gap);
    z-index: 3;
    width: var(--panel-w);
    max-height: calc(100% - 2 * var(--gap));
    box-sizing: border-box;
    display: flex;
    flex-direction: column;
    /* Frosted glass: the map shows through, blurred, so the panel sits on it without hiding it */
    background: color-mix(in srgb, var(--color-background) 72%, transparent);
    -webkit-backdrop-filter: blur(14px) saturate(1.4);
    backdrop-filter: blur(14px) saturate(1.4);
    border: 1px solid var(--color-border-strong);
    border-radius: 0; /* flat, square-cornered panel, as in the design language */
  }
  .mm-list-open .mm-birds {
    bottom: var(--gap);
  }
  /* The title centred in the panel: an empty column the width of the fold button on the left
     balances the button on the right. */
  .mm-birds-head {
    display: grid;
    grid-template-columns: 36px 1fr 36px;
    align-items: center;
    gap: var(--space-2);
    padding: var(--space-2) var(--space-1);
    font-size: 0.85rem;
    text-align: center;
  }
  .mm-birds-head > div {
    grid-column: 2;
  }
  .mm-list-open .mm-birds-head {
    border-bottom: 1px solid var(--color-border);
  }
  .mm-birds-head h2 {
    margin: 0 0 2px;
    font-size: 1.05rem;
  }
  .mm-fold {
    flex: none;
    width: 36px;
    height: 36px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border: 0;
    border-radius: 0;
    background: transparent;
    color: var(--color-text);
    cursor: pointer;
  }
  .mm-fold-x,
  .mm-clear {
    display: none;
  }
  .mm-fold:hover {
    background: var(--color-surface);
  }
  .mm-fold[aria-expanded="true"] .mm-chevron {
    transform: rotate(180deg);
  }
  .mm-grid {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    overflow-x: hidden; /* long names end in an ellipsis instead */
    overscroll-behavior: contain;
    padding: var(--space-1);
  }
  .mm-grid[hidden] {
    display: none;
  }
  .bird {
    all: unset;
    box-sizing: border-box;
    width: 100%; /* a button only takes its content's width; this one fills the row */
    cursor: pointer;
    display: flex;
    align-items: center;
    gap: var(--space-2);
    padding: 0.4rem var(--space-3);
    border: 1.5px solid transparent;
    border-radius: 0;
    font-size: 0.9rem;
    font-weight: 600;
  }
  .bird:hover {
    background: var(--color-surface);
  }
  .bird[aria-pressed="true"] {
    background: var(--color-text);
    color: var(--color-background);
  }
  /* The list's search box, under its heading, with its clear button inside on the right */
  /* The species page's chips (Endemic, Threatened, SoIB), under the search; they wrap. */
  .mm-chips {
    display: flex;
    flex-wrap: wrap;
    gap: 0.35rem;
    margin: var(--space-2) var(--space-2) 0;
  }
  .mm-chip {
    min-height: 32px;
    padding: 0 0.7em;
    border-radius: 999px;
    border: 1.5px solid var(--color-border-strong);
    background: var(--color-background);
    color: var(--color-text);
    font: 600 0.8125rem/1 var(--font-text);
    display: inline-flex;
    align-items: center;
    gap: 0.4em;
    white-space: nowrap;
    cursor: pointer;
    transition:
      background-color 0.15s ease,
      border-color 0.15s ease;
  }
  .mm-chip:hover:not(:disabled) {
    border-color: var(--color-text-muted);
    background: var(--color-surface-hover);
  }
  .mm-chip[aria-pressed="true"] {
    border-color: var(--color-accent);
    box-shadow: inset 0 0 0 1px var(--color-accent);
  }
  .mm-chip:disabled {
    opacity: 0.45;
    cursor: default;
  }
  .mm-chip-n {
    color: var(--color-text-muted);
    font-variant-numeric: tabular-nums;
  }
  .mm-chip[aria-pressed="true"] .mm-chip-n {
    font-weight: 800;
  }
  .mm-bird-search {
    position: relative;
    margin: var(--space-2) var(--space-2) 0;
  }
  .mm-bird-search .mm-search {
    display: block;
    width: 100%;
    margin: 0;
    padding-right: 2.25rem;
  }
  /* The browser's own clear button: ours replaces it */
  .mm-bird-search .mm-search::-webkit-search-cancel-button {
    appearance: none;
  }
  /* Showing the picked bird: its name in bold */
  .mm-search-sel {
    font-weight: 600;
  }
  .mm-search-clear {
    position: absolute;
    top: 50%;
    right: 4px;
    transform: translateY(-50%);
    width: 28px;
    height: 28px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border: 0;
    border-radius: 0;
    background: transparent;
    color: var(--color-text-soft);
    cursor: pointer;
  }
  .mm-search-clear:hover {
    background: var(--color-surface);
    color: var(--color-text);
  }
  .mm-search-clear:focus-visible {
    outline: 3px solid var(--color-focus);
    outline-offset: 0;
  }
  .mm-search-clear svg {
    width: 12px;
    height: 12px;
    fill: none;
    stroke: currentColor;
    stroke-width: 1.8;
    stroke-linecap: round;
  }
  /* The picked bird's icon pulses: a ring of its type's colour grows out and fades, as its
     dots do on the map (same 1.4 s beat) */
  .bird-icon {
    position: relative;
    display: inline-flex;
    flex: none;
  }
  .bird-icon-winter { --pulse: var(--color-kind-winter); }
  .bird-icon-summer { --pulse: var(--color-kind-summer); }
  .bird-icon-passage { --pulse: var(--color-kind-passage); }
  .bird-icon-within { --pulse: var(--color-kind-within); }
  .bird[aria-pressed="true"] .bird-icon {
    animation: bird-bump 1.4s infinite;
  }
  .bird[aria-pressed="true"] .bird-icon::after {
    content: "";
    position: absolute;
    inset: -3px;
    border-radius: 50%;
    border: 2px solid var(--pulse);
    animation: bird-pulse 1.4s ease-out infinite;
    pointer-events: none;
  }
  /* The map dots' bump: up and back over the first 45% of the beat, then still */
  @keyframes bird-bump {
    0%,
    45%,
    100% {
      transform: scale(1);
      animation-timing-function: ease-in-out;
    }
    22% {
      transform: scale(1.25);
      animation-timing-function: ease-in-out;
    }
  }
  @keyframes bird-pulse {
    from {
      transform: scale(0.8);
      opacity: 0.9;
    }
    to {
      transform: scale(1.9);
      opacity: 0;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .bird[aria-pressed="true"] .bird-icon {
      animation: none;
    }
    .bird[aria-pressed="true"] .bird-icon::after {
      animation: none;
      opacity: 0;
    }
  }
  /* The picked bird, kept in the list in a month it is away */
  .bird-away {
    flex: none;
    font-size: 0.72rem;
    font-weight: 400;
    opacity: 0.75;
  }
  /* Last 7 days / last 30 days, for the picked bird's sightings */
  /* The grounds box: like the dates box. Each card wears its map colour as a thick top edge
     and a light tint (summer teal, winter blue, all-year orange), so it matches the map's key. */
  /* The two ground cards sit straight in the bird card, no box round them; only the
     no-grounds message keeps a box (below) */
  .mm-grounds {
    display: flex;
    flex-direction: column;
    gap: var(--space-1);
  }
  .mm-gcards {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: var(--space-2);
    margin: 0;
    padding: 0;
    list-style: none;
  }
  /* Each card is a button: before the grounds are drawn it draws just that one; after, it
     switches that ground on the map on (filled with its colour) or off (white, quiet). */
  .mm-gcard {
    --g: var(--color-text);
    box-sizing: border-box;
    width: 100%;
    height: 100%;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    min-width: 0;
    padding: var(--space-2) var(--space-1);
    background: color-mix(in srgb, var(--g) 12%, var(--color-background));
    border: 1px solid var(--g);
    border-radius: 0;
    color: var(--color-text);
    font: inherit;
    font-weight: 600;
    font-size: 0.85rem;
    line-height: 1.25;
    text-align: center;
    cursor: pointer;
  }
  .mm-gcard:hover {
    background: color-mix(in srgb, var(--g) 22%, var(--color-background));
  }
  .mm-gcard[aria-pressed="true"] {
    background: color-mix(in srgb, var(--g) 30%, var(--color-background));
    box-shadow: inset 0 0 0 1px var(--g);
  }
  .mm-gcards:has([aria-pressed="true"]) .mm-gcard[aria-pressed="false"],
  .mm-prev--homes .mm-gcard[aria-pressed="false"] {
    background: var(--color-background);
    color: var(--color-text-muted);
  }
  .mm-gcard:focus-visible {
    outline: 3px solid var(--color-focus);
    outline-offset: 2px;
  }
  .mm-gcard-breeding {
    --g: var(--color-kind-summer);
  }
  .mm-gcard-nonbreeding {
    --g: var(--color-kind-winter);
  }
  .mm-gcard-resident {
    --g: var(--color-kind-within);
  }
  .mm-gcard-wide {
    grid-column: 1 / -1;
  }
  /* The ground's colour dot: phones only (below) */
  .mm-gdot {
    display: none;
  }
  /* No grounds: the reason, as an error, in the same box */
  .mm-grounds--none {
    padding: var(--space-2);
    border: 1px solid;
    border-radius: 0;
    align-items: center;
    gap: var(--space-1);
    text-align: center;
    border-color: var(--color-notable);
    background: var(--color-notable-tint);
  }
  .mm-prev .mm-grounds-err {
    color: var(--color-notable);
    font-size: 0.8rem;
  }
  .mm-prev .mm-grounds-why {
    color: var(--color-text-muted);
    font-size: 0.75rem;
    line-height: 1.3;
  }
  .mm-away-note {
    margin: 0 0 var(--space-2);
    font-size: 0.82rem;
    font-weight: 600;
    color: var(--color-text-soft);
  }
  .bird-name {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .mm-close:focus-visible,
  .mm-fold:focus-visible,
  .bird:focus-visible {
    outline: 3px solid var(--color-focus);
    outline-offset: 2px;
  }

  /* The home button between the zoom buttons: MapLibre's button box, our frame icon */
  .mm :global(.mm-home svg) {
    display: block;
    width: 18px;
    height: 18px;
    margin: auto;
    fill: none;
    stroke: #333;
    stroke-width: 2;
    stroke-linecap: round;
    stroke-linejoin: round;
  }

  /* The map key: bottom right, clear of the attribution line */
  .mm-key {
    position: absolute;
    right: var(--gap);
    bottom: calc(var(--gap) + 1.75rem);
    z-index: 2;
    width: 15rem;
    box-sizing: border-box;
    padding: var(--space-2) var(--space-2) var(--space-1);
    /* Frosted glass, like the bird list */
    background: color-mix(in srgb, var(--color-background) 72%, transparent);
    -webkit-backdrop-filter: blur(14px) saturate(1.4);
    backdrop-filter: blur(14px) saturate(1.4);
    border: 1px solid var(--color-border-strong);
    border-radius: 0; /* flat, like the bird list */
    font-size: 0.85rem;
  }
  /* The title, and a Clear button once a type is picked */
  .mm-key-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-2);
    min-height: 1.6rem;
    margin: 0 0 var(--space-1) var(--space-1);
  }
  .mm-key-title {
    margin: 0;
    font-weight: 600;
  }
  /* "All migrants": the four type colours in one dot */
  .mm-key-all {
    flex: none;
    width: 1rem;
    height: 1rem;
    border-radius: 50%;
    background: conic-gradient(
      var(--color-kind-winter) 0 25%,
      var(--color-kind-summer) 0 50%,
      var(--color-kind-passage) 0 75%,
      var(--color-kind-within) 0
    );
  }
  .mm-key ul {
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .mm-key-row {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    width: 100%;
    min-height: 1.9rem;
    padding: 0 var(--space-1);
    border: 0;
    border-radius: 0;
    background: none;
    color: var(--color-text);
    font: inherit;
    text-align: left;
  }
  button.mm-key-row {
    cursor: pointer;
  }
  button.mm-key-row:hover {
    background: var(--color-surface, rgb(0 0 0 / 0.05));
  }
  /* The picked type: a solid yellow row with ink text, like the other picked filters. The other
     types stay at full strength, since any of them can be picked next. */
  .mm-key-row[aria-pressed="true"],
  button.mm-key-row[aria-pressed="true"]:hover {
    font-weight: 700;
    background: var(--yellow);
    color: var(--ink);
    border-radius: 6px;
  }
  /* The four-colour dot gets an ink ring so it still reads on the yellow */
  .mm-key-row[aria-pressed="true"] .mm-key-all {
    box-shadow: 0 0 0 1.5px var(--ink);
  }
  .mm-key-label {
    flex: 1;
  }
  .mm-key-short {
    display: none;
    flex: 1;
  }
  .mm-key-n {
    font-variant-numeric: tabular-nums;
  }
  /* The hover name tag on a dot */
  :global(.mm-tip .maplibregl-popup-content) {
    padding: 0.55rem 0.75rem;
    border-radius: var(--radius);
    font: 0.82rem/1.35 var(--font-text);
    color: var(--color-text);
    box-shadow: 0 2px 8px rgb(0 0 0 / 0.2);
  }
  /* Bird name across the top; "When" and "Where" labels in a column beside their values */
  :global(.mm-tip-card) {
    display: flex;
    flex-direction: column;
    gap: 0.2rem;
  }
  :global(.mm-tip-name) {
    font-weight: 700;
    font-size: 0.92rem;
    line-height: 1.25;
    margin-bottom: 0.15rem;
  }
  /* The labels share one width, so the values line up */
  :global(.mm-tip-row) {
    display: grid;
    grid-template-columns: 3.2rem 1fr;
    column-gap: 0.5rem;
    align-items: baseline;
  }
  :global(.mm-tip-k) {
    font-size: 0.7rem;
    font-weight: 600;
    letter-spacing: 0.04em;
    text-transform: uppercase;
    color: var(--color-text-muted);
  }
  /* The date and time stay on one line */
  :global(.mm-tip-nowrap) {
    white-space: nowrap;
  }
  :global(.mm-tip-v) {
    font-variant-numeric: tabular-nums;
    overflow-wrap: anywhere;
  }

  /* Phones: the filters take the top row; the list drops below them and starts folded; a
     picked bird's card sits along the bottom. */
  @media (max-width: 48rem) {
    .mm {
      --panel-w: min(17rem, calc(100% - 2 * var(--gap)));
      --beside: var(--gap);
    }
    /* Pinch zooms on a phone: the zoom buttons give their corner to the filters */
    .mm :global(.maplibregl-ctrl-top-right) {
      display: none;
    }
    .mm-pills {
      left: var(--gap);
      right: var(--gap);
      flex-wrap: nowrap;
      gap: 6px;
    }
    .mm-near-long,
    .mm-pill .mm-pin {
      display: none;
    }
    .mm-near-short {
      display: inline;
    }
    .mm-pill-near {
      white-space: nowrap;
    }
    /* Room is short on phones: the choice alone says what the pill is */
    .mm-pill-k {
      display: none;
    }
    .mm-pill-v {
      max-width: 9rem;
    }
    .mm-pill {
      padding: 0 0.7rem;
      font-size: 0.85rem;
      max-width: 100%;
    }
    /* Three pills share one row: the choices shorten before the row overflows */
    .mm-pill-wrap {
      min-width: 0;
    }
    .mm-pill .mm-chevron {
      display: none;
    }
    /* The last pill is near the right edge: its list opens leftwards */
    .mm-pill-wrap:last-child .mm-menu {
      left: auto;
      right: 0;
    }
    .mm-birds {
      top: calc(var(--gap) * 2 + var(--pill-h));
    }
    /* A picked bird's preview leaves the lower part of the map for its route */
    /* A picked bird's preview: a sheet along the bottom, the route above it */
    .mm-prev {
      top: auto;
      left: var(--gap);
      right: var(--gap);
      bottom: var(--gap);
      width: auto;
      max-height: 55%;
      --photo-h: 8rem;
    }
    /* The key becomes a compact strip of short names, above the attribution, and gives way
       to a picked bird's sheet */
    .mm-key {
      left: var(--gap);
      right: auto;
      bottom: calc(var(--gap) + 4.75rem); /* the credits line wraps to three rows on phones */
      width: auto;
      padding: var(--space-1);
      font-size: 0.78rem;
    }
    .mm-key-title,
    .mm-key-label {
      display: none;
    }
    .mm-key-head {
      min-height: 0;
      margin: 0;
    }
    .mm-key-short {
      display: block;
    }
    .mm-key ul {
      display: grid;
      grid-template-columns: repeat(2, auto);
      column-gap: var(--space-2);
    }
    .mm-key-row {
      min-height: 1.6rem;
    }
    .mm-has-sel .mm-key {
      display: none;
    }
  }

  /* Phones and tablets: the filter pills float at the bottom of the screen in a frosted-glass
     bar, as on the species page; their lists open upwards. The list, the key, the credits and
     a picked bird's card all keep clear of the bar. */
  @media (max-width: 59.99rem) {
    .mm {
      --bar-h: calc(var(--pill-h) + 2 * var(--space-2));
      --above-bar: calc(var(--bar-h) + 2 * var(--gap));
    }
    /* The pills' row steps aside: the bar goes to the bottom and "Near me" to the top right,
       each placed on the map itself */
    .mm-pills {
      display: contents;
    }
    /* The bar fits its contents: the count, then the pills, each with its arrow */
    .mm-bar {
      position: absolute;
      z-index: 4;
      left: 50%;
      bottom: max(var(--gap), env(safe-area-inset-bottom));
      transform: translateX(-50%);
      width: max-content;
      max-width: calc(100% - 2 * var(--gap));
      display: flex;
      align-items: center;
      gap: 4px;
      box-sizing: border-box;
      padding: var(--space-2);
      border-radius: 6px;
      box-shadow: 0 10px 30px rgb(0 0 0 / 0.35);
      pointer-events: auto;
    }
    /* How many birds the filters leave, as a yellow capsule above the bar's right end: a peek
       of three birds' faces, the count, and an arrow up that says it opens. The number pops
       when the filters change it. */
    .mm-bar-n {
      position: absolute;
      right: 0;
      bottom: calc(100% + var(--space-2));
      display: inline-flex;
      align-items: center;
      gap: 0.5rem;
      height: 2.75rem;
      padding: 0 0.7rem 0 0.3rem;
      border: 2px solid var(--color-accent);
      border-radius: 999px;
      box-shadow: 0 6px 18px rgb(0 0 0 / 0.35);
      background: var(--color-accent);
      color: var(--color-on-accent);
      font: 700 1rem/1 var(--font-text);
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
      cursor: pointer;
    }
    .mm-bar-n[aria-expanded="true"] {
      padding-left: 0.85rem;
    }
    .mm-bar-n:hover,
    .mm-bar-n[aria-expanded="true"] {
      border-color: var(--ink);
    }
    .mm-bar-n:focus-visible {
      outline: 3px solid var(--color-focus);
      outline-offset: 2px;
    }
    .mm-bar-faces {
      display: flex;
    }
    .mm-bar-faces > img,
    .mm-bar-face {
      flex: none;
      width: 2rem;
      height: 2rem;
      box-sizing: border-box;
      border: 2px solid var(--color-accent);
      border-radius: 50%;
      background: var(--color-background);
      object-fit: cover;
      object-position: center 30%;
    }
    .mm-bar-face {
      display: grid;
      place-items: center;
      padding: 0.3rem;
    }
    .mm-bar-faces > :not(:first-child) {
      margin-left: -0.7rem;
    }
    .mm-bar-text {
      display: inline-flex;
      align-items: baseline;
      gap: 0.25rem;
    }
    .mm-bar-num {
      display: inline-block;
      animation: mm-pop 0.35s ease-out;
    }
    .mm-bar-word {
      font-size: 0.75rem;
      font-weight: 600;
    }
    .mm-bar-icon {
      width: 1rem;
      height: 1rem;
      fill: none;
      stroke: currentColor;
      stroke-width: 2.6;
      stroke-linecap: round;
      stroke-linejoin: round;
    }
    @keyframes mm-pop {
      0% { transform: scale(1.45); }
      100% { transform: scale(1); }
    }
    @media (prefers-reduced-motion: reduce) {
      .mm-bar-num {
        animation: none;
      }
    }
    /* The list: hidden until the count opens it, then a sheet over the map from the top to
       just above the bar */
    .mm-birds {
      display: none;
    }
    .mm-list-open .mm-birds {
      display: flex;
      z-index: 5;
      top: var(--gap);
      left: var(--gap);
      right: var(--gap);
      bottom: calc(var(--above-bar) + 2.75rem);
      width: auto;
      max-height: none;
    }
    .mm-list-open:not(.mm-near) .mm-key,
    .mm-list-open:not(.mm-near) .mm-pills .mm-pill-wrap:first-child {
      display: none;
    }
    /* "Near me": a compact card centred above the bar, like a picked bird's, with a fold button
       beside its ×; folded, only its heading shows */
    .mm-near .mm-birds,
    .mm-near.mm-list-open .mm-birds {
      display: flex;
      top: auto;
      left: 50%;
      right: auto;
      bottom: calc(var(--above-bar) + 2.75rem); /* clear of the count above the bar */
      transform: translateX(-50%);
      width: min(20rem, calc(100% - 2 * var(--gap)));
      height: min(24rem, 52%);
      max-height: none;
      border-radius: 14px;
    }
    .mm-near-min .mm-birds,
    .mm-near-min.mm-list-open .mm-birds {
      height: auto;
      border-radius: 999px;
    }
    /* A picked bird's card takes that place; the Near me card comes back when it closes */
    .mm-near.mm-has-sel .mm-birds {
      display: none;
    }
    /* "Where" as the shared glass list, its button a pill like the others */
    .mm-where-menu {
      display: none;
    }
    .mm-where-glass {
      display: block;
    }
    .mm-where-glass :global(.mm-gpill) {
      display: inline-flex;
      align-items: center;
      gap: 0.4rem;
      max-width: 100%;
      min-height: var(--pill-h);
      padding: 0 0.7rem;
      border: 1.5px solid var(--color-border-strong);
      border-radius: 999px;
      background: transparent;
      color: var(--color-text);
      font: 600 0.85rem/1 var(--font-text);
      white-space: nowrap;
    }
    .mm-where-glass :global(.mm-gpill .gsel__value) {
      max-width: 9rem;
    }
    /* The same down arrow as the other pills */
    .mm-where-glass :global(.mm-gpill)::after {
      content: "";
      flex: none;
      width: 0.4rem;
      height: 0.4rem;
      margin-top: -0.2rem;
      border-right: 1.6px solid currentColor;
      border-bottom: 1.6px solid currentColor;
      transform: rotate(45deg);
    }
    .mm-where-glass :global(.mm-gpill-on) {
      background: var(--yellow);
      border-color: var(--yellow);
      color: var(--ink);
    }
    .mm-where-glass :global(.mm-gpill:focus-visible) {
      outline: 3px solid var(--color-focus);
      outline-offset: 2px;
    }
    /* The filter button beside the search, and the chips it shows */
    .mm-filter-btn {
      position: relative;
      flex: none;
      display: grid;
      place-items: center;
      width: 2.5rem;
      height: 2.5rem;
      padding: 0;
      border: 1.5px solid var(--color-border-strong);
      border-radius: 999px;
      background: transparent;
      color: var(--color-text);
      cursor: pointer;
    }
    .mm-filter-btn svg {
      width: 1.1rem;
      height: 1.1rem;
      fill: none;
      stroke: currentColor;
      stroke-width: 2;
      stroke-linejoin: round;
    }
    .mm-filter-btn[aria-expanded="true"] {
      border-color: var(--color-accent);
      box-shadow: inset 0 0 0 1px var(--color-accent);
    }
    .mm-filter-on::after {
      content: "";
      position: absolute;
      top: 2px;
      right: 2px;
      width: 0.55rem;
      height: 0.55rem;
      border-radius: 50%;
      background: var(--color-accent);
    }
    .mm-chips:not(.mm-chips-open) {
      display: none;
    }
    .mm-filter-btn {
      margin: var(--space-2) var(--space-2) 0 0;
    }
    /* Curved edges on everything floating on the map, phones only (laptop stays square) */
    .mm-bar,
    .mm-birds,
    .mm-key,
    .mm-menu,
    .mm-prev {
      border-radius: 14px;
    }
    /* Their own content scrolls inside, so these can clip to the curve */
    .mm-birds,
    .mm-key,
    .mm-prev {
      overflow: hidden;
    }
    .mm-pill .mm-chevron {
      display: block;
    }
    /* One frosted glass for everything floating on the map: the species page's filter bar */
    .mm-bar,
    .mm-birds,
    .mm-key,
    .mm-menu,
    .mm-prev {
      border: 1px solid rgb(255 255 255 / 0.14);
      background: color-mix(in srgb, var(--color-background) 55%, transparent);
      -webkit-backdrop-filter: blur(18px) saturate(1.4);
      backdrop-filter: blur(18px) saturate(1.4);
    }
    .mm-pill {
      background: transparent;
    }
    .mm-menu {
      top: auto;
      bottom: calc(100% + var(--space-2) + var(--space-1));
    }
    .mm-birds {
      top: var(--gap);
    }
    .mm-list-open .mm-birds {
      bottom: var(--above-bar);
    }
    .mm-prev {
      top: var(--gap);
      max-height: calc(100% - var(--gap) - var(--above-bar));
    }
    .mm-key {
      bottom: calc(var(--above-bar) + 1.75rem);
    }
    .mm :global(.maplibregl-ctrl-bottom-left) {
      bottom: calc(var(--bar-h) + var(--gap));
    }
    /* The credits' "i" clears the count circle */
    .mm :global(.maplibregl-ctrl-bottom-right) {
      bottom: calc(var(--bar-h) + var(--gap) + 2.75rem + var(--space-2));
    }
    /* A picked bird's card takes the space above the bar: the circle gives way */
    .mm-has-sel .mm-bar-n {
      display: none;
    }
    /* "Near me": its own pill at the map's top right, the focus icon and its name */
    .mm-pills .mm-pill-wrap:first-child {
      position: absolute;
      z-index: 4;
      top: var(--gap);
      right: var(--gap);
    }
    .mm-pills .mm-pill-near {
      border-color: rgb(255 255 255 / 0.14);
      background: color-mix(in srgb, var(--color-background) 85%, transparent);
      box-shadow: 0 6px 18px rgb(0 0 0 / 0.35);
    }
    .mm-pills .mm-pill-near.mm-pill-on {
      background: var(--yellow);
      border-color: var(--yellow);
    }
    .mm-pills .mm-pill-near .mm-pin {
      display: block;
    }
    .mm-pills .mm-near-long {
      display: none;
    }
    .mm-pills .mm-near-short {
      display: inline;
    }    /* The menus open from inside the bar's glass, where they can't blur the map themselves:
       a denser background keeps them readable */
    .mm-bar .mm-menu {
      background: color-mix(in srgb, var(--color-background) 92%, transparent);
    }
  }
  @media (max-width: 48rem) {
    .mm-birds {
      top: calc(var(--gap) * 2 + var(--pill-h));
    }
    .mm-prev {
      top: auto;
      bottom: var(--above-bar);
      max-height: 55%;
    }
    /* The list leaves the right edge to "Near me" and the type key under it */
    .mm {
      --panel-w: min(17rem, calc(100% - 3 * var(--gap) - 6.5rem));
    }
  }
  /* Phones and tablets: the migrant-type key sits at the top right, under "Near me", its
     types one under another */
  @media (max-width: 59.99rem) {
    .mm-key,
    .mm-has-sel .mm-key {
      display: block;
      top: calc(var(--gap) * 2 + var(--pill-h));
      right: var(--gap);
      bottom: auto;
      left: auto;
      width: auto;
      padding: var(--space-1);
      font-size: 0.78rem;
    }
    .mm-key-title,
    .mm-key-label {
      display: none;
    }
    .mm-key-short {
      display: block;
    }
    .mm-key-head {
      min-height: 0;
      margin: 0;
    }
    .mm-key ul {
      display: flex;
      flex-direction: column;
    }
    .mm-key-row {
      min-height: 1.75rem;
    }
    /* The types only: the title is hidden on phones */
    .mm-key-head {
      display: none;
    }
    .mm-key,
    .mm-has-sel .mm-key {
      display: flex;
      flex-direction: column;
    }
    /* ...but not over the open list */
    .mm-list-open:not(.mm-near) .mm-key {
      display: none;
    }
  }
  /* Phones and tablets: a smaller card whose inside swipes sideways: the details first, then
     the photo. Two small tabs at the bottom say which shows and go to the other. */
  @media (max-width: 59.99rem) {
    .mm-prev,
    .mm-has-sel .mm-prev {
      height: min(10rem, 40%);
      max-height: none;
    }
    /* A compact inside: the close button a small round one in the corner, the name clear of
       it, the ground buttons and the two links in tidy rows above the tabs */
    .mm-close {
      top: 6px;
      right: 6px;
      width: 28px;
      height: 28px;
      border-radius: 50%;
      font-size: 1.05rem;
    }
    /* Under the name, two rows of small buttons of one fixed height, in a 2x2 grid with
       the same gap across and down */
    .mm-prev-in > .mm-prev-body {
      gap: 0.35rem;
      padding: 0.5rem 0.5rem 2.3rem;
      font-size: 0.8rem;
    }
    .mm-prev-body > .mm-grounds,
    .mm-prev-body > .mm-actions {
      flex: none;
    }
    .mm-gcards > li {
      display: flex;
    }
    .mm-grounds > .mm-gcards {
      flex: 1;
    }
    .mm-prev-name {
      padding-inline: 1.75rem;
      font-size: 1rem;
    }
    .mm-gcards {
      gap: 0.35rem;
    }
    /* The four buttons as one tidy 2x2 set. The ground buttons are standard outline
       buttons, the same cut-corner shape, edge and text as "Arrival & departure"; only a
       small dot in the ground's colour tells them apart. A shown ground fills with a
       light wash of its colour. */
    .mm-gcard {
      position: relative;
      isolation: isolate;
      flex-direction: row;
      gap: 0.35rem;
      height: 2rem;
      min-height: 0;
      padding: 0 0.35rem;
      border: 0;
      box-shadow: none;
      background: none;
      color: var(--cbtn-line);
      font-size: 0.72rem;
      font-weight: 600;
      line-height: 1.2;
    }
    .mm-gcard::before,
    .mm-gcard::after {
      content: "";
      position: absolute;
      z-index: -1;
    }
    .mm-gcard::before {
      --c: var(--cbtn-cut);
      inset: 0;
      background: var(--cbtn-line);
      clip-path: polygon(var(--c) 0, 100% 0, 100% calc(100% - var(--c)), calc(100% - var(--c)) 100%, 0 100%, 0 var(--c));
    }
    .mm-gcard::after {
      --c: calc(var(--cbtn-cut) - var(--cbtn-border) * 0.586);
      inset: var(--cbtn-border);
      background: var(--cbtn-surface);
      clip-path: polygon(var(--c) 0, 100% 0, 100% calc(100% - var(--c)), calc(100% - var(--c)) 100%, 0 100%, 0 var(--c));
    }
    .mm-gcard:hover,
    .mm-gcard[aria-pressed="true"],
    .mm-gcards:has([aria-pressed="true"]) .mm-gcard[aria-pressed="false"],
    .mm-prev--homes .mm-gcard[aria-pressed="false"] {
      background: none;
      box-shadow: none;
    }
    .mm-gcard[aria-pressed="true"]::after {
      background: color-mix(in srgb, var(--g) 28%, var(--cbtn-surface));
    }
    .mm-gdot {
      display: block;
      flex: none;
      width: 0.5rem;
      height: 0.5rem;
      border-radius: 50%;
      background: var(--g);
    }
    .mm-actions {
      gap: 0.35rem;
      margin-top: 0;
    }
    .mm-details {
      --cbtn-height: 2rem;
      height: 2rem;
      min-height: 0;
      gap: 0.35rem;
      padding: 0 0.35rem;
      font-size: 0.72rem;
      letter-spacing: 0;
      text-transform: none;
      line-height: 1.2;
    }
    .mm-slides {
      bottom: 6px;
    }
    /* Hide: a round button beside the ×, the same size */
    .mm-hide {
      position: absolute;
      top: 6px;
      right: 40px;
      z-index: 1;
      display: grid;
      place-items: center;
      width: 28px;
      height: 28px;
      padding: 0;
      border: 0;
      border-radius: 50%;
      background: color-mix(in srgb, var(--color-background) 55%, transparent);
      -webkit-backdrop-filter: blur(10px) saturate(1.4);
      backdrop-filter: blur(10px) saturate(1.4);
      color: var(--color-text);
      cursor: pointer;
    }
    .mm-hide svg,
    .mm-prev-mini svg {
      width: 1rem;
      height: 1rem;
      fill: none;
      stroke: currentColor;
      stroke-width: 2.4;
      stroke-linecap: round;
      stroke-linejoin: round;
    }
    .mm-prev-name {
      padding-inline: 0.25rem 3.6rem;
      text-align: left;
    }
    /* Folded: a small tab with the name and an arrow up; the × stays to unpick the bird */
    .mm-prev--min,
    .mm-has-sel .mm-prev--min {
      height: auto;
      width: auto;
      max-width: calc(100% - 2 * var(--gap));
      flex-direction: row;
      align-items: center;
      border-radius: 999px;
    }
    .mm-prev--min .mm-prev-in,
    .mm-prev--min .mm-slides,
    .mm-prev--min .mm-hide {
      display: none;
    }
    .mm-prev--min .mm-close {
      position: static;
      flex: none;
      margin-right: 6px;
    }
    .mm-prev-mini {
      flex: 1;
      min-width: 0;
      display: flex;
      align-items: center;
      gap: 0.4rem;
      height: 2.5rem;
      padding: 0 0.5rem 0 0.85rem;
      border: 0;
      background: none;
      color: var(--color-text);
      font: 600 0.85rem/1 var(--font-text);
      cursor: pointer;
    }
    .mm-prev-mini span {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
  }
  /* Phones: the card is a small one centred above the bar, not the full width */
  @media (max-width: 48rem) {
    .mm-prev,
    .mm-has-sel .mm-prev {
      left: 50%;
      right: auto;
      width: min(14rem, calc(100% - 2 * var(--gap)));
      transform: translateX(-50%);
    }
  }
  @media (max-width: 59.99rem) {
    .mm-prev-in {
      flex-direction: row;
      overflow-x: auto;
      overflow-y: hidden;
      scroll-snap-type: x mandatory;
      overscroll-behavior-x: contain;
      scrollbar-width: none;
    }
    .mm-prev-in::-webkit-scrollbar {
      display: none;
    }
    .mm-prev-in > .mm-prev-body {
      order: -1;
      flex: 0 0 100%;
      box-sizing: border-box;
      overflow-y: auto;
      padding-bottom: 2.5rem; /* room for the tabs */
      scroll-snap-align: start;
    }
    .mm-prev-in > .mm-photo {
      flex: 0 0 100%;
      height: auto;
      scroll-snap-align: start;
    }
    /* No photo: no second slide */
    .mm-prev-in:not(:has(.mm-photo-main)) > .mm-photo {
      display: none;
    }
    .mm-slides {
      position: absolute;
      left: 50%;
      bottom: var(--space-2);
      z-index: 1;
      transform: translateX(-50%);
      display: flex;
      gap: 2px;
      padding: 2px;
      border-radius: 999px;
      background: color-mix(in srgb, var(--color-background) 70%, transparent);
      -webkit-backdrop-filter: blur(10px);
      backdrop-filter: blur(10px);
    }
    .mm-slides button {
      min-height: 1.6rem;
      padding: 0 0.7rem;
      border: 0;
      border-radius: 999px;
      background: none;
      color: var(--color-text-muted);
      font: 600 0.72rem/1 var(--font-text);
      cursor: pointer;
    }
    .mm-slides button[aria-pressed="true"] {
      background: var(--yellow);
      color: var(--ink);
    }
  }
  /* Phones and tablets: the filter bar sits at the top, its lists opening downwards, with the
     bird count under its right end and "Near me" under its left. The migrant-type key is a
     strip of short names along the bottom; the list and the cards keep clear of both. */
  @media (max-width: 59.99rem) {
    .mm {
      --key-h: 2.4rem;
      --above-key: calc(var(--key-h) + 2 * var(--gap));
      --below-bar: calc(max(var(--gap), env(safe-area-inset-top)) + var(--bar-h) + var(--space-2));
    }
    .mm-bar {
      top: max(var(--gap), env(safe-area-inset-top));
      bottom: auto;
    }
    .mm-bar-n {
      top: calc(100% + var(--space-2));
      bottom: auto;
    }
    .mm-has-sel .mm-bar-n {
      display: inline-flex;
    }
    .mm-menu {
      top: calc(100% + var(--space-2) + var(--space-1));
      bottom: auto;
    }
    /* "Near me" at the bottom right, just above the key strip; it gives way while a card
       (a picked bird, or Near me's own) or the open list fills that space */
    .mm-pills .mm-pill-wrap:first-child {
      top: auto;
      bottom: var(--above-key);
      left: auto;
      right: var(--gap);
    }
    .mm-has-sel .mm-pills .mm-pill-wrap:first-child,
    .mm-near .mm-pills .mm-pill-wrap:first-child {
      display: none;
    }
    /* The open list sits right under the bar; the yellow count gives way and the list's own
       header button closes it, as a small × in line with the title */
    .mm-list-open .mm-birds {
      top: var(--below-bar);
      bottom: auto;
      height: 55%;
    }
    .mm-list-open:not(.mm-near) .mm-bar-n {
      display: none;
    }
    .mm-fold .mm-chevron {
      display: none;
    }
    .mm-fold-x {
      display: block;
      width: 1rem;
      height: 1rem;
      fill: none;
      stroke: currentColor;
      stroke-width: 2.2;
      stroke-linecap: round;
    }
    .mm-fold {
      width: 32px;
      height: 32px;
      border-radius: 50%;
    }
    .mm-near .mm-birds,
    .mm-near.mm-list-open .mm-birds {
      top: auto;
      bottom: var(--above-key);
    }
    .mm-prev,
    .mm-has-sel .mm-prev {
      top: auto;
      bottom: var(--above-key);
    }
    .mm-key,
    .mm-has-sel .mm-key {
      top: auto;
      bottom: max(var(--gap), env(safe-area-inset-bottom));
      left: 50%;
      right: auto;
      transform: translateX(-50%);
      max-width: calc(100% - 2 * var(--gap));
      flex-direction: row;
    }
    .mm-key ul {
      flex-direction: row;
      gap: 2px;
      overflow-x: auto;
      scrollbar-width: none;
    }
    .mm-key-row {
      gap: 0.3rem;
      width: auto;
      padding: 0 0.45rem;
      white-space: nowrap;
    }
    .mm :global(.maplibregl-ctrl-bottom-left),
    .mm :global(.maplibregl-ctrl-bottom-right) {
      bottom: calc(var(--key-h) + var(--gap) + var(--space-1));
    }
    /* The three filters fit one row inside the bar: tighter pills, "Last" dropped from the
       days, and each choice shortens with an ellipsis only as a last resort */
    .mm-bar > .mm-pill-wrap {
      flex: 0 1 auto;
      min-width: 0;
    }
    .mm-bar .mm-pill,
    .mm-where-glass :global(.mm-gpill) {
      gap: 0.3rem;
      padding: 0 0.6rem;
      font-size: 0.8rem;
    }
    .mm-bar .mm-pill-v,
    .mm-where-glass :global(.mm-gpill .gsel__value) {
      max-width: none;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .mm-when-last {
      display: none;
    }
    /* The days are short: that pill never gives up its text */
    .mm-bar > .mm-pill-wrap:has([data-menu="when"]) {
      flex: none;
    }
    .mm-clear {
      flex: none;
      display: grid;
      place-items: center;
      width: 2.25rem;
      height: 2.25rem;
      padding: 0;
      border: 0;
      border-radius: 50%;
      background: color-mix(in srgb, currentColor 8%, transparent);
      color: var(--color-text);
      cursor: pointer;
    }
    .mm-clear:hover {
      background: color-mix(in srgb, currentColor 16%, transparent);
    }
    .mm-clear:focus-visible {
      outline: 3px solid var(--color-focus);
      outline-offset: 2px;
    }
    .mm-clear svg {
      width: 1.1rem;
      height: 1.1rem;
      fill: none;
      stroke: currentColor;
      stroke-width: 2;
      stroke-linecap: round;
      stroke-linejoin: round;
    }
    /* The credits' "i" sits above the Near me pill */
    .mm :global(.maplibregl-ctrl-bottom-right) {
      bottom: calc(var(--above-key) + var(--pill-h) + var(--space-2));
    }
  }
</style>
