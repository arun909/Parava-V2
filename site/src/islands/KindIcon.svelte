<script lang="ts">
/**
 * The type of migrant as a small line icon in its colour: a snowflake for winter visitors, a
 * sun for summer visitors, arrows up and down for passage migrants (through in spring, back in
 * autumn) and a filled round dot for birds that move within India. Plain strokes, not emoji, so
 * they sit with the page's type; the icon tells the type even without its colour.
 * Decorative: the type is always named in text nearby.
 */
import { KIND_ICON_PATHS } from "../lib/kind-icons";
import type { MigrantKind } from "../lib/migration";

let { kind }: { kind: MigrantKind } = $props();
</script>

<svg class="ki ki-{kind}" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
  {#each KIND_ICON_PATHS[kind] as d}<path {d} />{/each}
</svg>

<style>
  .ki {
    flex: none;
    width: 1rem;
    height: 1rem;
    fill: none;
    stroke: currentColor;
    stroke-width: 1.9;
    stroke-linecap: round;
    stroke-linejoin: round;
    vertical-align: -0.15em;
  }
  .ki-winter { color: var(--color-kind-winter); }
  .ki-summer { color: var(--color-kind-summer); }
  .ki-passage { color: var(--color-kind-passage); }
  .ki-within { color: var(--color-kind-within); fill: currentColor; }
  /* On a dark, selected background the type colours are too dark to see: take the text colour
     there; the shape still says which type it is. */
  :global([aria-pressed="true"]) .ki,
  :global(.mm-pill-on) .ki {
    color: inherit;
  }
</style>
