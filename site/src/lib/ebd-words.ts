/**
 * The published eBird bundles in plain words: why a feature has nothing to show for a bird, and
 * which eBird release the numbers came from. The pipeline's own reasons are written for its
 * reports ("tier C: 120 records; needs tier A"), so they are put in a visitor's words here.
 */
import { type EbdSpeciesBundle, type EbdStamp, hasResult } from "@parava/shared";

/** The sections of the species page (SpeciesEbd.astro), in page order, by registry name. */
export const EBD_SECTIONS: readonly [feature: string, title: string][] = [
  ["phenology", "Arrival and departure"],
  ["arrival_shift", "Is arrival shifting?"],
  ["state_species", "Where in India, state by state"],
  ["district_month", "Best districts and months"],
  ["range_season", "Two homes: winter and summer"],
  ["year_vs_normal", "This year vs normal"],
  ["gathering", "Big gatherings"],
];

const HIDDEN = /\b(hidden|hides|withheld)\b/;
const TOO_FEW = "Too few eBird sightings so far to work this out.";

/** Features that only fit migrants. */
function notMigrant(reason: string): string {
  if (reason.includes("extirpated")) return "It no longer comes to India.";
  if (reason.includes("uncertain")) return "It isn't known whether this bird migrates.";
  if (reason.includes("altitudinal"))
    return "It moves up and down the hills with the seasons, rather than arriving from elsewhere.";
  if (reason.includes("local-migrant"))
    return "It only moves about locally, so it has no clear arrival or departure.";
  return "It isn't a migrant, so it has no arrival or departure.";
}

function why(feature: string, status: string, reason: string): string {
  if (HIDDEN.test(reason)) return "eBird hides this bird's records to protect it.";
  switch (feature) {
    case "phenology":
      return status === "not_applicable" ? notMigrant(reason) : TOO_FEW;
    case "arrival_shift":
      if (status === "not_applicable") return notMigrant(reason);
      return reason.startsWith("no region has")
        ? "No state or latitude has enough years of arrival dates yet."
        : TOO_FEW;
    case "range_season":
      if (reason.includes("winter only"))
        return "It is in India in winter only, so there is no summer range to compare.";
      if (reason.includes("summer only"))
        return "It is in India in summer only, so there is no winter range to compare.";
      if (reason.includes("extirpated")) return "It no longer comes to India.";
      if (reason.includes("passage-migrant") || reason.includes("passes through"))
        return "It only passes through, with no winter or summer range in India.";
      if (reason.includes("no clear seasonal shift"))
        return "It is found in much the same places in winter and summer.";
      return "Too few eBird sightings in winter or summer to compare the two.";
    case "year_vs_normal":
      return "Too few eBird sightings to tell an unusual year from chance.";
    case "gathering":
      return status === "not_applicable"
        ? "It isn't usually reported in big flocks."
        : "Too few eBird counts so far to find its flocks.";
    default:
      return TOO_FEW;
  }
}

/**
 * The sections a bird doesn't have, each with the reason. A bird with no public eBird records
 * at all gets one line for the lot (title null).
 */
export function missingSections(
  b: Pick<EbdSpeciesBundle, "features" | "profile">,
): { title: string | null; why: string }[] {
  const gone = EBD_SECTIONS.flatMap(([key, title]): { title: string | null; why: string }[] => {
    const f = b.features[key];
    return !f || (hasResult(f.status) && f.result)
      ? []
      : [{ title, why: why(key, f.status, f.reason ?? "") }];
  });
  if (b.profile.nRecords > 0 || gone.length < EBD_SECTIONS.length) {
    // Without an arrival there is no shift either: don't give the same reason twice
    return gone.filter((g, i) => i === 0 || g.why !== gone[i - 1]?.why);
  }
  const hidden = Object.values(b.features).some((f) => HIDDEN.test(f.reason ?? ""));
  return [
    {
      title: null,
      why: hidden
        ? "eBird hides this bird's records to protect it, so there are no sightings to show."
        : "Nobody has reported this bird in India on eBird since 2000.",
    },
  ];
}

const MONTH_NAME: Record<string, string> = {
  Jan: "January",
  Feb: "February",
  Mar: "March",
  Apr: "April",
  May: "May",
  Jun: "June",
  Jul: "July",
  Aug: "August",
  Sep: "September",
  Oct: "October",
  Nov: "November",
  Dec: "December",
};

const DAY = new Intl.DateTimeFormat("en-IN", {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "Asia/Kolkata",
});

/** "October 2026 release, worked out on 16 Dec 2026"; an unknown release code is shown as it is. */
export function stampWords(s: Pick<EbdStamp, "release" | "builtAt">): string {
  const m = /rel([A-Z][a-z]{2})-(\d{4})$/.exec(s.release);
  const month = m && MONTH_NAME[m[1] as string];
  return `${month ? `${month} ${m[2]}` : s.release} release, worked out on ${DAY.format(new Date(s.builtAt))}`;
}
