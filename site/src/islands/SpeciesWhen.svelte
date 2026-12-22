<script lang="ts">
/**
 * "When" on the species page: the year as a dial, one slice a month, sized and coloured by the share of
 * birding outings that report the bird. Picking a month gives the chance then; a state and a
 * district narrow it down. Under the card, four boxes: how it lives in India, arrival, departure
 * and best months, each saying so when there is nothing to show. Shares by district come from the district calendars (DM_RULES),
 * fetched when one is picked; arrival dates are for a state or India, never a district.
 */
import {
  type BinShare,
  type DmDistrictFile,
  monthShares,
  pct,
  type SightingsInput,
  stateShares,
  type WwEffortFile,
  type WwFile,
  whenReason,
} from "@parava/shared";
import { onMount } from "svelte";
import { type Arrivals, seasonMonths } from "../lib/arrival";
import type { PlaceState } from "../lib/places";
import { weekDates } from "../lib/weeks";
import {
  bestMonths,
  districtBins,
  movementWords,
  oddsWords,
  slicePath,
  staysPut,
  DIAL_COLOURS,
} from "../lib/when";
import type { Theme } from "../lib/ww-map";

let {
  name,
  taxonId,
  status,
  input,
  file,
  effort,
  states,
  arrivals,
  failed,
  region,
  district,
  districtStates,
  theme,
}: {
  name: string;
  taxonId: string;
  status: string | null;
  input: SightingsInput;
  file: WwFile | null;
  effort: WwEffortFile | null;
  states: { code: string; name: string }[];
  arrivals: Arrivals | null;
  /** The sightings couldn't be loaded. */
  failed: boolean;
  /** The state and district picked ('' for none); the map shows the same place. */
  region: string;
  district: string;
  /** Every district, by state. */
  districtStates: PlaceState[];
  theme: Theme;
} = $props();

const MONTH_NAMES =
  "January February March April May June July August September October November December".split(
    " ",
  );
const DATA = (import.meta.env.PUBLIC_DATA_URL || "/data").replace(/\/$/, "");

let month = $state(0);
let calendar = $state.raw<DmDistrictFile | null>(null);
let calendarFailed = $state(false);
/** The "i" in the dial's card: how sure the dates are, and where they are for. */
let infoOpen = $state(false);
let infoBox = $state<HTMLElement>();

onMount(() => {
  month = new Date().getMonth();
});

const stateName = $derived(states.find((s) => s.code === region)?.name ?? "India");
const inState = $derived(districtStates.find((s) => s.code === region));
const districts = $derived(inState?.districts ?? []);
/** The district has too few bird trips for a calendar. */
const thin = $derived(inState?.thin.includes(district) ?? false);
const districtName = $derived(districts.find(([c]) => c === district)?.[1] ?? "");
const place = $derived(districtName || stateName);
const placeName = $derived(
  districtName ? `${districtName}, ${stateName}` : region ? stateName : "All of India",
);

$effect(() => {
  loadCalendar(thin ? "" : district);
});
async function loadCalendar(want: string) {
  calendar = null;
  calendarFailed = false;
  if (!want) return;
  const got = await fetch(`${DATA}/ebd/districts/${want}.json`)
    .then((r) => (r.ok ? (r.json() as Promise<DmDistrictFile>) : null))
    .catch(() => null);
  if (thin || district !== want) return; // another was picked meanwhile
  calendar = got;
  calendarFailed = got === null;
}

const stateBins = $derived(file && effort && region ? stateShares(file, effort, region) : null);
const hidden = $derived(Boolean(region && file && effort && stateBins === null));
const inDistrict = $derived(calendar ? districtBins(calendar, taxonId) : null);
const bins = $derived.by<BinShare[] | null>(() => {
  if (!file || !effort) return null;
  if (district) return inDistrict?.bins ?? null;
  return region ? stateBins : monthShares(file, effort);
});
/** Why the dial is empty: the words in its centre and the sentence beside it. Null when it isn't. */
const empty = $derived.by<{ centre: [string, string]; why: string } | null>(() => {
  const byEbird: [string, string] = ["Hidden", "by eBird"];
  const notLoaded: [string, string] = ["Couldn't", "load"];
  const notSeen: [string, string] = ["No regular", "sightings"];
  if (hidden)
    return {
      centre: byEbird,
      why: "eBird hides its sightings here all year, to protect it.",
    };
  if (failed) return { centre: notLoaded, why: "Couldn't load the sightings. Try again later." };
  if (thin)
    return {
      centre: ["Too few", "bird trips"],
      why: "Too few bird trips in this district to say.",
    };
  if (district && calendarFailed)
    return { centre: notLoaded, why: "Couldn't load this district. Try again later." };
  if (district && calendar && !inDistrict)
    return { centre: notSeen, why: "Not regularly seen in this district." };
  if (!bins) return null;
  const reason = whenReason(input, bins);
  if (reason)
    return {
      centre: bins.some((b) => b.status === "hidden") ? byEbird : ["Too few", "bird trips"],
      why: reason,
    };
  return bins.some((b) => b.share || b.status === "hidden")
    ? null
    : {
        centre: notSeen,
        why: district
          ? "Not regularly seen in this district."
          : "Not regularly seen in this state.",
      };
});
/** The dial's slices: blank ones while loading or when the place has none, so it never goes away. */
const slices = $derived<BinShare[]>(
  bins ?? Array.from({ length: 12 }, () => ({ lists: 0, det: 0, share: null, status: "ok" })),
);

const max = $derived(Math.max(0, ...(bins ?? []).map((b) => b.share ?? 0)));
/** The dial's greens (DIAL_COLOURS), as plain steps: a month's slice is as long as it compares
 *  with the bird's best one and filled with one flat green for that step, light for less often,
 *  deep for more often; the best month gets the darkest. */
const colours = DIAL_COLOURS;
const shade = (share: number) =>
  colours[Math.min(colours.length - 1, Math.max(0, Math.ceil((share / max) * colours.length) - 1))];
const now = $derived(empty ? undefined : bins?.[month]);
/** The dial's centre: the month's share, or a few words on why there is none. */
const centre = $derived.by<{ big?: string; lines: string[] }>(() => {
  if (empty) return { lines: empty.centre };
  if (!now) return { lines: ["Loading…"] };
  if (now.share !== null) return { big: pct(now.share), lines: ["of bird trips"] };
  return { lines: now.status === "hidden" ? ["Hidden", "by eBird"] : ["Too few", "bird trips"] };
});
/** The highlighted line over the boxes: the same as odds. The pickers above name the place. */
const line = $derived.by<{
  lead: string;
  odds?: string;
  rest?: string;
  best?: { name: string; odds: string; picked: boolean };
}>(() => {
  if (empty) return { lead: empty.why };
  if (!now) return { lead: "Loading…" };
  const when = `in ${MONTH_NAMES[month]}`;
  if (now.share) {
    const [lead, odds] = oddsWords(now.share);
    // The bird's best month beside it, so the odds have something to go by
    const top = (bins ?? []).findIndex((b) => b.share === max);
    const best =
      top < 0
        ? undefined
        : { name: MONTH_NAMES[top] ?? "", odds: oddsWords(max)[1], picked: top === month };
    return { lead, odds, rest: `bird trips ${when}`, best };
  }
  if (now.share === 0) return { lead: `Not seen ${when}` };
  return {
    lead:
      now.status === "hidden"
        ? `eBird hides its sightings ${when}, to protect it`
        : `Too few bird trips ${when} to say`,
  };
});

/** Arrival for the place picked, or India's when the state has none. */
const own = $derived(arrivals?.[region || "IN"] ?? null);
const arrival = $derived(own ?? arrivals?.IN ?? null);
const stays = $derived(inDistrict?.resident || (!arrivals && staysPut(status)));
const seasons = $derived(stays ? [] : (arrival?.seasons ?? []));
/** Months in season, only from the place's own dates. */
const inSeason = $derived(own && seasons.length ? seasonMonths(seasons) : null);
/** Where the dates are for, when that isn't the place picked. */
const datesFor = $derived(
  seasons.length === 0 ? null : !own ? "all of India" : district ? stateName : null,
);
type WeekKey = "arriveWeek" | "peakWeek" | "departWeek";
/** The main season's dates; a second season's go in the note under them. */
const dates = (key: WeekKey) => (seasons[0] ? weekDates(seasons[0][key]) : "");
const again = (key: WeekKey) => (seasons[1] ? `then ${weekDates(seasons[1][key])}` : "");
const giveOrTake = (days: number | null) =>
  days === null || seasons.length > 1
    ? ""
    : days < 1
      ? ""
      : `Give or take ${days} ${days === 1 ? "day" : "days"}`;
const SURE = {
  high: "Good: much the same each year",
  medium: "Fair: the dates move a little each year",
  low: "Rough: the dates vary, or rest on few years",
} as const;

interface Fact {
  label: string;
  value: string;
  /** Smaller lines under the value. */
  notes: string[];
  /** There is nothing to show: the value says why. */
  none?: boolean;
}
/**
 * The four boxes under the card, each a heading, one main answer and at most two short notes:
 *  - In India: how it lives here; more on how it moves, or how long it stays
 *  - Best months: the months it is seen most; the peak week, or the top month
 *  - Expected arrival: the usual week; how far it varies
 *  - Departure: the usual week; how far it varies
 * In this order arrival and departure stay together. All four always show, so birds and places compare; one with nothing to show says why.
 */
const facts = $derived.by<Fact[]>(() => {
  const none = (label: string, value: string, note = ""): Fact => ({
    label,
    value,
    notes: note ? [note] : [],
    none: true,
  });
  // "Resident: lives here all year" → the answer, then the rest as a note
  const [kind = "", more = ""] = movementWords(status).split(/[:.] /);
  // How long it stays, from India's dates whatever place is picked, as the box is about India
  const [year, second] = arrivals?.IN?.seasons ?? [];
  const months = year && Math.round((((year.departWeek - year.arriveWeek + 48) % 48) + 1) / 4);
  const stay =
    months && !second ? `Stays about ${months} ${months === 1 ? "month" : "months"}` : "";
  const home: Fact = {
    label: "In India",
    value: kind,
    notes: [more.replace(/^./, (c) => c.toUpperCase()) || stay],
  };
  const labels = ["Best months", "Expected arrival", "Departure"] as const;
  if (empty) {
    const value = empty.centre.join(" ");
    return [home, ...labels.map((l) => none(l, value))];
  }

  let arrive: Fact;
  let leave: Fact;
  if (seasons.length) {
    arrive = {
      label: labels[1],
      value: dates("arriveWeek"),
      notes: [again("arriveWeek") || giveOrTake(arrival?.arriveDays ?? null)],
    };
    leave = {
      label: labels[2],
      value: dates("departWeek"),
      notes: [again("departWeek") || giveOrTake(arrival?.departDays ?? null)],
    };
  } else if (stays || arrival) {
    arrive = { label: labels[1], value: "Here all year", notes: ["No arrival season"] };
    leave = { label: labels[2], value: "Here all year", notes: ["No leaving season"] };
  } else {
    const [value, note] = !arrivals
      ? ["No dates", "Not enough is known"]
      : region
        ? ["No dates", "Too few sightings"]
        : ["No dates", "Pick a state"];
    arrive = none(labels[1], value, note);
    leave = none(labels[2], value, note);
  }

  const best = bins && bestMonths(bins);
  const top = bins?.findIndex((b) => b.share === max) ?? -1;
  const peak: Fact = best
    ? {
        label: labels[0],
        value: best,
        // The peak week is dated for a state or India, so a district gives its top month instead.
        // Several runs of months take both of the box's lines
        notes:
          best.length > 16
            ? []
            : [
                own && !district && seasons.length
                  ? `Peaks ${dates("peakWeek")}`
                  : `Most in ${MONTH_NAMES[top]}`,
              ],
      }
    : none(labels[0], bins ? "Not known" : "Loading…");
  return [home, peak, arrive, leave];
});

const R0 = 46;
const R1 = 118;
/** The outer ring round the dial, just outside the slices. */
const RING = 124;
/** Each month's name inside its slice, level, so all twelve read the same way at a glance. */
const labelAt = (i: number) => {
  const deg = i * 30;
  const a = ((deg - 90) * Math.PI) / 180;
  const r = (R0 + R1) / 2 + 6;
  const x = r * Math.cos(a);
  const y = r * Math.sin(a);
  return { x, y };
};
/** Arrow keys move round the dial. (A click doesn't focus it, as browsers then frame it.) */
const onDialKey = (e: KeyboardEvent) => {
  const by = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[e.key];
  if (!by) return;
  e.preventDefault();
  month = (month + by + 12) % 12;
};
</script>

<svelte:window
  onclick={(e) => {
    if (infoOpen && !infoBox?.contains(e.target as Node)) infoOpen = false;
  }}
  onkeydown={(e) => {
    if (e.key === "Escape") infoOpen = false;
  }}
/>

<div class="when-all">
  <div class="when-body">
    <div class="when theme-light">
      <h3 class="when-place"><span class="visually-hidden">When:</span> {placeName}</h3>
      <div class="when-main">
        <svg
          class="when-dial"
          viewBox="-130 -130 260 260"
          role="slider"
          tabindex="0"
          aria-label="Month"
          aria-valuemin={1}
          aria-valuemax={12}
          aria-valuenow={month + 1}
          aria-valuetext={MONTH_NAMES[month]}
          onkeydown={onDialKey}
          onmousedown={(e) => e.preventDefault()}
        >
          <circle class="when-ring" r={RING} />
          {#each slices as b, i (i)}
            {@const at = labelAt(i)}
            <g
              class="when-slice"
              class:when-on={i === month}
              role="presentation"
              onclick={() => (month = i)}
            >
              <path class="when-track" class:when-gap={b.status !== "ok"} d={slicePath(i, 1, R0, R1)} />
              {#if b.share}
                <path class="when-fill" fill={shade(b.share)} d={slicePath(i, Math.max(0.02, b.share / max), R0, R1)} />
              {/if}
              {#if i === month}
                <path class="when-outline" d={slicePath(i, 1, R0, R1)} />
              {/if}
              <text class="when-month" x={at.x} y={at.y}>{MONTH_NAMES[i]?.slice(0, 3)}</text>
            </g>
          {/each}
          {#if centre.big}
            <text class="when-pct" y="4">{centre.big}</text>
            <text y="21">{centre.lines[0]}</text>
          {:else}
            {#each centre.lines as line, i (i)}
              <text class="when-none" y={(i - (centre.lines.length - 1) / 2) * 17 + 5}>{line}</text>
            {/each}
          {/if}
        </svg>

        <ul class="when-key" aria-label="What the colours mean">
          {#if now && max > 0}
            <li class="when-scale">
              Less often
              <span class="when-ramp" aria-hidden="true">
                {#each colours as c (c)}<span style:background={c}></span>{/each}
              </span>
              More often
            </li>
          {/if}
          {#if now && slices.some((b) => b.share === 0)}
            <li>
              <!-- A solid black dot, as the map marks the places it wasn't seen with dots -->
              <span class="when-none-dot" aria-hidden="true"></span>Not seen
            </li>
          {/if}
          {#if slices.some((b) => b.status === "thin")}
            <li><span class="when-dot when-dot--gap"></span>Not enough data</li>
          {/if}
          {#if slices.some((b) => b.status === "hidden")}
            <li><span class="when-dot when-dot--gap"></span>Hidden by eBird</li>
          {/if}
          {#if inDistrict?.limited[month] && now?.share}
            <li>Rough guide: few trips</li>
          {/if}
        </ul>
      </div>
      {#if seasons.length && arrival && !empty}
        <div class="when-info" bind:this={infoBox}>
          <button
            type="button"
            aria-label="How sure are the dates?"
            aria-expanded={infoOpen}
            aria-controls="when-info-text"
            onclick={() => (infoOpen = !infoOpen)}>i</button
          >
          <div id="when-info-text" role="status">
            {#if infoOpen}
              <p>
                <strong>How sure are the dates?</strong>
                {SURE[arrival.confidence]}.
                {#if datesFor}
                  They are for {datesFor}{own ? " as a whole" : `: too few sightings to date ${stateName} alone`}.
                {/if}
              </p>
            {/if}
          </div>
        </div>
      {/if}
      {#if bins && !empty}
        <div class="visually-hidden">
          <table>
            <caption>Share of bird trips in {place} that see the {name}</caption>
            <tbody>
              {#each bins as b, i (i)}
                <tr>
                  <th scope="row">{MONTH_NAMES[i]}</th>
                  <td>{b.share === null ? "no figure" : pct(b.share)}{inSeason?.[i] ? ", main season" : ""}</td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
      {/if}
    </div>

    <div class="when-side">
      <div class="when-tops">
        <p class="when-line" aria-live="polite">
          {line.lead}
          {#if line.odds}<strong>{line.odds}</strong> {line.rest}{/if}
          <span class="visually-hidden">({place})</span>
        </p>
        {#if line.best}
          <p class="when-line when-best">
            Best month
            <strong>{line.best.name}</strong>
            {line.best.picked ? "the one picked" : `seen on ${line.best.odds}`}
          </p>
        {/if}
      </div>
      <dl class="when-facts">
        {#each facts as f (f.label)}
          <div class="when-fact theme-light" class:when-fact--none={f.none}>
            <dt>{f.label}</dt>
            <dd class="when-value">{f.value}</dd>
            {#each f.notes.filter(Boolean) as note (note)}
              <dd class="when-note">{note}</dd>
            {/each}
          </div>
        {/each}
      </dl>
    </div>
  </div>
</div>

<style>
  /* The boxes keep their size whatever place is picked: each has room for its longest words, so
     only what is in them changes. */
  .when-all {
    display: grid;
    gap: var(--space-2);
    container-type: inline-size;
  }
  .when {
    position: relative;
    display: grid;
    grid-template-rows: auto 1fr;
    gap: var(--space-2);
    padding: var(--space-3);
    /* A soft cream light card (.theme-light) on the dark page (the palette's cream, half white), warm against the
       dial's greens, so the dial stands apart; its blank slices are white on it (below) */
    border: 1px solid var(--color-border);
    background: color-mix(in srgb, var(--cream) 50%, var(--white));
    border-radius: var(--radius);
    container-type: inline-size;
  }
  .when-all p {
    margin: 0;
  }
  /* Two lines, used or not: a gap over the dial, which stays where it is whatever the name */
  .when-place {
    min-height: 2.6em;
    margin: 0;
    font-size: 1rem;
    line-height: 1.3;
    text-align: center;
  }
  .when-main {
    display: grid;
    align-content: center;
    gap: var(--space-2);
    justify-items: center;
  }
  .when-dial {
    display: block;
    width: 100%;
    max-width: 17rem;
  }
  .when-dial:focus-visible {
    outline: 2px solid var(--color-focus);
    outline-offset: 2px;
    border-radius: var(--radius);
  }
  .when-slice {
    cursor: pointer;
  }
  /* The circle's edge, so the dial reads as one round thing with the months inside it */
  .when-ring {
    fill: none;
    stroke: var(--color-border-strong);
    stroke-width: 1.5;
  }
  /* Each month's full slice shows faintly, so a short one reads as part of the circle */
  .when-track {
    fill: var(--color-background);
    stroke: var(--color-border);
    stroke-width: 1;
  }
  .when-gap {
    fill: none;
    stroke: var(--color-border-strong);
    stroke-dasharray: 3 3;
  }
  .when-slice:hover .when-track,
  .when-on .when-track {
    fill: var(--color-background);
  }
  /* The picked month: a white edge round its whole slice, drawn over the fill; white stands
     apart from every green, and yellow stays for the open tab */
  .when-outline {
    fill: none;
    stroke: var(--color-text);
    stroke-width: 2.5;
    stroke-linejoin: round;
  }
  .when-dial text {
    text-anchor: middle;
    font-size: 11.5px;
    fill: var(--color-text-muted);
  }
  /* Inside the slices, over any green: light text with a dark edge, readable on every shade */
  .when-dial .when-month {
    dominant-baseline: central;
    font-size: 13px;
    font-weight: 600;
    letter-spacing: 0.04em;
    fill: var(--color-text);
    stroke: var(--color-background);
    stroke-width: 3px;
    stroke-linejoin: round;
    paint-order: stroke;
    pointer-events: none;
  }
  .when-on text {
    font-weight: 700;
    fill: var(--color-text);
  }
  .when-dial .when-pct {
    font-size: 27px;
    font-weight: 700;
    fill: var(--color-text);
  }
  .when-dial .when-none {
    font-size: 14px;
    font-weight: 700;
    fill: var(--color-text);
  }
  .when-info button {
    position: absolute;
    left: var(--space-2);
    bottom: var(--space-2);
    width: 1.3rem;
    height: 1.3rem;
    padding: 0;
    border: 1px solid var(--color-border-strong);
    border-radius: 50%;
    background: var(--color-background);
    color: var(--color-text);
    font: inherit;
    font-size: 0.75rem;
    font-weight: 700;
    line-height: 1;
    cursor: pointer;
  }
  /* Small to look at, still easy to tap */
  .when-info button::after {
    content: "";
    position: absolute;
    inset: -0.5rem;
  }
  .when-info button:hover,
  .when-info button[aria-expanded="true"] {
    background: var(--color-surface-hover);
  }
  .when-info p {
    position: absolute;
    z-index: 1;
    left: var(--space-2);
    bottom: calc(var(--space-2) + 1.75rem);
    width: min(15rem, calc(100% - 2 * var(--space-2)));
    padding: var(--space-2) var(--space-3);
    border: 1px solid var(--color-border-strong);
    border-radius: var(--radius);
    background: var(--color-background);
    box-shadow: 0 4px 16px rgb(0 0 0 / 0.15);
    font-size: 0.85rem;
    line-height: 1.4;
  }
  .when-info strong {
    display: block;
  }
  .when-note {
    font-size: 0.8rem;
    color: var(--color-text-muted);
  }
  .when-key {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    align-content: flex-start;
    gap: 0.25rem var(--space-3);
    font-size: 0.8rem;
    line-height: 1.5;
    /* Two lines, used or not, so the dial stays where it is */
    min-height: calc(3em + 0.25rem);
  }
  .when-key .when-scale {
    flex-basis: 100%;
    justify-content: center;
  }
  /* The dial's steps as flat swatches: light (less often) to deep (more often) */
  .when-ramp {
    display: flex;
    gap: 2px;
  }
  .when-ramp > span {
    width: 0.9rem;
    height: 0.6rem;
    border-radius: 2px;
  }
  .when-key li {
    display: flex;
    align-items: center;
    gap: 0.4rem;
  }
  .when-dot {
    width: 0.75rem;
    height: 0.75rem;
    border-radius: 2px;
  }
  .when-none-dot {
    width: 0.55rem;
    height: 0.55rem;
    flex: none;
    margin-inline: 0.1rem;
    border-radius: 50%;
    background: var(--black);
  }
  .when-dot--gap {
    background: none;
    border: 1px dashed var(--color-border-strong);
  }
  /* The boxes sit two by two under the dial on a phone, stacked beside it in the column by the
     map, and two by two beside it where there is more room */
  .when-body {
    display: grid;
    gap: var(--space-2);
  }
  .when-side {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
  }
  .when-side > .when-facts {
    flex: 1;
  }
  .when-tops > .when-line {
    position: relative;
    display: grid;
    align-content: center;
    min-height: 5.6rem;
    padding: var(--space-2);
    border-radius: var(--radius);
    background: var(--color-text);
    color: var(--color-background);
    font-size: 0.8rem;
    line-height: 1.3;
    text-align: center;
    text-wrap: balance;
  }
  .when-line strong {
    display: block;
    font-size: 1.3rem;
    line-height: 1.2;
  }
  /* The month's odds and the best month, two cards side by side */
  .when-tops {
    display: grid;
    grid-auto-flow: column;
    grid-auto-columns: minmax(0, 1fr);
    gap: var(--space-2);
  }
  .when-tops > .when-line {
    margin: 0;
  }
  .when-facts {
    margin: 0;
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: var(--space-2);
  }
  @container (min-width: 25rem) {
    .when-body {
      grid-template-columns: minmax(0, 1fr) 10rem;
    }
    .when-facts {
      grid-template-columns: minmax(0, 1fr);
    }
  }
  @container (min-width: 38rem) {
    .when-body {
      grid-template-columns: 19rem minmax(0, 1fr);
    }
    .when-facts {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }
  }
  .when-fact {
    display: flex;
    flex-direction: column;
    min-height: 5.6rem;
    padding-bottom: 0.3rem;
    border: 1px solid var(--color-border);
    border-radius: var(--radius);
    overflow: hidden;
    /* Each box a tint of its own idea (below), each a light card (.theme-light) on the dark page; an empty one keeps its tint, dashed */
    background: var(--fact-fill);
    text-align: center;
    text-wrap: balance;
  }
  /* One colour per box, in their fixed order (see facts): a light tint for the box with ink
     text, and a dark shade of it for the header strip with white text (all over 5:1).
     In India: green, home. Best months: amber, the high season. Arrival: teal, coming in.
     Departure: dusk indigo, leaving. */
  .when-fact {
    --fact-head: var(--green);
    --fact-fill: #e6f2ea;
  }
  .when-fact:nth-child(2) {
    --fact-head: #8a5a00;
    --fact-fill: #fbefd2;
  }
  .when-fact:nth-child(3) {
    --fact-head: #0b6e66;
    --fact-fill: #daf0ec;
  }
  .when-fact:nth-child(4) {
    --fact-head: #4b4f9a;
    --fact-fill: #e5e6f6;
  }
  .when-fact dt {
    margin-bottom: 0.3rem;
    padding: 0.45rem var(--space-2);
    background: var(--fact-head);
    color: var(--white);
    font-size: 0.8rem;
    font-weight: 700;
    letter-spacing: 0.02em;
  }
  .when-fact dd {
    margin: 0;
    padding-inline: 0.25rem;
    line-height: 1.3;
  }
  .when-value {
    font-size: 1.1rem;
    font-weight: 700;
    color: var(--color-text);
  }
  /* The answer sits in the middle of whatever height its box has */
  .when-fact dt + dd {
    margin-top: auto;
  }
  .when-fact dd:last-child {
    margin-bottom: auto;
  }
  .when-fact .when-note {
    margin-top: 0.1rem;
    font-size: 0.8rem;
  }
  /* On a short laptop screen the boxes close up, to leave room for the list of places under them */
  @media (min-width: 64rem) and (max-height: 52rem) {
    .when-fact,
    .when-tops > .when-line {
      min-height: 4.8rem;
    }
    .when-fact dt {
      margin-bottom: 0.1rem;
      padding-block: 0.2rem;
    }
  }
  /* Stacked beside the dial, five boxes leave the places little room on most laptops */
  @media (min-width: 64rem) and (max-height: 60rem) {
    @container (max-width: 37.99rem) {
      .when-fact,
      .when-tops > .when-line {
        min-height: 4.8rem;
      }
      .when-fact dt {
        margin-bottom: 0.1rem;
        padding-block: 0.2rem;
      }
    }
  }
  /* On a laptop the card is kept compact, so the list of places under it (SpeciesPlaces) gets
     more of the column's height: a smaller dial in a narrower column, lower boxes */
  @media (min-width: 64rem) and (min-height: 34rem) {
    .when {
      gap: var(--space-1);
      padding: var(--space-2) var(--space-3);
    }
    .when-place {
      min-height: 1.3em;
    }
    .when-dial {
      max-width: 14.25rem;
    }
    .when-key {
      min-height: 0;
    }
    .when-fact,
    .when-tops > .when-line {
      min-height: 4.2rem;
    }
    .when-fact dt {
      margin-bottom: 0.1rem;
      padding-block: 0.2rem;
    }
    /* The boxes two by two in a narrow block, about as tall as the dial; the dial gets the rest
       of the width. From 32rem, so the boxes don't stack five high on smaller laptops */
    @container (min-width: 32rem) {
      .when-body {
        grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
      }
      .when-facts {
        grid-template-columns: repeat(2, minmax(0, 1fr));
      }
    }
  }
  /* Phones and tablets: the four boxes in one row that scrolls sideways, each snapping into place */
  @media (max-width: 59.99rem) {
    /* One column only where the boxes sat under the dial; the wider layouts keep their columns */
    @container (max-width: 24.99rem) {
      .when-body {
        grid-template-columns: minmax(0, 1fr);
      }
    }
    .when-side,
    .when-side > .when-facts {
      min-width: 0;
    }
    .when-side > .when-facts {
      flex: none;
    }
    .when-facts,
    .when-body .when-facts {
      display: flex;
      gap: var(--space-2);
      overflow-x: auto;
      scroll-snap-type: x mandatory;
      overscroll-behavior-x: contain;
      padding-bottom: 10px; /* room for the scroll bar, so it doesn't sit on the boxes */
      scrollbar-width: thin;
      scrollbar-color: var(--color-border-strong) transparent;
    }
    .when-facts::-webkit-scrollbar {
      height: 4px;
    }
    .when-facts::-webkit-scrollbar-thumb {
      background: var(--color-border-strong);
      border-radius: 2px;
    }
    .when-fact {
      flex: 0 0 9.5rem;
      scroll-snap-align: start;
    }
  }
  /* Nothing to show: dashed, like a month with no figure on the dial */
  .when-fact--none {
    border-style: dashed;
    border-color: var(--color-border-strong);
  }
  .when-fact--none .when-value {
    font-size: 0.85rem;
    font-weight: 400;
    color: var(--color-text-muted);
  }
  .visually-hidden {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip: rect(0 0 0 0);
  }
</style>
