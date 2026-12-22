<script lang="ts">
/**
 * When to go birding in the place on the Districts page: a wheel of the twelve months and a
 * half-circle of the day's hours, coloured best, good or fewer birds, with the answer in words
 * next to each. Judged by how many kinds of birds a trip finds then, against the average month
 * or hour there (lib/birding-times.ts). The wheel's middle says how good the month picked (or
 * this month) is; picking a month on it also sets the month filter of the birds below.
 */
import type { BirdingTimes } from "@parava/shared";
import {
  bestOf,
  DAY_HOURS,
  dayParts,
  type Grade,
  grades,
  MONTH_NAMES,
  monthWords,
  vsAverage,
} from "../lib/birding-times";
import { loadTimes } from "../lib/ebd-client";
import { MONTHS } from "../lib/weeks";

const {
  code,
  name,
  month,
  onmonth,
}: {
  code: string;
  name: string;
  /** The month filter, 1 to 12, or 0. */
  month: number;
  onmonth: (month: number) => void;
} = $props();

let places = $state.raw<Record<string, BirdingTimes>>({});
loadTimes().then((f) => {
  places = f?.places ?? {};
});

const byMonth = $derived(grades(vsAverage(places[code]?.m ?? [])));
const byHour = $derived(grades(vsAverage(DAY_HOURS.map((h) => places[code]?.h[h] ?? null))));
const parts = $derived(dayParts(bestOf(byHour).map((i) => DAY_HOURS[i] as number)));
const shown = $derived(month ? month - 1 : new Date().getMonth());
const WORDS: Record<Grade, string> = { best: "Best", good: "Good", low: "Fewer birds" };
const LEGEND = Object.entries(WORDS) as [Grade, string][];
const wordOf = (g: Grade | null | undefined) => (g ? WORDS[g] : "Too few trips");

/** The ring both dials are cut from, in SVG units, round (100, 100). */
const OUTER = 98;
const INNER = 60;
const point = (radius: number, degrees: number): [number, number] => {
  const a = (degrees * Math.PI) / 180;
  return [100 + radius * Math.sin(a), 100 - radius * Math.cos(a)];
};
/** A slice of the ring between two angles, clockwise from the top. */
const slice = (from: number, to: number) =>
  `M${point(OUTER, from)}A${OUTER},${OUTER} 0 0 1 ${point(OUTER, to)}L${point(INNER, to)}A${INNER},${INNER} 0 0 0 ${point(INNER, from)}Z`;
const MONTH = 360 / 12;
const HOUR = 180 / DAY_HOURS.length;
const toggle = (i: number) => onmonth(month === i + 1 ? 0 : i + 1);
</script>

{#snippet label(text: string | number, degrees: number)}
  {@const [x, y] = point((OUTER + INNER) / 2, degrees)}
  <text {x} {y} dy="0.35em">{text}</text>
{/snippet}

{#if byMonth.some(Boolean) || parts.length}
  <section class="bt" aria-label={`When to go birding in ${name}`}>
    <div class="bt-dials">
      {#if byMonth.some(Boolean)}
        <div class="bt-dial">
          <svg viewBox="0 0 200 200" role="group" aria-label="Months">
            {#each byMonth as g, i (i)}
              <g
                class={["bt-month", g]}
                role="button"
                tabindex="0"
                aria-pressed={month === i + 1}
                aria-label={`${MONTH_NAMES[i]}: ${wordOf(g)}. Show its birds`}
                onclick={() => toggle(i)}
                onkeydown={(e) => {
                  if (e.key !== "Enter" && e.key !== " ") return;
                  e.preventDefault();
                  toggle(i);
                }}
              >
                <path d={slice((i - 0.5) * MONTH, (i + 0.5) * MONTH)} />
                {@render label(MONTHS[i] ?? "", i * MONTH)}
              </g>
            {/each}
            {#if month}
              <path class="bt-picked" d={slice((month - 1.5) * MONTH, (month - 0.5) * MONTH)} />
            {/if}
            <text class="bt-mid" x="100" y="97">{MONTH_NAMES[shown]}</text>
            <text class="bt-sub" x="100" y="114">{wordOf(byMonth[shown])}</text>
          </svg>
          <div>
            <h2>Best months</h2>
            <p>{monthWords(bestOf(byMonth)) || "Good all year"}</p>
          </div>
        </div>
      {/if}
      {#if parts.length}
        <div class="bt-dial">
          <svg class="bt-day" viewBox="0 0 200 102" aria-hidden="true">
            {#each byHour as g, i (i)}
              <g class={g}>
                <path d={slice(i * HOUR - 90, (i + 1) * HOUR - 90)} />
                {@render label((DAY_HOURS[i] as number) % 12 || 12, (i + 0.5) * HOUR - 90)}
              </g>
            {/each}
            <g class="bt-sun">
              <circle cx="100" cy="66" r="8" />
              {#each Array(8) as _, i (i)}
                <path d="M100 53v-5" transform={`rotate(${i * 45} 100 66)`} />
              {/each}
            </g>
            <text class="bt-sub" x="69" y="98">Morning</text>
            <text class="bt-sub" x="132" y="98">Evening</text>
          </svg>
          <div>
            <h2>Best time of day</h2>
            {#each parts as p (p.time)}<p>{p.part} <span>{p.time}</span></p>{/each}
          </div>
        </div>
      {/if}
    </div>
    <p class="bt-legend">
      {#each LEGEND as [g, word] (g)}<span><i class={g}></i>{word}</span>{/each}
      <span>From eBird trips, 2016–2025</span>
    </p>
  </section>
{/if}

<style>
  .bt {
    container-type: inline-size;
    margin-bottom: var(--space-3);
    padding: var(--space-3);
    border: 1px solid var(--color-border);
    border-radius: 14px;
  }
  .bt-dials {
    display: grid;
    gap: var(--space-3) var(--space-4);
  }
  @container (min-width: 34rem) {
    .bt-dials {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }
  }
  /* Two dials side by side with too little room for words beside each: words go under */
  @container (min-width: 34rem) and (max-width: 52rem) {
    .bt-dial > div {
      flex-basis: 100%;
      text-align: center;
    }
  }
  .bt-dial {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: center;
    gap: var(--space-2) var(--space-3);
  }
  .bt-dial > div {
    flex: 0 1 12rem;
  }
  svg {
    flex: none;
    width: 13rem;
    max-width: 100%;
    overflow: visible;
  }
  h2 {
    margin: 0 0 0.2rem;
    color: var(--color-text-muted);
    font: 400 0.875rem/1.3 var(--font-text);
  }
  .bt-dial p {
    margin: 0;
    font-size: 1.125rem;
    font-weight: 700;
    line-height: 1.35;
  }
  .bt-dial p span {
    display: block;
    color: var(--color-brand);
  }
  /* Too narrow for words beside the dial: they go under it */
  @container (max-width: 26rem) {
    .bt-dial > div {
      flex-basis: 100%;
      text-align: center;
    }
    .bt-dial p span {
      display: inline;
    }
  }
  .bt {
    --slice: var(--color-surface);
    --on-slice: var(--color-text-muted);
  }
  .best {
    --slice: var(--color-brand);
    --on-slice: var(--color-background);
  }
  .good {
    --slice: color-mix(in srgb, var(--color-brand) 38%, var(--color-background));
    --on-slice: var(--color-text);
  }
  .low {
    --slice: color-mix(in srgb, var(--color-accent) 35%, var(--color-background));
    --on-slice: var(--color-text);
  }
  svg path {
    fill: var(--slice);
    stroke: var(--color-background);
    stroke-width: 2;
  }
  svg text {
    fill: var(--on-slice);
    font: 600 0.6875rem var(--font-text);
    text-anchor: middle;
    pointer-events: none;
  }
  .bt-month {
    cursor: pointer;
    outline: none;
  }
  .bt-month:hover path,
  .bt-month:focus-visible path {
    stroke: var(--color-text);
    stroke-width: 2.5;
    paint-order: stroke;
  }
  /* Drawn last, so the next month doesn't cover its edge */
  svg .bt-picked {
    fill: none;
    stroke: var(--color-text);
    stroke-width: 2.5;
    stroke-linejoin: round;
    pointer-events: none;
  }
  svg .bt-mid {
    fill: var(--color-text);
    font-size: 1rem;
    font-weight: 700;
  }
  svg .bt-sub {
    fill: var(--color-text-muted);
    font-weight: 400;
  }
  .bt-sun circle {
    fill: var(--color-accent);
  }
  .bt-sun path {
    stroke: var(--color-accent);
    stroke-linecap: round;
  }
  .bt-legend {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    gap: 0.25rem 1rem;
    margin: var(--space-3) 0 0;
    color: var(--color-text-muted);
    font-size: 0.75rem;
  }
  .bt-legend span {
    display: inline-flex;
    align-items: center;
    gap: 0.35rem;
  }
  .bt-legend i {
    width: 0.8rem;
    height: 0.8rem;
    border-radius: 3px;
    background: var(--slice);
  }
</style>
