<script lang="ts">
/**
 * The chart of "This year vs normal" (year_vs_normal) on the species page: this year's weekly
 * share of outings reporting the bird as a line, over the normal range (10th–90th percentile of
 * the normal years) as a band, with weeks above or below it marked. India is rendered at build
 * time; picking a state fetches the bird's eBird bundle.
 */
import { pct, YVN_INDIA, type YvnLabel, type YvnRegion, type YvnResult } from "@parava/shared";
import { loadEbd } from "../lib/ebd-client";
import { MONTHS, weekDates, weekRuns } from "../lib/weeks";
import Loader from "./Loader.svelte";

let {
  slug,
  name,
  year,
  normalYears,
  india,
  states,
}: {
  slug: string;
  name: string;
  year: number;
  normalYears: [number, number];
  india: YvnRegion;
  /** States with their own comparison, by name. */
  states: { code: string; name: string }[];
} = $props();

let scope = $state<string>(YVN_INDIA);
let regions = $state<YvnRegion[] | null>(null);
let failed = $state(false);

async function pick() {
  failed = false;
  if (scope === YVN_INDIA || regions) return;
  const bundle = await loadEbd(slug);
  const result = bundle?.features.year_vs_normal?.result as YvnResult | undefined;
  if (result) regions = result.regions;
  else failed = true;
}

const region = $derived(
  scope === YVN_INDIA ? india : (regions?.find((r) => r.scope === scope) ?? null),
);
const place = $derived(
  scope === YVN_INDIA ? "India" : (states.find((s) => s.code === scope)?.name ?? scope),
);

const W = 10; // chart units a week
const H = 100;
const rows = $derived(
  (region?.weeks ?? []).map(([week, lists, hits, share, lo, , hi, label]) => ({
    week,
    lists,
    hits,
    share,
    lo,
    hi,
    label,
  })),
);
const top = $derived(Math.max(0.001, ...rows.map((r) => Math.max(r.share, r.hi))));
// Headroom for the marks
const y = (share: number) => H - (share / top) * (H - 12);
const x = (week: number) => (week - 0.5) * W;
/** The line, broken where a week is missing; a lone week becomes a dot (round line caps). */
const line = $derived(
  weekRuns(rows.map((r) => r.week))
    .map(([from, to]) => {
      const pts = rows.filter((r) => r.week >= from && r.week <= to);
      const d = pts.map((r) => `${x(r.week)} ${y(r.share)}`).join("L");
      return `M${d}${pts.length === 1 ? "h0.01" : ""}`;
    })
    .join(""),
);
const WORD: Record<YvnLabel, string> = {
  above: "above normal",
  within: "normal",
  below: "below normal",
};
const dates = (label: YvnLabel) =>
  weekRuns(rows.filter((r) => r.label === label).map((r) => r.week))
    .map(([from, to]) => weekDates(from, to))
    .join(", ");
const fine = (share: number) =>
  share > 0 && share < 0.1 ? `${(share * 100).toFixed(share < 0.001 ? 2 : 1)}%` : pct(share);
const fmt = (n: number) => n.toLocaleString("en-IN");
</script>

{#if states.length}
  <label class="yn-pick">
    <span>Where:</span>
    <select bind:value={scope} onchange={pick}>
      <option value={YVN_INDIA}>All of India</option>
      {#each states as s (s.code)}
        <option value={s.code}>{s.name}</option>
      {/each}
    </select>
  </label>
{/if}

{#if region}
  <p>
    In {place}, {region.within} of {rows.length} weeks so far in {year} were normal for the {name}.
    {#if region.above}<strong>Above normal:</strong> {dates("above")}.{/if}
    {#if region.below}<strong>Below normal:</strong> {dates("below")}.{/if}
  </p>
  <ul class="yn-key">
    <li><span class="yn-line"></span>{year}</li>
    <li><span class="yn-band"></span>Normal range, {normalYears[0]}–{normalYears[1]}</li>
    {#if region.above}<li><span aria-hidden="true">▲</span>Above normal</li>{/if}
    {#if region.below}<li><span aria-hidden="true">▼</span>Below normal</li>{/if}
  </ul>
  <div class="yn-plot">
    <svg
      viewBox={`0 0 ${48 * W} ${H}`}
      preserveAspectRatio="none"
      role="img"
      aria-label={`Share of outings in ${place} reporting the ${name} each week of ${year}, against the normal range`}
    >
      {#each rows as r (r.week)}
        <rect
          class="yn-range"
          x={(r.week - 1) * W}
          y={y(r.hi)}
          width={W}
          height={Math.max(0.5, y(r.lo) - y(r.hi))}
        />
      {/each}
      <path class="yn-year" d={line} />
      {#each rows as r (r.week)}
        <rect class="yn-hit" x={(r.week - 1) * W} y="0" width={W} height={H}>
          <title>{weekDates(r.week)}: {fine(r.share)} of {fmt(r.lists)} outings, {WORD[r.label]} (normal range {fine(r.lo)} to {fine(r.hi)})</title>
        </rect>
      {/each}
    </svg>
    {#each rows.filter((r) => r.label !== "within") as r (r.week)}
      <span
        class="yn-mark"
        class:yn-mark--below={r.label === "below"}
        style:left={`${(x(r.week) / (48 * W)) * 100}%`}
        style:top={`${y(r.share)}%`}
        aria-hidden="true">{r.label === "above" ? "▲" : "▼"}</span
      >
    {/each}
  </div>
  <div class="yn-axis" aria-hidden="true">
    {#each MONTHS as m (m)}<span>{m}</span>{/each}
  </div>
  <p class="yn-note">Highest point on the chart: {fine(top)} of outings.</p>
  <details>
    <summary>Show as a table</summary>
    <div class="table-scroll">
      <table class="data-table">
        <thead>
          <tr>
            <th scope="col">Week</th>
            <th scope="col">{year}</th>
            <th scope="col">Normal range</th>
            <th scope="col">Compared</th>
            <th scope="col">Outings</th>
            <th scope="col">Reporting it</th>
          </tr>
        </thead>
        <tbody>
          {#each rows as r (r.week)}
            <tr>
              <th scope="row">{weekDates(r.week)}</th>
              <td>{fine(r.share)}</td>
              <td>{fine(r.lo)} to {fine(r.hi)}</td>
              <td>{WORD[r.label]}</td>
              <td>{fmt(r.lists)}</td>
              <td>{fmt(r.hits)}</td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
  </details>
{:else}
  <p role="status">{#if failed}Couldn't load this state. Try again later.{:else}<Loader label="Loading…" />{/if}</p>
{/if}

<style>
  p {
    margin: 0 0 var(--space-2);
    max-width: 70ch;
  }
  summary {
    cursor: pointer;
  }
  .yn-pick {
    display: inline-flex;
    gap: 0.4rem;
    align-items: center;
    margin-bottom: var(--space-2);
    font-size: 0.9rem;
  }
  .yn-key {
    list-style: none;
    margin: 0 0 var(--space-2);
    padding: 0;
    display: flex;
    flex-wrap: wrap;
    gap: 0.3rem 1rem;
    font-size: 0.85rem;
  }
  .yn-key li {
    display: inline-flex;
    align-items: center;
    gap: 0.35rem;
  }
  .yn-line {
    width: 1.2rem;
    border-top: 2px solid #257de0;
  }
  .yn-band {
    width: 1.2rem;
    height: 0.8rem;
    background: var(--color-text-soft);
    opacity: 0.3;
  }
  .yn-plot {
    position: relative;
    height: 12rem;
    border-bottom: 1px solid var(--color-border-strong);
  }
  @media (min-width: 64rem) and (min-height: 34rem) {
    .yn-plot {
      flex: 1 0 12rem;
    }
  }
  .yn-plot svg {
    display: block;
    width: 100%;
    height: 100%;
    overflow: visible;
  }
  .yn-range {
    fill: var(--color-text-soft);
    opacity: 0.3;
    shape-rendering: crispEdges;
  }
  .yn-year {
    fill: none;
    stroke: #257de0;
    stroke-width: 2;
    stroke-linecap: round;
    stroke-linejoin: round;
    vector-effect: non-scaling-stroke;
  }
  .yn-hit {
    fill: transparent;
  }
  .yn-hit:hover {
    fill: var(--color-text);
    fill-opacity: 0.1;
  }
  /* Above the line for a high week, below it for a low one */
  .yn-mark {
    position: absolute;
    transform: translate(-50%, calc(-100% - 2px));
    font-size: 0.7rem;
    line-height: 1;
    pointer-events: none;
  }
  .yn-mark--below {
    transform: translate(-50%, 3px);
  }
  .yn-axis {
    display: grid;
    grid-template-columns: repeat(12, 1fr);
    margin-top: 0.2rem;
    font-size: 0.75rem;
    text-align: center;
    color: var(--color-text-muted);
  }
  .yn-note {
    margin-top: var(--space-2);
    font-size: 0.85rem;
  }
</style>
