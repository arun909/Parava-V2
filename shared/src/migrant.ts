/**
 * Which kind of migrant a bird is in India, from the India Checklist's national migratory
 * status (e.g. 'winter-migrant-and-localized-summer-migrant'): the first migratory part
 * decides it, the rest becomes a short note. It is a status for India as a whole, not for
 * one state. Used by the site's Migration page and by the route builder to pick species.
 */

export type MigrantKind = "winter" | "summer" | "passage" | "within";

function partKind(part: string): MigrantKind | null {
  if (part.startsWith("within-india")) return "within";
  if (part.includes("winter")) return "winter";
  if (part.includes("summer")) return "summer";
  if (part.startsWith("passage")) return "passage";
  return null;
}

const PART_NOTE: [RegExp, string][] = [
  [/^resident$/, "Also resident"],
  [/^localized-summer/, "Some breed in India"],
  [/^localized-winter/, "Some winter in India"],
  [/^winter/, "More arrive in winter"],
  [/^summer/, "More arrive in summer"],
  [/^passage/, "Also passes through"],
  [/^within-india/, "Also moves within India"],
];

/**
 * The kind of migrant a national status describes, and a note for the rest of it.
 * Null for residents, local and altitudinal movers, and populations that no longer occur.
 */
export function migrantKind(
  status: string | null | undefined,
): { kind: MigrantKind; note: string | null } | null {
  if (!status || status.includes("extirpated")) return null;
  const parts = status.split("-and-");
  const i = parts.findIndex((p) => partKind(p) !== null);
  const main = parts[i];
  if (main === undefined) return null;
  const kind = partKind(main) as MigrantKind;
  const rest = parts.filter((_, j) => j !== i);
  const note = rest.map((p) => PART_NOTE.find(([re]) => re.test(p))?.[1]).find(Boolean) ?? null;
  return { kind, note };
}
