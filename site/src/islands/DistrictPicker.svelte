<script lang="ts">
/**
 * The Districts page: choose a state and a district, or use the visitor's location, and see the
 * birds there (DistrictBirds.svelte). With no district picked, the birds are the state's, or all
 * of India's.
 *
 * The visitor's location is matched to a district here in the browser and goes nowhere.
 * DistrictMap.svelte is the same page with a map to pick from; it is not used for now.
 */
import { onMount } from "svelte";
import { MONTH_NAMES } from "../lib/birding-times";
import { type DistrictShape, districtAt } from "../lib/district-shapes";
import DistrictBirds from "./DistrictBirds.svelte";
import GlassSelect from "./GlassSelect.svelte";

const uid = $props.id();

let shapes = $state.raw<DistrictShape[]>([]);
let picked = $state.raw<DistrictShape | null>(null);
/** The picked state's name; "" for none. */
let inState = $state("");
const states = $derived([...new Set(shapes.map((d) => d.state))].filter(Boolean).sort());
const choices = $derived(shapes.filter((d) => d.state === inState));
const stateCode = $derived(choices[0]?.code.split("-").slice(0, 2).join("-") ?? "");
/** Whether the state has any birds to show: it needs a district with enough birding trips. */
const stateHasBirds = $derived(!inState || choices.some((d) => d.n));
let locating = $state(false);
/** What went wrong with the last location or the loading, in words. */
let problem = $state("");

function pick(d: DistrictShape | null) {
  picked = d;
  inState = d?.state ?? "";
  problem = "";
  remember();
}
/** Keeps the pick in the address, so it can be shared and Back from a bird returns to it. */
function remember() {
  const at = picked
    ? `?district=${picked.code}`
    : stateCode
      ? `?state=${stateCode}`
      : location.pathname;
  history.replaceState(history.state, "", at);
}

function pickState(name: string) {
  picked = null;
  inState = name;
  problem = "";
  remember();
}

function locate() {
  if (!("geolocation" in navigator)) {
    problem = "Location isn't available in this browser. Choose your state and district instead.";
    return;
  }
  problem = "";
  locating = true;
  navigator.geolocation.getCurrentPosition(
    ({ coords }) => {
      locating = false;
      const d = districtAt(shapes, coords.longitude, coords.latitude);
      if (d) pick(d);
      else problem = "You don't seem to be in India. Choose a state and district instead.";
    },
    (e) => {
      locating = false;
      problem =
        e.code === e.PERMISSION_DENIED
          ? "Location is turned off for this site. Choose your state and district instead."
          : "Your device couldn't give a location. Choose your state and district instead.";
    },
    { maximumAge: 600_000, timeout: 15_000 },
  );
}

onMount(() => {
  fetch("/districts/shapes.json")
    .then((r) => (r.ok ? (r.json() as Promise<DistrictShape[]>) : Promise.reject()))
    .then((d) => {
      shapes = d;
      const asked = new URLSearchParams(location.search);
      const district = d.find((s) => s.code === asked.get("district"));
      const state = d.find((s) => s.code.startsWith(`${asked.get("state")}-`))?.state;
      if (district) pick(district);
      else if (state) pickState(state);
    })
    .catch(() => {
      problem = "Couldn't load the districts. Reload the page to try again.";
    });
});
</script>

{#snippet locateButton(where: string)}
  <button
    type="button"
    class="dm-locate {where}"
    class:is-busy={locating}
    aria-label={locating ? "Finding your district" : "Use my location"}
    title="Use my location"
    disabled={locating || !shapes.length}
    onclick={locate}
  >
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="12" cy="12" r="6.5" />
      <circle class="dot" cx="12" cy="12" r="2.5" />
      <path d="M12 2v3.5M12 18.5V22M2 12h3.5M18.5 12H22" />
    </svg>
    <span>My location</span>
  </button>
{/snippet}

<DistrictBirds
  code={!shapes.length ? "" : (picked ? picked.n : stateHasBirds) ? (picked?.code ?? (stateCode || "IN")) : null}
  name={picked?.name || inState || "India"}
>
  {#snippet picker({ month, months, setMonth, filterButton })}
    <div class="dm-pick">
      <div class="dm-field">
        <span id="{uid}-state">State</span>
        <GlassSelect
          labelledby="{uid}-state"
          heading="State"
          disabled={!shapes.length}
          value={inState}
          options={[{ value: "", label: "All of India" }, ...states.map((s) => ({ value: s, label: s }))]}
          onchange={pickState}
        />
      </div>
      <div class="dm-field">
        <span id="{uid}-district">District</span>
        <GlassSelect
          labelledby="{uid}-district"
          heading={inState ? `Districts of ${inState}` : "District"}
          disabled={!inState}
          value={picked?.code ?? ""}
          options={[
            { value: "", label: inState ? "All districts" : "Pick a state first" },
            ...choices.map((d) => ({ value: d.code, label: d.name })),
          ]}
          onchange={(code) => {
            if (code) pick(shapes.find((d) => d.code === code) ?? null);
            else pickState(inState);
          }}
        />
      </div>
      <div class="dm-month-row">
      <div class="dm-field dm-month">
        <span id="{uid}-month">Month</span>
        <GlassSelect
          labelledby="{uid}-month"
          heading="Month"
          disabled={!months.length}
          value={String(month)}
          options={[
            { value: "0", label: "Any month" },
            ...months.map((m) => ({
              value: String(m.month),
              label: `${MONTH_NAMES[m.month - 1]}${m.nLists === null ? " (too few trips)" : ""}`,
              disabled: m.nLists === null,
            })),
          ]}
          onchange={(v) => setMonth(Number(v))}
        />
      </div>
      {@render filterButton()}
      </div>
      {@render locateButton("dm-locate-row")}
    </div>
    <p class="dm-problem" role="status">{problem}</p>
  {/snippet}
</DistrictBirds>
<!-- Phones: "My location" floats at the bottom right, outside the sticky panel -->
{@render locateButton("dm-locate-float")}

<style>
  .dm-problem:empty {
    display: none;
  }
  /* State, district, month and location: four separate cards in one row */
  .dm-pick {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr)) auto;
    gap: 0.5rem;
  }
  /* Narrow: the location card shows just its icon, so all four still fit */
  @container (max-width: 32rem) {
    .dm-locate span {
      display: none;
    }
  }
  /* Laptop: Month sits in the row like the others; the floating button is for phones */
  .dm-month-row {
    display: contents;
  }
  .dm-locate.dm-locate-float {
    display: none;
  }
  .dm-field,
  .dm-locate {
    border: 1px solid var(--color-border-strong);
    border-radius: 10px;
    background: var(--color-background);
  }
  .dm-field {
    position: relative;
    min-width: 0;
  }
  .dm-field:hover,
  .dm-locate:hover:enabled {
    border-color: var(--color-text);
  }
  .dm-field span {
    position: absolute;
    top: 0.45rem;
    left: 0.85rem;
    color: var(--color-text-muted);
    font-size: 0.6875rem;
    font-weight: 600;
    letter-spacing: 0.05em;
    line-height: 1;
    text-transform: uppercase;
    pointer-events: none;
  }
  .dm-field::after {
    content: "";
    position: absolute;
    top: 50%;
    right: 0.9rem;
    width: 0.45rem;
    height: 0.45rem;
    border: solid var(--color-text-muted);
    border-width: 0 2px 2px 0;
    transform: translateY(-70%) rotate(45deg);
    pointer-events: none;
  }
  .dm-field :global(.gsel) {
    width: 100%;
    height: 3.1rem;
    padding: 1.05rem 1.9rem 0 0.85rem;
    border: 0;
    border-radius: 10px;
    background: transparent;
    color: var(--color-text);
    font: 600 0.95rem/1.2 var(--font-text);
  }
  .dm-field :global(.gsel:disabled) {
    color: var(--color-text-muted);
    font-weight: 400;
  }
  .dm-locate {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 0.45rem;
    min-height: 3.1rem;
    padding: 0 0.9rem;
    color: var(--color-brand);
    font: 600 0.875rem/1 var(--font-text);
    cursor: pointer;
  }
  .dm-locate:hover:enabled {
    background: var(--color-surface-hover);
  }
  .dm-locate:disabled {
    cursor: default;
  }
  .dm-locate svg {
    width: 1.35rem;
    height: 1.35rem;
    fill: none;
    stroke: currentColor;
    stroke-width: 2;
    stroke-linecap: round;
  }
  .dm-locate .dot {
    fill: currentColor;
    stroke: none;
  }
  .dm-locate.is-busy .dot {
    animation: dm-blink 0.8s ease-in-out infinite alternate;
  }
  @keyframes dm-blink {
    to {
      opacity: 0.15;
    }
  }
  .dm-problem {
    margin: var(--space-2) 0 0;
    font-size: 0.9rem;
  }
  /* Phones and tablets: State and District on top, Month under them; "My location" floats at the
     bottom right, as Near me does on the Migration page */
  @media (max-width: 59.99rem) {
    .dm-pick {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }
    /* Month and the filter icon share the second row */
    .dm-month-row {
      grid-column: 1 / -1;
      display: flex;
      gap: 0.5rem;
    }
    .dm-month {
      flex: 1;
    }
    .dm-field :global(.gsel) {
      height: 3.25rem;
      padding-top: 1.15rem;
      font-size: 1rem;
    }
    .dm-field span {
      top: 0.5rem;
      font-size: 0.7rem;
    }
    .dm-locate-row {
      display: none;
    }
    /* Fixed to the screen's bottom right, outside the sticky panel, so it never scrolls away */
    .dm-locate.dm-locate-float {
      display: flex;
      position: fixed;
      z-index: 5;
      right: var(--space-3);
      bottom: max(var(--space-3), env(safe-area-inset-bottom));
      min-height: 2.75rem;
      padding: 0 1rem;
      border: 1px solid rgb(255 255 255 / 0.14);
      border-radius: 999px;
      background: color-mix(in srgb, var(--color-background) 85%, transparent);
      -webkit-backdrop-filter: blur(18px) saturate(1.4);
      backdrop-filter: blur(18px) saturate(1.4);
      box-shadow: 0 6px 18px rgb(0 0 0 / 0.35);
      font-size: 0.95rem;
    }
    .dm-locate-float span {
      display: inline;
    }
  }
  .dm-field :global(.gsel:focus-visible),
  .dm-locate:focus-visible {
    outline: 3px solid var(--color-focus);
    outline-offset: 0;
  }
</style>
