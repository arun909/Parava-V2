<script lang="ts">
/**
 * "Arriving near me", in the Migration map's side panel: asks for the visitor's location, finds
 * their district from the closest eBird hotspot, and lists the birds that usually arrive there
 * about now and the other visitors to expect this month (lib/arriving.ts).
 *
 * The location is only used here in the browser. What is fetched is the hotspot files of the
 * states around it and the district's own file. The district (not the location) is remembered in
 * localStorage. Anyone can pick a district instead, or correct the one found.
 */
import { type HotspotsFile, type MigrantKind, unpackHotspots, week48 } from "@parava/shared";
import { onMount } from "svelte";
import {
  type ArrivingFile,
  type ArrivingRow,
  type ArrivingState,
  arrivingNear,
  CHANCE_LABEL,
  monthOfWeek,
  nearestDistrict,
  statesNear,
} from "../lib/arriving";
import type { DistrictPoint } from "../lib/near";
import { MONTHS, weekDates } from "../lib/weeks";
import GlassSelect from "./GlassSelect.svelte";
import KindIcon from "./KindIcon.svelte";
import Loader from "./Loader.svelte";

const uid = $props.id();

let {
  kind,
  onfile,
  onclose,
  folded = false,
  onfold,
}: {
  /** The map key's type filter, which the lists follow. */
  kind: MigrantKind | "all";
  /** The district's file once it is here; null while there is none. */
  onfile: (file: ArrivingFile | null) => void;
  onclose: () => void;
  /** Phones: the panel is folded to its heading (the Migration page keeps this state). */
  folded?: boolean;
  /** Phones: fold or unfold the panel. */
  onfold?: () => void;
} = $props();

const KEY = "parava:arriving-district";
const DATA = (import.meta.env.PUBLIC_DATA_URL || "/data").replace(/\/$/, "");
/** This week in India. */
const WEEK = week48(new Date(Date.now() + 5.5 * 3_600_000));
const MONTH = monthOfWeek(WEEK);

let status = $state<"ask" | "locating" | "loading" | "ready">("ask");
/** Why the last try failed, in words. */
let problem = $state("");
let file = $state<ArrivingFile | null>(null);
let states = $state<ArrivingState[]>([]);

const lists = $derived.by(() => {
  if (!file) return null;
  return arrivingNear(
    file.birds.filter((b) => kind === "all" || b.kind === kind),
    WEEK,
  );
});

function saved(): string | null {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null; // storage blocked
  }
}

async function getJson<T>(url: string): Promise<T> {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: ${r.status}`);
  return (await r.json()) as T;
}

// Only the last request counts: a district picked while another is on its way wins
let request = 0;

/** Stop with a message: back to the district that was showing, or to the question. */
function fail(message: string) {
  problem = message;
  status = file ? "ready" : "ask";
}

async function load(district: string) {
  const mine = ++request;
  problem = "";
  status = "loading";
  try {
    const f = await getJson<ArrivingFile>(`/near/arriving/${district}.json`);
    if (mine !== request) return;
    file = f;
    status = "ready";
    onfile(f);
    try {
      localStorage.setItem(KEY, district);
    } catch {
      // Not remembered; everything else works
    }
  } catch {
    if (mine === request) fail("Couldn't load that district. Try again.");
  }
}

function locate() {
  if (!("geolocation" in navigator)) {
    fail("Location isn't available in this browser. Pick your district below.");
    return;
  }
  const mine = ++request;
  problem = "";
  status = "locating";
  navigator.geolocation.getCurrentPosition(
    async ({ coords: { latitude: lat, longitude: lon } }) => {
      if (mine !== request) return;
      try {
        const points = await getJson<DistrictPoint[]>("/near/places.json");
        const files = await Promise.all(
          statesNear(points, lat, lon).map((s) =>
            getJson<HotspotsFile>(`${DATA}/hotspots/${s}.json`),
          ),
        );
        if (mine !== request) return;
        const code = nearestDistrict(files.flatMap(unpackHotspots), lat, lon);
        if (!code) {
          fail("You don't seem to be in India. Pick a district to see its birds.");
        } else if (states.length && !states.some((s) => s.districts.some((d) => d[0] === code))) {
          fail("Your district has too few bird reports to say. Pick one close by.");
        } else await load(code);
      } catch {
        if (mine === request) fail("Couldn't find your district. Pick it below.");
      }
    },
    (e) => {
      if (mine !== request) return;
      fail(
        e.code === e.PERMISSION_DENIED
          ? "Location is turned off for this site. Allow it in your browser's site settings and try again, or pick your district below."
          : "Your device couldn't give a location. Try again, or pick your district below.",
      );
    },
    { maximumAge: 600_000, timeout: 15_000 },
  );
}

onMount(() => {
  getJson<ArrivingState[]>("/near/districts.json")
    .then((d) => {
      states = d;
    })
    .catch(() => {});
  const last = saved();
  if (last) load(last);
  return () => {
    request++;
  };
});

/** '2026-12-14' → '14 Dec' */
/** Phones: the notes are behind an "i" button in the heading, shown only when it is opened. */
let infoOpen = $state(false);
const dayMonth = (d: string) => `${Number(d.slice(8, 10))} ${MONTHS[Number(d.slice(5, 7)) - 1]}`;
</script>

{#snippet rows(list: ArrivingRow[])}
  <ul class="an-list">
    {#each list as r (r.bird.code)}
      <li>
        <a class="an-bird" href={`/species/${r.bird.code}/`}>
          {#if r.bird.photo}
            <img
              src={r.bird.photo}
              alt=""
              title={`Photo: ${r.bird.credit}`}
              width="52"
              height="52"
              loading="lazy"
              decoding="async"
            />
          {:else}
            <span class="an-nophoto" aria-hidden="true"></span>
          {/if}
          <span class="an-text">
            <span class="an-name">
              {#if r.bird.kind}<span class="an-kind-in"><KindIcon kind={r.bird.kind} /></span>{/if}
              <span>{r.bird.name}</span>
            </span>
            {#if r.arriveWeek !== null}
              <span class="an-sub">Usually arrives {r.rough ? "around " : ""}{weekDates(r.arriveWeek)}</span>
            {/if}
            <span class="an-sub">
              <span class="an-chance an-{r.chance}">{CHANCE_LABEL[r.chance]}</span>
              {#if r.bird.seen}<span class="an-seen">Reported {dayMonth(r.bird.seen)}</span>{/if}
            </span>
          </span>
          {#if r.bird.kind}<span class="an-kind-end"><KindIcon kind={r.bird.kind} /></span>{/if}
        </a>
      </li>
    {/each}
  </ul>
{/snippet}

<div class="an" class:an-folded={folded}>
  <div class="an-head">
    {#if onfold}
      <!-- Phones: folded, the heading itself opens the panel again -->
      <h2><button type="button" class="an-title" aria-expanded={!folded} onclick={onfold}>Arriving near {file ? file.name : "me"}</button></h2>
    {:else}
      <h2>Arriving near {file ? file.name : "me"}</h2>
    {/if}
    <span class="an-buttons">
      {#if onfold && !folded}
        <button type="button" class="an-info-btn" aria-expanded={infoOpen} aria-controls="{uid}-info" aria-label="About these birds" title="About" onclick={() => (infoOpen = !infoOpen)}>i</button>
      {/if}
      {#if onfold}
        <button type="button" class="an-fold" aria-label={folded ? "Show Arriving near me" : "Hide Arriving near me"} title={folded ? "Show" : "Hide"} onclick={onfold}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d={folded ? "M6 15l6-6 6 6" : "M6 9l6 6 6-6"}></path></svg>
        </button>
      {/if}
      <button type="button" class="an-close" aria-label="Close Arriving near me" title="Close" onclick={onclose}>×</button>
    </span>
  </div>
  <div class="an-body" aria-busy={status === "locating" || status === "loading"}>
    {#if infoOpen}
      <!-- Phones: the notes, opened from the "i" -->
      <div class="an-info" id="{uid}-info">
        {#if !file}<p>Your location stays in your browser; we don't store it.</p>{/if}
        {#if file && file.months[MONTH] === "limited"}<p>Few birding trips here in {MONTHS[MONTH]} in past years: a rough guide only.</p>{/if}
        {#if file}
          <p>
            From eBird reports in {file.years.join("–")}: arrival dates for {file.stateName}, how likely for
            {file.name}. This is the usual pattern, so birds can come early, late or not at all this year.
            <a href={`/districts/${file.district}/`}>{file.name} month by month</a>
          </p>
        {/if}
      </div>
    {/if}
    {#if !file && status === "ask"}
      <p>Turn on your location to see which visiting birds usually reach your district about now.</p>
    {/if}
    <p class="an-status" role="status">
      {#if status === "loading"}<Loader size="sm" label="Loading birds…" />{:else}{status === "locating" ? "Allow location if your browser asks." : problem}{/if}
    </p>
    <div class="an-place">
      <button
        type="button"
        class={file ? "an-again an-phone-off" : "cbtn cbtn--primary an-locate"}
        disabled={status === "locating" || status === "loading"}
        onclick={locate}
      >
        {status === "locating" ? "Finding your district…" : file ? "Use my location" : "Turn on location"}
      </button>
      {#if states.length}
        <div class="an-pick">
          <span id="{uid}-pick">{file ? "Not your district?" : "Or pick your district"}</span>
          <GlassSelect
            class="an-select"
            labelledby="{uid}-pick"
            heading="Districts, by state"
            placeholder="Choose a district"
            value={file?.district ?? ""}
            options={states.flatMap((s) =>
              s.districts.map(([code, name]) => ({ value: code, label: name, group: s.name })),
            )}
            onchange={(code) => {
              if (code) load(code);
            }}
          />
        </div>
      {/if}
      {#if !file}<p class="an-note an-phone-off">Your location stays in your browser; we don't store it.</p>{/if}
    </div>
    {#if file && lists}
      <section aria-labelledby="an-soon">
        <h3 id="an-soon">Arriving now and in the next month</h3>
        {#if lists.soon.length}
          {@render rows(lists.soon)}
        {:else}
          <p class="an-note">
            {file.birds.length === 0
              ? `Too few bird reports from ${file.name} to say.`
              : file.hasWeeks
              ? "No birds usually arrive in this period."
              : `Too few reports from ${file.stateName} to date arrivals.`}
          </p>
        {/if}
      </section>
      <section aria-labelledby="an-expected">
        <h3 id="an-expected">Other visitors expected in {MONTHS[MONTH]}</h3>
        {#if file.months[MONTH] === "none"}
          <p class="an-note">Too few birding trips here in {MONTHS[MONTH]} in past years to say.</p>
        {:else}
          {#if file.months[MONTH] === "limited"}
            <p class="an-note an-phone-off">Few birding trips here in {MONTHS[MONTH]} in past years: a rough guide only.</p>
          {/if}
          {#if lists.expected.length}
            {@render rows(lists.expected)}
          {:else}
            <p class="an-note">No other visitors are regular here this month.</p>
          {/if}
        {/if}
      </section>
      <p class="an-note an-about an-phone-off">
        From eBird reports in {file.years.join("–")}: arrival dates for {file.stateName}, how likely for
        {file.name}. This is the usual pattern, so birds can come early, late or not at all this year.
        <a href={`/districts/${file.district}/`}>{file.name} month by month</a>
      </p>
    {/if}
  </div>
</div>

<style>
  .an {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
    font-size: 0.9rem;
  }
  .an-head {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    gap: var(--space-2);
    padding: var(--space-2) var(--space-1) var(--space-2) var(--space-3);
    border-bottom: 1px solid var(--color-border);
  }
  .an-head h2 {
    margin: 0.4rem 0 2px;
    font-size: 1.05rem;
    line-height: 1.2;
  }
  .an-close {
    flex: none;
    width: 36px;
    height: 36px;
    border: 0;
    border-radius: 50%;
    background: transparent;
    color: var(--color-text);
    font-size: 1.3rem;
    line-height: 1;
    cursor: pointer;
  }
  .an-close:hover {
    background: var(--color-surface);
  }
  .an-buttons {
    flex: none;
    display: flex;
    align-items: center;
    gap: 4px;
  }
  /* The title button has no look of its own; the fold button is for phones only */
  .an-title {
    all: unset;
    cursor: default;
  }
  .an-head h2 {
    min-width: 0;
  }
  .an-fold,
  .an-info-btn,
  .an-kind-end {
    display: none;
  }
  /* Phones and tablets: the panel is a compact card; the fold and close buttons are small
     round ones; folded, only the heading shows, as a tab that opens it again */
  @media (max-width: 59.99rem) {
    .an-head {
      align-items: center;
      padding: 6px 6px 6px var(--space-3);
    }
    .an-head h2 {
      margin: 0;
      font-size: 0.95rem;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .an-title {
      cursor: pointer;
    }
    .an-fold,
    .an-close {
      display: grid;
      place-items: center;
      width: 28px;
      height: 28px;
      padding: 0;
      border: 0;
      border-radius: 50%;
      background: color-mix(in srgb, var(--color-text) 12%, transparent);
      color: var(--color-text);
      font-size: 1.05rem;
      cursor: pointer;
    }
    .an-fold svg {
      width: 1rem;
      height: 1rem;
      fill: none;
      stroke: currentColor;
      stroke-width: 2.4;
      stroke-linecap: round;
      stroke-linejoin: round;
    }
    .an-folded .an-head {
      border-bottom: 0;
    }
    /* Already located: no "Use my location" again; "Not your district?" stays. The notes go
       behind the "i". */
    .an-phone-off {
      display: none !important;
    }
    .an-info-btn {
      display: grid;
      place-items: center;
      width: 28px;
      height: 28px;
      padding: 0;
      border: 0;
      border-radius: 50%;
      background: color-mix(in srgb, var(--color-text) 12%, transparent);
      color: var(--color-text);
      font: 700 0.85rem/1 Georgia, serif;
      font-style: italic;
      cursor: pointer;
    }
    .an-info-btn[aria-expanded="true"] {
      background: var(--yellow);
      color: var(--ink);
    }
    .an-info {
      margin: 0 0 var(--space-2);
      padding: var(--space-2);
      border-radius: 8px;
      background: color-mix(in srgb, var(--color-text) 8%, transparent);
      font-size: 0.78rem;
      line-height: 1.4;
      color: var(--color-text-muted);
    }
    .an-info p {
      margin: 0;
    }
    .an-info p + p {
      margin-top: var(--space-1);
    }
    /* The type icon: at the row's right end, centred on it */
    .an-kind-in {
      display: none;
    }
    .an-kind-end {
      display: grid;
      place-items: center;
      flex: none;
      margin-left: auto;
      padding-left: var(--space-2);
    }
    .an-folded .an-body {
      display: none;
    }
  }
  .an-body {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    overscroll-behavior: contain;
    padding: var(--space-2) var(--space-3) var(--space-3);
  }
  .an-body p {
    margin: 0 0 var(--space-2);
  }
  .an-place {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
  }
  .an-locate {
    --cbtn-height: 40px;
    width: 100%;
    padding: 8px 24px;
    font-size: 0.9rem;
  }
  .an-again {
    align-self: flex-start;
    min-height: 32px;
    padding: 0 0.75rem;
    border: 1px solid var(--color-border-strong);
    border-radius: 999px;
    background: transparent;
    color: var(--color-text);
    font: 600 0.8rem/1 var(--font-text);
    cursor: pointer;
  }
  .an-again:hover:enabled {
    border-color: var(--color-text);
  }
  .an-again:disabled {
    opacity: 0.6;
  }
  .an-pick span {
    display: block;
    margin-bottom: 2px;
    font-size: 0.8rem;
    color: var(--color-text-muted);
  }
  /* Looks like a field; its list is the glass panel (GlassSelect.svelte) */
  .an-pick :global(.an-select) {
    position: relative;
    width: 100%;
    min-height: 36px;
    padding: 0.375rem 2rem 0.375rem 0.75rem;
    border: 1px solid var(--color-border-strong);
    border-radius: 8px;
    background: var(--color-background);
    color: var(--color-text);
  }
  .an-pick :global(.an-select:hover) {
    border-color: var(--color-text);
  }
  .an-pick :global(.an-select:focus-visible) {
    outline: 3px solid var(--color-focus);
    outline-offset: 1px;
  }
  .an-pick :global(.an-select)::after {
    content: "";
    position: absolute;
    top: 50%;
    right: 0.85rem;
    width: 0.4rem;
    height: 0.4rem;
    border: solid var(--color-text-muted);
    border-width: 0 2px 2px 0;
    transform: translateY(-70%) rotate(45deg);
  }
  .an-status:empty {
    display: none;
  }
  .an h3 {
    margin: var(--space-3) 0 var(--space-1);
    font-size: 0.95rem;
  }
  .an-note {
    font-size: 0.8rem;
    color: var(--color-text-muted);
  }
  .an-about {
    margin-top: var(--space-3) !important;
    padding-top: var(--space-2);
    border-top: 1px solid var(--color-border);
  }
  .an-list {
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .an-bird {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    margin-inline: calc(-1 * var(--space-2));
    padding: 0.35rem var(--space-2);
    border-radius: calc(var(--radius) - 2px);
    color: var(--color-text);
    text-decoration: none;
  }
  .an-bird:hover {
    background: var(--color-surface);
  }
  .an-bird:focus-visible,
  .an-close:focus-visible,
  .an-again:focus-visible {
    outline: 3px solid var(--color-focus);
    outline-offset: 0;
  }
  .an-bird img,
  .an-nophoto {
    flex: none;
    width: 52px;
    height: 52px;
    border-radius: calc(var(--radius) - 2px);
    object-fit: cover;
    background: var(--color-surface);
  }
  .an-text {
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .an-name {
    display: flex;
    align-items: center;
    gap: 0.35rem;
    font-weight: 600;
    line-height: 1.2;
  }
  .an-sub {
    font-size: 0.78rem;
    line-height: 1.3;
    color: var(--color-text-muted);
  }
  .an-chance {
    font-weight: 600;
    color: var(--color-text);
  }
  .an-possible {
    font-weight: 400;
    color: inherit;
  }
  .an-seen::before {
    content: "· ";
  }
</style>
