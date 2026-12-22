/**
 * The migrant-type icons as SVG path data on a 16×16 grid, drawn as 1.6-wide round strokes:
 * a snowflake for winter visitors, a sun for summer visitors, arrows up and down for passage
 * migrants and a filled round dot for birds that move within India. Drawn by KindIcon.
 */
import type { MigrantKind } from "./migration";

export const KIND_ICON_PATHS: Record<MigrantKind, string[]> = {
  winter: [
    "M8 14.3V1.7M2.54 11.15l10.92-6.3M2.54 4.85l10.92 6.3M6.66 2.46 8 3.8l1.34-1.34M12.13 4.06l-.49 1.84 1.83.49M13.47 9.61l-1.83.49.49 1.84M9.34 13.54 8 12.2l-1.34 1.34M3.87 11.94l.49-1.84-1.83-.49M2.53 6.39l1.83-.49-.49-1.84",
  ],
  summer: [
    "M10.9 8a2.9 2.9 0 1 1-5.8 0a2.9 2.9 0 1 1 5.8 0Z",
    "M13.2 8H15M11.68 11.68l1.27 1.27M8 13.2V15M4.32 11.68l-1.27 1.27M2.8 8H1M4.32 4.32 3.05 3.05M8 2.8V1M11.68 4.32l1.27-1.27",
  ],
  passage: ["M5 14V2.3M2.3 5 5 2.3 7.7 5M11 2v11.7M8.3 11 11 13.7l2.7-2.7"],
  // A filled round dot, as the map draws these birds
  within: ["M12.5 8a4.5 4.5 0 1 1-9 0a4.5 4.5 0 1 1 9 0Z"],
};
