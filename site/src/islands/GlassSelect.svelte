<script lang="ts" module>
/** One choice in a GlassSelect; options with the same `group` in a row are listed under it. */
export interface GlassOption {
  value: string;
  label: string;
  disabled?: boolean;
  group?: string;
}
</script>

<script lang="ts">
/**
 * A dropdown whose list is the shared glass panel (.glass-pop, global.css), like the local
 * names on the species page, in place of the browser's own <select> list, which can't be styled.
 * The button has no look of its own (.gsel): the place that uses it styles it through `class`.
 * Keys as in a select: arrows, Home/End, Enter or Space, Esc, and typing to jump.
 */
import { focusChosen, follow, listKeys } from "../lib/glass-pop";

interface Props {
  value: string;
  options: GlassOption[];
  onchange: (value: string) => void;
  disabled?: boolean;
  /** Classes for the button. */
  class?: string;
  /** The id of the visible label, or else `label` for screen readers. */
  labelledby?: string;
  label?: string;
  /** A small heading at the top of the list. */
  heading?: string;
  /** Shown on the button when no option has the value. */
  placeholder?: string;
  /** Always open the list under the button (it scrolls inside), never above. */
  down?: boolean;
  /** Classes for the list. */
  popClass?: string;
}
let {
  value,
  options,
  onchange,
  disabled = false,
  class: cls = "",
  labelledby,
  label,
  heading,
  placeholder = "",
  down = false,
  popClass = "",
}: Props = $props();

const uid = $props.id();
const id = `gsel-${uid}`;
let button = $state<HTMLButtonElement>();
let pop = $state<HTMLElement>();
let open = $state(false);
const current = $derived(options.find((o) => o.value === value));
/** Options in runs of the same group, in their order. */
const runs = $derived.by(() => {
  const out: { group?: string; items: GlassOption[] }[] = [];
  for (const o of options) {
    const last = out.at(-1);
    if (last && last.group === o.group) last.items.push(o);
    else out.push({ group: o.group, items: [o] });
  }
  return out;
});

const usable = () =>
  pop ? [...pop.querySelectorAll<HTMLElement>('[role=option]:not([aria-disabled="true"])')] : [];
function pick(option: HTMLElement) {
  pop?.hidePopover();
  const v = option.dataset.value ?? "";
  if (v !== value) onchange(v);
}
const onkeydown = listKeys(usable, pick, () => pop?.hidePopover());

let stop: (() => void) | undefined;
function ontoggle(e: Event) {
  if (!button || !pop) return;
  open = (e as ToggleEvent).newState === "open";
  if (open) {
    pop.style.minWidth = `${button.offsetWidth}px`;
    stop = follow(button, pop, down);
    focusChosen(usable());
  } else {
    stop?.();
    stop = undefined;
    if (pop.contains(document.activeElement) || document.activeElement === document.body) {
      button.focus();
    }
  }
}
function onclick(e: MouseEvent) {
  const option = (e.target as Element).closest<HTMLElement>("[role=option]");
  if (option && option.getAttribute("aria-disabled") !== "true") pick(option);
}
</script>

<button
  bind:this={button}
  type="button"
  class="gsel {cls}"
  popovertarget={id}
  aria-haspopup="listbox"
  aria-expanded={open}
  aria-controls={id}
  aria-labelledby={labelledby ? `${labelledby} ${id}-value` : undefined}
  aria-label={labelledby ? undefined : label}
  {disabled}
>
  <span class="gsel__value" id="{id}-value">{current?.label ?? placeholder}</span>
</button>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions, a11y_click_events_have_key_events -->
<div
  bind:this={pop}
  {id}
  popover="auto"
  class="glass glass-pop glass-pop--plain {popClass}"
  role="listbox"
  aria-labelledby={labelledby}
  aria-label={labelledby ? undefined : label}
  tabindex="-1"
  {ontoggle}
  {onkeydown}
  {onclick}
>
  {#if heading}<p class="glass-pop__head" aria-hidden="true">{heading}</p>{/if}
  {#each runs as run, i (i)}
    <div class="glass-pop__group" role={run.group ? "group" : "presentation"} aria-label={run.group}>
      {#if run.group}<p class="glass-pop__group-name" aria-hidden="true">{run.group}</p>{/if}
      {#each run.items as o (o.value)}
        <div
          class="glass-pop__option"
          role="option"
          tabindex="-1"
          aria-selected={o.value === value}
          aria-disabled={o.disabled ? "true" : undefined}
          data-value={o.value}
        >
          <span class="glass-pop__name">{o.label}</span>
          <svg class="glass-pop__tick" viewBox="0 0 16 16" aria-hidden="true">
            <path
              d="m3.5 8.5 3 3 6-7"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
              stroke-linejoin="round"
            ></path>
          </svg>
        </div>
      {/each}
    </div>
  {/each}
</div>
