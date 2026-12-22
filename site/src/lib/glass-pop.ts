/**
 * The glass lists that open from a button (.glass-pop in global.css): the local names on the
 * species page (SpeciesLocalNames.astro) and the dropdowns (GlassSelect.svelte). They are
 * popovers in the top layer, so they are placed here: under the button, or above it when there
 * is no room below, always inside the window, and kept there while the page scrolls.
 */
const GAP = 8;

/**
 * Puts the list under (or over) its button. With `down`, it always opens under the button and
 * is cut to the room left below (it scrolls inside), never flipping above.
 */
export function place(anchor: HTMLElement, pop: HTMLElement, down = false): void {
  const b = anchor.getBoundingClientRect();
  const below = innerHeight - b.bottom - GAP;
  if (down) pop.style.maxHeight = `${Math.min(416, Math.max(160, below - GAP))}px`; // 416 = the CSS cap, 26rem
  const w = pop.offsetWidth;
  const h = pop.offsetHeight;
  const left = Math.min(Math.max(GAP, b.left), innerWidth - w - GAP);
  const under = down || below >= h || below >= b.top;
  pop.style.left = `${Math.max(GAP, left)}px`;
  pop.style.top = `${Math.max(GAP, under ? b.bottom + GAP : b.top - GAP - h)}px`;
  pop.dataset.side = under ? "bottom" : "top";
}

/** Places the list and keeps it by its button while open; returns the function that stops. */
export function follow(anchor: HTMLElement, pop: HTMLElement, down = false): () => void {
  const again = () => place(anchor, pop, down);
  again();
  addEventListener("scroll", again, { capture: true, passive: true });
  addEventListener("resize", again);
  return () => {
    removeEventListener("scroll", again, { capture: true });
    removeEventListener("resize", again);
    if (down) pop.style.maxHeight = "";
  };
}

/**
 * The keys of a list: arrows, Home and End move between the options that can be picked, Enter
 * or Space picks, Tab closes, and typing a few letters jumps to the first option starting so.
 */
export function listKeys(
  usable: () => HTMLElement[],
  pick: (option: HTMLElement) => void,
  close: () => void,
): (e: KeyboardEvent) => void {
  let typed = "";
  let timer = 0;
  return (e) => {
    const list = usable();
    const at = list.indexOf(document.activeElement as HTMLElement);
    const go = (i: number) => list[Math.max(0, Math.min(i, list.length - 1))]?.focus();
    switch (e.key) {
      case "ArrowDown":
        e.preventDefault();
        return go(at + 1);
      case "ArrowUp":
        e.preventDefault();
        return go(at < 0 ? 0 : at - 1);
      case "Home":
        e.preventDefault();
        return go(0);
      case "End":
        e.preventDefault();
        return go(list.length - 1);
      case "Enter":
        e.preventDefault();
        if (at >= 0) pick(list[at]);
        return;
      case "Tab":
        return close();
    }
    if (e.key === " " && !typed) {
      e.preventDefault();
      if (at >= 0) pick(list[at]);
      return;
    }
    if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      typed += e.key.toLowerCase();
      clearTimeout(timer);
      timer = window.setTimeout(() => {
        typed = "";
      }, 700);
      const text = (o: HTMLElement) => (o.dataset.text ?? o.textContent ?? "").trim().toLowerCase();
      list.find((o) => text(o).startsWith(typed))?.focus();
    }
  };
}

/** Moves focus to the chosen option (or the first that can be picked) when a list opens. */
export function focusChosen(usable: HTMLElement[]): void {
  const chosen = usable.find((o) => o.getAttribute("aria-selected") === "true");
  (chosen ?? usable[0])?.focus();
}
