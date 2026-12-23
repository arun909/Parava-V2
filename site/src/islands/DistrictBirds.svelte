<script lang="ts">
/**
 * The birds of the district or state picked on the Districts page (DistrictPicker.svelte), or of
 * India with none, as short cards: all of them at first, then by month, residents or visitors,
 * endemic and threatened. Clicking one opens its species page at "Where and when", with the place picked there too. They come from the place's eBird calendar and the species page's cards.json, fetched when needed.
 *
 * The bar above them holds the page's own state, district and month fields (`picker`), the filters and
 * the count, and stays under the site header while the birds scroll.
 */
import type { Snippet } from "svelte";
import { tick, untrack } from "svelte";
import {
  ALL_BIRDS,
  type BirdCalendar,
  type DistrictBird,
  type DistrictFilter,
  districtBirds,
  filterBirds,
} from "../lib/district-birds";
import { loadCalendar, loadCards } from "../lib/ebd-client";
import Loader from "./Loader.svelte";

const {
  code,
  picker,
}: {
  /** The place's code; "" until it is known, null when it has too few birding trips to say. */
  code: string | null;
  /** The place's name (not shown here since the birding times box was removed). */
  name?: string;
  /** The state and district fields, with a month field that sets the filter here. */
  picker: Snippet<
    [
      {
        month: number;
        months: BirdCalendar["months"];
        setMonth: (month: number) => void;
        /** Phones: the button that shows the filter chips, for the month's row. */
        filterButton: Snippet;
      },
    ]
  >;
} = $props();

const PAGE = 60;
let birds = $state.raw<DistrictBird[]>([]);
let months = $state.raw<BirdCalendar["months"]>([]);
let status = $state<"loading" | "ok" | "none" | "error">("loading");
let filter = $state.raw<DistrictFilter>(ALL_BIRDS);
let limit = $state(PAGE);
/** Phones: the filter chips fold behind a filter button; the dot on it says some are on. */
let chipsOpen = $state(false);
const filtered = $derived(filter.local !== null || filter.endemic || filter.threatened);
/** The place picked, for the species page's own state and district fields: "?state=IN-KA&district=IN-KA-MY". */
const placeQuery = $derived.by(() => {
  const parts = code?.split("-") ?? [];
  if (parts.length < 2) return "";
  const q = new URLSearchParams({ state: parts.slice(0, 2).join("-") });
  if (parts.length > 2) q.set("district", code as string);
  return `?${q}`;
});

const found = $derived(filterBirds(birds, filter));

let bar: HTMLDivElement;
let list: HTMLDivElement;

async function set(change: Partial<DistrictFilter>) {
  filter = { ...filter, ...change };
  limit = PAGE;
  // Filtered from far down the list: back to the first of the new birds, just under the bar
  await tick();
  const gap = list.getBoundingClientRect().top - bar.getBoundingClientRect().bottom;
  if (gap < 0) window.scrollBy(0, gap);
}
const KINDS = [
  { local: null, label: "All" },
  { local: "resident", label: "Residents" },
  { local: "visitor", label: "Visitors" },
] as const;
const FLAGS = [
  { key: "endemic", label: "Endemic" },
  { key: "threatened", label: "Threatened" },
] as const;

async function load(want: string | null) {
  if (!want) {
    status = want === null ? "none" : "loading";
    return;
  }
  status = "loading";
  const [file, cards] = await Promise.all([loadCalendar(want), loadCards()]);
  if (want !== code) return; // another place was picked meanwhile
  if (!file || !cards) {
    status = "error";
    return;
  }
  birds = districtBirds(file.species, cards);
  months = file.months;
  if (filter.month && months[filter.month - 1]?.nLists === null) filter = { ...filter, month: 0 };
  status = "ok";
}
$effect(() => {
  // Another place: the month stays, the other filters go
  filter = { ...ALL_BIRDS, month: untrack(() => filter.month) };
  limit = PAGE;
  load(code);
});
</script>

{#snippet filterButton()}
  <button
    type="button"
    class="db-filter-btn"
    class:db-filter-on={filtered}
    aria-expanded={chipsOpen}
    aria-controls="db-filters"
    aria-label="Filters"
    title="Filters"
    onclick={() => (chipsOpen = !chipsOpen)}
  >
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 5h18l-7 8.5V19l-4 2v-7.5z"></path></svg>
  </button>
{/snippet}

<div class="db-bar" bind:this={bar}>
  <div class="db-panel">
    {@render picker({
      month: filter.month,
      months,
      setMonth: (month) => set({ month }),
      filterButton,
    })}
    <div class="db-row">
      <div class="db-filters" class:db-filters-open={chipsOpen} id="db-filters" role="group" aria-label="Filter the birds">
        {#each KINDS as k (k.label)}
          <button
            type="button"
            class="db-chip"
            disabled={status !== "ok"}
            aria-pressed={filter.local === k.local}
            onclick={() => set({ local: k.local })}>{k.label}</button
          >
        {/each}
        {#each FLAGS as f (f.key)}
          <button
            type="button"
            class="db-chip"
            disabled={status !== "ok"}
            aria-pressed={filter[f.key]}
            onclick={() => set({ [f.key]: !filter[f.key] })}>{f.label}</button
          >
        {/each}
      </div>
      <p class="db-count" role="status">
        {#if status === "ok"}
          <strong>{found.length.toLocaleString("en-IN")}</strong>
          {found.length === 1 ? "bird" : "birds"}
        {:else if status === "loading"}
          <Loader size="sm" label="Loading…" />
        {/if}
      </p>
    </div>
  </div>
</div>
<div class="db-list" bind:this={list}>
  {#if status === "none"}
    <p class="db-note">Too few birding trips here to say. Try a place close by.</p>
  {:else if status === "error"}
    <p class="db-note">
      Couldn't load the birds.
      <button type="button" class="db-chip" onclick={() => load(code)}>Try again</button>
    </p>
  {:else if status === "ok" && !found.length}
    <p class="db-note">No birds match all these filters.</p>
  {/if}
{#if status === "ok"}
  <div class="db-wrap">
    <ul class="db-cards">
      {#each found.slice(0, limit) as b (b.id)}
        <li>
          <a class="db-card" href={`/species/${b.s}/${placeQuery}#when`}>
            {#if b.img}
              <img
                src={b.img[0]}
                width={b.img[1]}
                height={b.img[2]}
                title={b.img[3]}
                alt=""
                loading="lazy"
                decoding="async"
              />
            {:else}
              <span class="db-nophoto" title="No photo yet"></span>
            {/if}
            <span class="db-name" title={b.n}>{b.n}</span>
          </a>
        </li>
      {/each}
    </ul>
  </div>
  {#if found.length > limit}
    <p class="db-more">
      <button type="button" class="db-chip" onclick={() => (limit += PAGE)}>Show more</button>
    </p>
  {/if}
{/if}
</div>

<style>
  .db-bar {
    position: sticky;
    top: var(--header-h); /* the site header sticks on this page */
    z-index: 2;
    padding-block: var(--space-2);
    background: var(--color-background);
  }
  .db-panel {
    container-type: inline-size;
    padding: 0.6rem 0; /* no box round it: the cards and filters sit on the page */
  }
  /* The filters centred in the panel, the count at the right end */
  .db-row {
    display: grid;
    grid-template-columns: 1fr minmax(0, max-content) 1fr;
    align-items: center;
    gap: 0.5rem;
    margin-top: 0.6rem;
  }
  /* One line: it scrolls sideways where the filters don't fit */
  .db-filters {
    grid-column: 2;
    min-width: 0;
    display: flex;
    gap: 0.35rem;
    overflow-x: auto;
    scrollbar-width: none;
  }
  .db-chip {
    flex: none;
    height: 2.1rem;
    padding: 0 0.75rem;
    border: 1px solid var(--color-border-strong);
    border-radius: 999px;
    background: var(--color-background);
    color: var(--color-text);
    font: 600 0.8125rem/1 var(--font-text);
    white-space: nowrap;
    cursor: pointer;
  }
  .db-chip:disabled {
    opacity: 0.6;
    cursor: default;
  }
  /* A picked filter: yellow with ink text, like the Migration page's filters */
  .db-chip[aria-pressed="true"] {
    border-color: var(--yellow);
    background: var(--yellow);
    color: var(--ink);
  }
  .db-count {
    grid-column: 3;
    justify-self: end;
    margin: 0;
    color: var(--color-text-muted);
    font-size: 0.8125rem;
    white-space: nowrap;
  }
  .db-count strong {
    color: var(--color-text);
    font-size: 1rem;
  }
  .db-chip:focus-visible {
    outline: 3px solid var(--color-focus);
    outline-offset: -2px;
  }
  .db-list {
    padding-bottom: var(--space-3);
  }
  .db-note {
    margin: 0 0 var(--space-2);
    font-size: 0.9rem;
    text-align: center;
    color: var(--color-text-muted);
  }
  /* Up to five short cards in a row, fewer where the names wouldn't fit; all one size */
  .db-wrap {
    container-type: inline-size;
  }
  .db-cards {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    grid-auto-flow: dense;
    gap: var(--space-2);
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  @container (min-width: 29rem) {
    .db-cards {
      grid-template-columns: repeat(3, minmax(0, 1fr));
    }
  }
  @container (min-width: 38rem) {
    .db-cards {
      grid-template-columns: repeat(4, minmax(0, 1fr));
    }
  }
  /* Laptop width: five in a row */
  @container (min-width: 54rem) {
    .db-cards {
      grid-template-columns: repeat(5, minmax(0, 1fr));
    }
  }
  .db-card {
    width: 100%;
    padding: 0;
    font: inherit;
    text-align: left;
    text-decoration: none;
    display: flex;
    align-items: center;
    height: 5rem;
    overflow: hidden;
    /* Sage cards with ink names on the dark page; yellow edges on hover */
    border: 1px solid var(--sage);
    background: var(--sage);
    color: var(--ink);
  }
  .db-card:hover {
    border-color: var(--yellow);
    box-shadow: 0 0 0 2px var(--yellow);
  }
  .db-card:focus-visible {
    outline: 3px solid var(--color-focus);
    outline-offset: 0;
  }
  .db-card img,
  .db-nophoto {
    flex: none;
    width: 5rem; /* a square photo, as tall as the card */
    height: 100%;
    background: var(--sage-deep); /* a shade darker than the card behind a missing photo */
    object-fit: cover;
    object-position: center 30%; /* birds' heads sit high in most photos */
  }
  .db-name {
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 3;
    line-clamp: 3;
    flex: 1;
    min-width: 0;
    margin: 0 0.5rem;
    overflow: hidden;
    font-size: 0.8125rem;
    text-align: center;
    font-weight: 600;
    line-height: 1.2;
    overflow-wrap: break-word;
  }
  .db-more {
    display: flex;
    justify-content: center;
    margin: var(--space-3) 0 0;
  }

  .db-filter-btn {
    display: none;
  }

  /* Phones and tablets: the filters fold behind an icon button beside the Month field
     (rendered there by DistrictPicker.svelte); open, the chips show under the fields. */
  @media (max-width: 59.99rem) {
    /* A size container would hold the fixed count circle inside it */
    .db-panel {
      container-type: normal;
    }
    /* The chips, when open, under the fields */
    .db-row {
      display: block;
    }
    /* One row: tighter chips so all five fit; it still scrolls sideways on the narrowest phones */
    .db-filters {
      gap: 0.25rem;
    }
    .db-chip {
      flex: 1 0 auto;
      height: 2rem;
      padding: 0 0.55rem;
      font-size: 0.75rem;
    }
    .db-filters:not(.db-filters-open) {
      display: none;
    }
    /* The count: a yellow circle fixed at the bottom right, just above "My location" */
    .db-count {
      position: fixed;
      z-index: 5;
      right: var(--space-3);
      bottom: calc(max(var(--space-3), env(safe-area-inset-bottom)) + 2.75rem + var(--space-2));
      display: grid;
      place-items: center;
      align-content: center;
      gap: 1px;
      width: 3.5rem;
      height: 3.5rem;
      border-radius: 50%;
      box-shadow: 0 6px 18px rgb(0 0 0 / 0.35);
      background: var(--yellow);
      color: var(--ink);
      font-size: 0.6rem;
      font-weight: 600;
      line-height: 1;
      text-align: center;
      white-space: normal;
    }
    .db-count strong {
      color: inherit;
      font-size: 0.95rem;
      font-weight: 700;
      font-variant-numeric: tabular-nums;
    }
    .db-count:empty {
      display: none;
    }
    /* Icon only, as tall as the Month field beside it */
    .db-filter-btn {
      position: relative;
      display: grid;
      place-items: center;
      width: 3.25rem;
      height: 3.25rem;
      padding: 0;
      border: 1px solid var(--color-border-strong);
      border-radius: 10px;
      background: var(--color-background);
      color: var(--color-text);
      cursor: pointer;
    }
    .db-filter-btn svg {
      width: 1.3rem;
      height: 1.3rem;
      fill: none;
      stroke: currentColor;
      stroke-width: 2;
      stroke-linejoin: round;
    }
    .db-filter-btn[aria-expanded="true"] {
      border-color: var(--color-accent);
      box-shadow: inset 0 0 0 1px var(--color-accent);
    }
    .db-filter-on::after {
      content: "";
      position: absolute;
      top: 5px;
      right: 5px;
      width: 0.55rem;
      height: 0.55rem;
      border-radius: 50%;
      background: var(--color-accent);
    }
    .db-filter-btn:focus-visible {
      outline: 3px solid var(--color-focus);
      outline-offset: 0;
    }
    /* A slightly narrower photo leaves the name room to wrap between words, not inside them */
    .db-card img,
    .db-nophoto {
      width: 4.25rem;
    }
    .db-name {
      margin: 0 0.4rem;
      overflow-wrap: normal;
      hyphens: auto;
    }
    /* Room under the last cards for the count circle and "My location" */
    .db-list {
      padding-bottom: 9.5rem;
    }
  }
</style>
