<!--
  The loading animation: the bird-P logo (components/Logo.astro) nods, wags its stem like a tail,
  chirps and blinks inside a ring of twelve dots, where a soft glow travels slowly round. Pure CSS, so Astro pages can use it
  without hydrating it. Put it inside the element that has role="status"; the label is its text.
  size "lg": the ring above the label, centred (map and chart spaces). "sm": a small ring beside
  the label, in line with text (badges, counts, notes).
  Colours follow the surrounding colour-scheme (light-dark()), so it works on light and dark areas.
  Under prefers-reduced-motion the bird stays still and the glow goes round slowly.
-->
<script lang="ts">
interface Props {
  label: string;
  size?: "lg" | "sm";
}
const { label, size = "lg" }: Props = $props();
const id = $props.id();

/** Twelve dots on a circle round the bird, clockwise from the top. */
const DOTS = Array.from({ length: 12 }, (_, i) => {
  const a = (i / 12) * 2 * Math.PI;
  return [+(120 + 106 * Math.sin(a)).toFixed(1), +(120 - 106 * Math.cos(a)).toFixed(1)];
});
</script>

<span class="ld ld--{size}">
  <svg class="ld-mark" viewBox="0 0 240 240" aria-hidden="true" focusable="false">
    <defs>
      <clipPath id="{id}-c"><circle cx="112" cy="66" r="31" /></clipPath>
    </defs>
    {#each DOTS as [x, y], i (i)}
      <circle class="ld-dot" cx={x} cy={y} r="11" style="--i: {i}" />
    {/each}
    <svg x="63" y="44" width="114" height="150" viewBox="40 4 154 204" overflow="visible">
      <g class="ld-bird">
        <circle class="ld-ring" cx="112" cy="66" r="31" />
        <path
          class="ld-p"
          fill-rule="evenodd"
          d="M52 16H112A50 50 0 0 1 112 116H52Z M82 66a30 30 0 1 0 60 0a30 30 0 1 0 -60 0Z"
        />
        <rect class="ld-p ld-stem" x="52" y="108" width="34" height="88" />
        <path class="ld-beak ld-up" d="M153 37.4Q172 54 182 77L161.7 71A50 50 0 0 0 153 37.4Z" />
        <path class="ld-beak ld-lo" d="M161.7 71L182 77Q164 89 143 105.2A50 50 0 0 0 161.7 71Z" />
        <circle class="ld-pupil" cx="117" cy="66" r="14" />
        <g clip-path="url(#{id}-c)"><rect class="ld-p ld-lid" x="76" y="-30" width="72" height="66" /></g>
      </g>
    </svg>
  </svg>
  <span class="ld-label">{label}</span>
</span>

<style>
  .ld {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: var(--space-2);
    padding-block: var(--space-3);
    text-align: center;
  }
  .ld--lg .ld-mark {
    width: 3.5rem;
  }
  .ld--sm {
    display: inline-flex;
    flex-direction: row;
    gap: 0.45em;
    padding: 0;
    text-align: start;
    vertical-align: middle;
  }
  .ld--sm .ld-mark {
    width: 1.5em;
    flex: none;
  }
  .ld-mark {
    display: block;
    height: auto;
    overflow: visible;
  }

  /* Colours: the logo's (global.css --logo-*), per light or dark surroundings */
  .ld-ring {
    fill: light-dark(transparent, #f4efe3);
  }
  .ld-p {
    fill: light-dark(#17633e, #2e9467);
  }
  .ld-beak {
    fill: #ff9933;
  }
  .ld-pupil {
    fill: #0e1b16;
  }

  /* The dots: a glow goes round once every 3.6 s, each dot brightening, swelling and fading in turn */
  .ld-dot {
    fill: #3fae7a;
    opacity: 0.22;
    transform-box: fill-box;
    transform-origin: center;
    animation: ld-glow 3.6s ease-out infinite;
    animation-delay: calc(var(--i) * 0.3s - 3.6s);
  }
  @keyframes ld-glow {
    0% {
      fill: light-dark(#1f7a4d, #ffd23f);
      opacity: 1;
      transform: scale(1.35);
    }
    45%,
    100% {
      fill: #3fae7a;
      opacity: 0.22;
      transform: scale(1);
    }
  }

  /* The bird: nods, wags its tail, opens its beak from the middle, double-blinks */
  .ld-bird,
  .ld-bird * {
    transform-box: view-box;
  }
  .ld-bird {
    transform-origin: 112px 196px;
    animation: ld-bob 3.6s ease-in-out infinite;
  }
  .ld-stem {
    transform-origin: 69px 112px;
    animation: ld-tail 3.6s ease-in-out infinite;
  }
  .ld-up {
    transform-origin: 161.7px 71px;
    animation: ld-upper 3.6s ease-in-out infinite;
  }
  .ld-lo {
    transform-origin: 161.7px 71px;
    animation: ld-lower 3.6s ease-in-out infinite;
  }
  .ld-lid {
    animation: ld-blink 3.6s ease-in-out infinite;
  }
  @keyframes ld-bob {
    0%,
    100% {
      transform: rotate(0) translateY(0);
    }
    30% {
      transform: rotate(4deg) translateY(-4px);
    }
    55% {
      transform: rotate(-2deg);
    }
  }
  @keyframes ld-tail {
    0%,
    20%,
    46%,
    100% {
      transform: none;
    }
    26% {
      transform: skewX(9deg);
    }
    32% {
      transform: skewX(-7deg);
    }
    38% {
      transform: skewX(4deg);
    }
  }
  @keyframes ld-upper {
    0%,
    40%,
    45%,
    49%,
    55%,
    100% {
      transform: none;
    }
    42%,
    43%,
    51%,
    53% {
      transform: rotate(-9deg);
    }
  }
  @keyframes ld-lower {
    0%,
    40%,
    45%,
    49%,
    55%,
    100% {
      transform: none;
    }
    42%,
    43%,
    51%,
    53% {
      transform: rotate(9deg);
    }
  }
  @keyframes ld-blink {
    0%,
    68%,
    74%,
    80%,
    86%,
    100% {
      transform: translateY(0);
    }
    71%,
    83% {
      transform: translateY(64px);
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .ld-bird,
    .ld-bird * {
      animation: none;
    }
    .ld-dot {
      animation-duration: 7.2s;
      animation-delay: calc(var(--i) * 0.6s - 7.2s);
    }
  }
</style>
