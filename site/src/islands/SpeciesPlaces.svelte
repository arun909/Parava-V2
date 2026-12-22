<script lang="ts">
/**
 * "Best states to see it", under the dial in "Where and when", and where a place is picked for
 * the map, the dial and the boxes. The heading has an "i": this is worked out from past trips.
 * Under it a state, a district and a filter, then one thing at a time:
 *  - nothing picked: the best states to see the bird, as cards, the likeliest first
 *  - a place picked: what is known about it, or why nothing can be said (noPrediction), then its
 *    state's best districts as cards, or the best states when it has none
 * The state and district fields open the shared glass dropdown (GlassSelect.svelte), as on the
 * Districts page.
 */
import { STATE_OCCURRENCES, type StateOccurrence, type WwFile } from "@parava/shared";
import { monthRuns } from "../lib/migration";
import {
  type BirdPlaces,
  bestStates,
  districtsFor,
  noPrediction,
  OCCURRENCE,
  type PlaceState,
  stateOf,
} from "../lib/places";
import { DIAL_COLOURS, oddsWords } from "../lib/when";
import GlassSelect, { type GlassOption } from "./GlassSelect.svelte";

let {
  places,
  states,
  districtStates,
  file,
  years,
  seenNear,
  region = $bindable(""),
  district = $bindable(""),
}: {
  places: BirdPlaces;
  states: { code: string; name: string }[];
  /** Every district, by state. */
  districtStates: PlaceState[];
  /** The bird's sightings, for the states eBird hides it in; null until loaded. */
  file: WwFile | null;
  years: [number, number] | null;
  /** Whether it was seen in or beside the district picked; null when not known. */
  seenNear: boolean | null;
  region?: string;
  district?: string;
} = $props();

let kind = $state<StateOccurrence | "">("");
/** The "All / Resident / …" filter beside the place fields is hidden for now: true brings it back. */
const SHOW_FILTER = false;
/** The "i" by the heading. */
let infoOpen = $state(false);
let infoBox = $state<HTMLElement>();
let body = $state<HTMLElement>();
const uid = $props.id();

const kinds = $derived(
  STATE_OCCURRENCES.map((id) => ({
    id,
    n: places.states.filter((s) => s.occurrence === id).length,
  })).filter((k) => k.n > 0),
);
const stateNames = $derived(new Map(states.map((s) => [s.code, s.name])));
const nameOf = (code: string) => stateNames.get(code) ?? code;
const byState = $derived(new Map(places.states.map((s) => [s.code, s])));
const byDistrict = $derived(new Map(places.districts.map((d) => [d[0], d])));
const allDistricts = $derived(
  districtStates.flatMap((s) => s.districts.map(([code, name]) => ({ code, name }))),
);
const thin = $derived(new Set(districtStates.flatMap((s) => s.thin)));
const districtName = $derived(
  district ? (allDistricts.find((d) => d.code === district)?.name ?? district) : "",
);

/** States of the kind picked, the likeliest first; those with too few trips to tell come last. */
const ranked = $derived(
  places.states
    .filter((s) => !kind || s.occurrence === kind)
    .toSorted(
      (a, b) => Number(a.occurrence === "uncertain") - Number(b.occurrence === "uncertain"),
    ),
);

/** The states for the dropdown: plain names, A to Z, with no "Regular / Irregular / …" headings. */
const stateOptions = $derived<GlassOption[]>([
  { value: "", label: "All of India" },
  ...states
    .toSorted((a, b) => a.name.localeCompare(b.name))
    .map((s) => ({ value: s.code, label: s.name })),
]);
/** The picked state's districts: those with the bird first, best first; then the rest, A to Z. */
const districtOptions = $derived.by<GlassOption[]>(() => {
  if (!region) return [{ value: "", label: "Pick a state first" }];
  const seen = districtsFor(places, region).map((d) => ({
    value: d[0],
    label: d[1],
    group: "Seen here, best first",
  }));
  const have = new Set(seen.map((d) => d.value));
  const rest = (districtStates.find((s) => s.code === region)?.districts ?? [])
    .filter(([code]) => !have.has(code))
    .toSorted((a, b) => a[1].localeCompare(b[1]))
    .map(([code, name]) => ({
      value: code,
      label: name,
      group: seen.length ? "Others" : undefined,
    }));
  return [{ value: "", label: "All districts" }, ...seen, ...rest];
});

/** "1 in 7", or "Under 1 in 1,000". */
const odds = (share: number) => {
  const [lead, n] = oddsWords(share);
  return /than/.test(lead) ? `Under ${n}` : n;
};
const chance = (share: number | null) =>
  share === null ? "Not enough data" : share === 0 ? "Not seen lately" : `${odds(share)} trips`;
const yearsWords = (n: number, of: number) =>
  n === of ? `All ${of} years` : `${n} of ${of} years`;

const top = $derived(region ? districtsFor(places, region) : []);
/** The place picked, as a few questions and answers. */
const facts = $derived.by<{ ask: string; answer: string; note?: string }[]>(() => {
  if (district) {
    const d = byDistrict.get(district);
    if (!d) return [];
    const rank = top.indexOf(d) + 1;
    return [
      {
        ask: "Chance in best month",
        answer: chance(d[3]),
        note: d[4] ? "(rough guide)" : undefined,
      },
      {
        ask: "Place in state",
        answer: `No. ${rank}`,
        note: `of ${top.length}`,
      },
    ];
  }
  const s = byState.get(region);
  if (!s) return [];
  return [
    { ask: "Seen in", answer: yearsWords(s.years, s.of) },
    {
      ask: "Chance all year",
      answer: chance(s.share),
    },
    { ask: "Last seen", answer: String(s.last) },
  ];
});

/** Why nothing can be said about the place picked. */
const oops = $derived(
  region && !facts.length
    ? noPrediction({
        kind: district ? "district" : "state",
        hidden: file?.hidden?.states.includes(region) ?? false,
        thin: thin.has(district),
        seenNear,
        years,
      })
    : null,
);
/** The cards, best first: the districts of the state picked, or states when there are none. Names
 * only, as picking one shows its figures in the dial and the boxes. */
const cards = $derived<{ code: string; name: string; share: number | null }[]>(
  top.length
    ? top.map(([code, name, , share]) => ({ code, name, share }))
    : (kind ? ranked : bestStates(ranked))
        .filter((s) => s.code !== region)
        .map((s) => ({ code: s.code, name: nameOf(s.code), share: s.share })),
);
/** The bars are measured against the likeliest place in the list. */
const topShare = $derived(Math.max(0, ...cards.map((c) => c.share ?? 0)));
/** The panel's heading: the districts of the state picked, or the states. */
const heading = $derived(top.length ? `Best districts in ${nameOf(region)}` : "Best states to see it");
const cardsTitle = $derived(
  top.length
    ? "" // the panel's heading says it
    : region
      ? "Better states to try"
      : kind
        ? `${OCCURRENCE[kind].name}: ${OCCURRENCE[kind].note}`
        : "", // the heading over the panel says it
);

$effect(() => {
  void [region, district, kind];
  body?.scrollTo({ top: 0 });
});

function pickState(code: string) {
  region = code;
  district = "";
}
function pickDistrict(code: string) {
  region = stateOf(code);
  district = code;
}
/** Another kind of state: show the best of those, not the place picked before. */
function pickKind() {
  pickState("");
}
function clearAll() {
  kind = "";
  pickKind();
}
</script>

{#snippet field(id: "state" | "district")}
  <div class="sp-field">
    <span class="sp-label" id={`${uid}-${id}`}>{id === "state" ? "State" : "District"}</span>
    {#if id === "state"}
      <GlassSelect
        labelledby={`${uid}-state`}
        heading="State"
        down
        popClass="sp-pop"
        value={region}
        options={stateOptions}
        onchange={pickState}
      />
    {:else}
      <GlassSelect
        labelledby={`${uid}-district`}
        heading={region ? `Districts of ${nameOf(region)}` : "District"}
        disabled={!region}
        down
        popClass="sp-pop"
        value={district}
        options={districtOptions}
        onchange={(code) => (code ? pickDistrict(code) : pickState(region))}
      />
    {/if}
    <span class="sp-arrow"></span>
  </div>
{/snippet}

<svelte:window
  onclick={(e) => {
    if (infoOpen && !infoBox?.contains(e.target as Node)) infoOpen = false;
  }}
  onkeydown={(e) => {
    if (e.key === "Escape") infoOpen = false;
  }}
/>

<section
  class="sp"
  style:--dial-run={`linear-gradient(to right, ${DIAL_COLOURS.join(", ")})`}
  aria-labelledby="sp-title"
>
  <div class="sp-head">
    <h3 id="sp-title">{heading}</h3>
    <div class="sp-info" bind:this={infoBox}>
      <button
        type="button"
        aria-label="About these predictions"
        aria-expanded={infoOpen}
        aria-controls="sp-info-text"
        onclick={() => (infoOpen = !infoOpen)}>i</button
      >
      <div id="sp-info-text" role="status">
        {#if infoOpen}
          <p>
            <strong>This is an estimate</strong>
            Worked out from past bird trips{years ? ` (${years[0]}–${years[1]})` : ""}. Birds move, so a
            sighting isn't certain.
          </p>
        {/if}
      </div>
    </div>
  </div>
  <!-- The pickers and the list as one table: the pickers its header row -->
  <div class="sp-table theme-light">
  <div class="sp-top">
    <div class="sp-pickers">
      {@render field("state")}
      {@render field("district")}
      {#if SHOW_FILTER && kinds.length > 1}
        <label class="sp-field sp-filter">
          <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2 3h12L9.5 8.5V13l-3-1.5v-3z" /></svg>
          <select aria-label="Filter states by how often it is seen" title="Filter" bind:value={kind} onchange={pickKind}>
            <option value="">All</option>
            {#each kinds as k (k.id)}
              <option value={k.id}>{OCCURRENCE[k.id].name} ({k.n})</option>
            {/each}
          </select>
          <span class="sp-arrow"></span>
        </label>
      {/if}
      <button type="button" class="sp-clear" aria-label={SHOW_FILTER ? "Clear the place and filter" : "Clear the place"} title="Clear" disabled={!region && !kind} onclick={clearAll}>
        <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 4h11M6 4V2.5h4V4M4 4l.6 9.5h6.8L12 4M6.7 6.5v4.5M9.3 6.5v4.5" /></svg>
      </button>
    </div>
  </div>

  <div class="sp-body" bind:this={body}>
      {#if oops}
        <div class="sp-result sp-oops" role="status">
          <p class="visually-hidden">{districtName || nameOf(region)}</p>
          <h4>{oops.title}</h4>
          <p>{oops.note}</p>
        </div>
      {/if}
      <!-- The place's own figures are in the dial and the boxes above, so they aren't repeated here -->
      {#if cards.length}
        {#if cardsTitle}<h4>{cardsTitle}</h4>{/if}
        <!-- A ranked list, best first: each place with a bar for how likely it is seen there.
             States: the share of trips all year; districts: the share in their best month -->
        <ol class="sp-list">
          {#each cards as c, i (c.code)}
            <li>
              <button
                type="button"
                title={`Show ${c.name} on the map`}
                aria-pressed={c.code === district}
                onclick={() => (top.length ? pickDistrict(c.code) : pickState(c.code))}
              >
                <span class="sp-rank" aria-hidden="true">{i + 1}</span>
                <span class="sp-name">{c.name}</span>
                <span class="sp-bar" aria-hidden="true">
                  {#if c.share && topShare}
                    {@const w = (c.share / topShare) * 100}
                    <span style:width={`${w}%`} style:background-size={`${10000 / w}% 100%`}></span>
                  {/if}
                </span>
                <span class="sp-odds">{c.share === null ? "Few trips" : c.share === 0 ? "Not lately" : odds(c.share)}</span>
              </button>
            </li>
          {/each}
        </ol>
      {:else if !region}
        <p>Not enough data to name its best places. Pick a state or district to see it on the map.</p>
      {/if}
  </div>
  </div>
</section>

<style>
  /* The state and district lists, a little smaller on a phone */
  @media (max-width: 59.99rem) {
    :global(.sp-pop) {
      font-size: 0.875rem;
    }
    :global(.sp-pop .glass-pop__option) {
      padding-block: 0.4rem;
    }
  }
  .sp {
    display: flex;
    flex-direction: column;
    box-sizing: border-box;
    margin-top: var(--space-2);
    height: 24rem;
    font-size: 0.95rem;
    line-height: 1.3;
  }
  /* On a laptop it takes exactly the space left under the dial; only its inside scrolls */
  @media (min-width: 64rem) and (min-height: 34rem) {
    .sp {
      flex: 1 1 0;
      min-height: 14rem;
      height: auto;
    }
  }
  .sp :is(button, select, input) {
    margin: 0;
    border: 0;
    background: none;
    color: inherit;
    font: inherit;
  }
  .sp :is(button, select) {
    cursor: pointer;
  }
  .sp :is(h4, p, dl, dd, ul, ol) {
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .sp svg {
    flex: none;
    width: 1rem;
    height: 1rem;
    fill: none;
    stroke: currentColor;
    stroke-width: 1.5;
    stroke-linecap: round;
    stroke-linejoin: round;
  }
  .sp button:focus-visible {
    outline: 2px solid var(--color-focus);
    outline-offset: -2px;
  }
  .sp-field:has(:focus-visible) {
    outline: 3px solid var(--color-focus);
    outline-offset: 0;
  }
  .sp-field :is(input, select):focus {
    outline: none;
  }
  /* The heading above the table, centred, on the dark page; the "i" note opens under it */
  .sp-head {
    position: relative;
    flex: none;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 0.5rem;
    padding: 0 0 0.6rem;
  }
  .sp .sp-head h3 {
    margin: 0;
    font-size: 1.35rem;
    line-height: 1.2;
    text-align: center;
  }
  /* The table's header row: the state and district side by side, sharing the width, the clear
     button after them */
  .sp-pickers {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    width: 100%;
  }
  .sp-pickers .sp-field {
    flex: 1 1 0;
  }
  /* A caution: the accent yellow marks it out from the plain "i" by the dial */
  .sp .sp-info button {
    position: relative;
    display: block;
    width: 1.3rem;
    height: 1.3rem;
    padding: 0;
    border: 1px solid var(--color-on-accent);
    border-radius: 50%;
    background: var(--color-accent);
    color: var(--color-on-accent);
    font-size: 0.75rem;
    font-weight: 700;
    line-height: 1;
  }
  /* Small to look at, still easy to tap */
  .sp-info button::after {
    content: "";
    position: absolute;
    inset: -0.5rem;
  }
  .sp .sp-info p {
    position: absolute;
    z-index: 3;
    top: calc(100% - 0.4rem);
    left: 50%;
    translate: -50%;
    width: min(19rem, calc(100% - 1.5rem));
    box-sizing: border-box;
    padding: var(--space-2) var(--space-3);
    border: 1px solid var(--color-border-strong);
    border-radius: var(--radius);
    background: var(--color-background);
    box-shadow: 0 4px 16px rgb(0 0 0 / 0.15);
    font-size: 0.85rem;
    line-height: 1.4;
  }
  .sp-info strong {
    display: block;
  }
  /* One quiet frame round the pickers and the list; the pickers sit in its header row */
  .sp-table {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
    border: 1px solid var(--color-border);
    border-radius: var(--radius);
    overflow: hidden;
    /* The search and the list: a light panel (.theme-light) on the dark page, in sage, the
       colour round India on the map (its card shows through), as it is about places; the
       header strip above is a shade deeper */
    --color-surface: var(--sage);
    --color-surface-hover: var(--sage-deep);
    --color-border: var(--sage-deep);
    background: var(--color-surface);
    color: var(--color-text);
  }
  .sp-top {
    flex: none;
    display: flex;
    align-items: center;
    padding: 0.6rem;
    background: var(--color-surface-hover);
    border-bottom: 1px solid var(--color-border);
  }
  /* The Districts page's picker cards (DistrictPicker.svelte), shorter: a small capital label
     at the top left, the place under it in bold, a chevron at the right */
  .sp-field {
    position: relative;
    flex: 0 1 10.5rem;
    min-width: 0;
    display: flex;
    align-items: center;
    height: 2.6rem;
    box-sizing: border-box;
    border: 1px solid var(--color-border-strong);
    border-radius: 10px;
    background: var(--color-background);
    font-size: 0.875rem;
  }
  .sp-field:hover {
    border-color: var(--color-text);
  }
  .sp-label {
    position: absolute;
    top: 0.35rem;
    left: 0.7rem;
    color: var(--color-text-muted);
    font-size: 0.625rem;
    font-weight: 600;
    letter-spacing: 0.05em;
    line-height: 1;
    text-transform: uppercase;
    pointer-events: none;
  }
  .sp-field :is(input, select) {
    flex: 1;
    width: 100%;
    min-width: 0;
    height: 100%;
    padding: 0.8rem 1.7rem 0 0.7rem;
    font-weight: 600;
    text-overflow: ellipsis;
  }
  /* The dropdown's button fills the card, as on the Districts page */
  .sp-field :global(.gsel) {
    width: 100%;
    height: 100%;
    padding: 0.8rem 1.7rem 0 0.7rem;
    border: 0;
    border-radius: 10px;
    background: transparent;
    color: var(--color-text);
    font: 600 0.875rem/1.2 var(--font-text);
    text-align: left;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    cursor: pointer;
  }
  /* In these lists the group headings ("Seen here, best first", "Regular · most years", …)
     are the accent yellow, so they stand apart from the places under them */
  .sp-field :global(.glass-pop__group-name) {
    color: var(--yellow);
  }
  .sp-field :global(.gsel:disabled) {
    color: var(--color-text-muted);
    font-weight: 400;
    cursor: default;
  }
  .sp-field :global(.gsel:focus-visible) {
    outline: none;
  }
  .sp-field select {
    appearance: none;
  }
  .sp-field option {
    background: var(--color-background);
    color: var(--color-text);
    font-weight: 400;
  }
  .sp-arrow {
    position: absolute;
    top: 50%;
    right: 0.75rem;
    width: 0.4rem;
    height: 0.4rem;
    border: solid var(--color-text-muted);
    border-width: 0 2px 2px 0;
    transform: translateY(-70%) rotate(45deg);
    pointer-events: none;
  }
  .sp-filter {
    flex: 0 1 7.5rem;
  }
  .sp .sp-clear {
    flex: none;
    display: grid;
    place-items: center;
    width: 2rem;
    height: 2.6rem;
    border-radius: var(--radius);
  }
  .sp .sp-clear:hover:enabled {
    background: var(--color-surface-hover);
  }
  .sp .sp-clear:disabled {
    color: var(--color-text-muted);
    opacity: 0.5;
    cursor: default;
  }
  /* The table's body: the list, scrolling on its own */
  .sp-body {
    flex: 1;
    min-height: 0;
    padding: 0.75rem; /* room for the cards' shadows and lift */
    overflow-y: auto;
    overscroll-behavior: contain;
    scrollbar-width: thin;
  }
  .sp h4 {
    margin-bottom: 0.45rem;
    font-size: 1rem;
    text-align: center;
  }
  .sp dt {
    font-size: 0.85rem;
    color: var(--color-text-muted);
  }
  /* The ranked list: rank, name, a bar for how likely, the odds; a line between rows */
  .sp .sp-list {
    border-top: 1px solid var(--color-border);
  }
  .sp .sp-list button {
    display: grid;
    /* The name and the bar share the width, the bar a little more */
    grid-template-columns: 1.75rem minmax(0, 1fr) minmax(5rem, 1.2fr) 5.5rem;
    align-items: center;
    gap: 0.9rem;
    width: 100%;
    padding: 0.75rem 0.6rem;
    border-bottom: 1px solid var(--color-border);
    text-align: left;
    line-height: 1.3;
  }
  .sp .sp-list button:hover {
    background: var(--color-surface-hover);
  }
  /* Picked: a green bar at its left */
  .sp .sp-list button[aria-pressed="true"] {
    box-shadow: inset 3px 0 0 var(--green);
  }
  .sp-list .sp-rank {
    color: var(--color-text-muted);
    font-size: 1rem;
    font-variant-numeric: tabular-nums;
    text-align: right;
  }
  .sp-list .sp-name {
    font-size: 1.3rem;
    font-weight: 600;
    overflow-wrap: anywhere;
  }
  /* The top three's ranks stand out in the brand green */
  .sp-list li:nth-child(-n + 3) .sp-rank {
    color: var(--green);
    font-weight: 700;
  }
  .sp-bar {
    height: 0.8rem;
    border-radius: 1rem;
    background: color-mix(in srgb, var(--ink) 10%, transparent);
    overflow: hidden;
  }
  /* The dial's colour run, laid across the whole track: a bar shows as much of it as it is long,
     so the likeliest place reaches the deepest colour, as the best month does on the dial */
  .sp-bar span {
    display: block;
    height: 100%;
    border-radius: inherit;
    background-image: var(--dial-run);
    background-repeat: no-repeat;
  }
  .sp-list .sp-odds {
    color: var(--color-text-muted);
    font-size: 0.95rem;
    font-variant-numeric: tabular-nums;
    text-align: right;
    white-space: nowrap;
  }
  /* The place picked, over the cards */
  .sp-result {
    margin-bottom: 0.75rem;
    padding: 0.6rem 0.75rem;
    border-radius: var(--radius);
    background: var(--color-surface);
    text-align: center;
  }
  .sp-result dl {
    display: grid;
    grid-auto-flow: column;
    grid-auto-columns: minmax(0, 1fr);
  }
  .sp-oops {
    border: 1px dashed var(--color-border-strong);
    background: none;
  }
  .sp .sp-oops h4 {
    margin: 0.1rem 0;
  }
  /* The answer large, what it answers small under it, with a line between each */
  .sp-result dl > div {
    display: flex;
    flex-direction: column-reverse;
    justify-content: flex-end;
    padding-inline: 0.25rem;
  }
  .sp-result dl > div + div {
    border-left: 1px solid var(--color-border-strong);
  }
  .sp-result dt {
    font-size: 0.8rem;
  }
  .sp-result dd {
    font-size: 0.8rem;
    line-height: 1.35;
  }
  .sp-result dd strong {
    font-size: 1.1rem;
  }
  @media (max-width: 30rem) {
    /* Narrow: a shorter bar */
    .sp .sp-list button {
      grid-template-columns: 1.25rem minmax(0, 1fr) minmax(3rem, 0.7fr) 4.25rem;
      gap: 0.5rem;
    }
    .sp-list .sp-name {
      font-size: 1.1rem;
    }
  }
  /* Phones and tablets: a more compact list, easier to scan. Smaller names and tighter rows,
     a thinner bar; the heading, pickers and picked-place box shrink to match. */
  @media (max-width: 59.99rem) {
    .sp {
      font-size: 0.875rem;
    }
    .sp .sp-head h3 {
      font-size: 1.125rem;
    }
    .sp-top {
      padding: 0.45rem;
    }
    .sp-field,
    .sp .sp-clear {
      height: 2.3rem;
    }
    .sp-field :global(.gsel) {
      padding-top: 0.75rem;
      font-size: 0.8125rem;
    }
    .sp-body {
      padding: 0.5rem;
    }
    .sp h4 {
      font-size: 0.9375rem;
    }
    .sp .sp-list button {
      grid-template-columns: 1.25rem minmax(0, 1fr) minmax(3rem, 0.8fr) 4.25rem;
      gap: 0.6rem;
      padding: 0.5rem 0.5rem;
    }
    .sp-list .sp-rank {
      font-size: 0.8125rem;
    }
    .sp-list .sp-name {
      font-size: 0.9375rem;
      line-height: 1.25;
    }
    .sp-bar {
      height: 0.5rem;
    }
    /* No "1 in N" figure on phones: the bar says how the places compare */
    .sp .sp-list button {
      grid-template-columns: 1.25rem minmax(0, 1fr) minmax(3rem, 0.8fr);
    }
    .sp-list .sp-odds {
      display: none;
    }
    .sp-result {
      padding: 0.45rem 0.5rem;
    }
    .sp-result dd strong {
      font-size: 0.9375rem;
    }
  }
  .visually-hidden {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip: rect(0 0 0 0);
  }
</style>
