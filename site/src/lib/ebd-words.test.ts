import { describe, expect, test } from "bun:test";
import type { EbdFeatureResult, EbdProfile } from "@parava/shared";
import { EBD_SECTIONS, missingSections, stampWords } from "./ebd-words";

const profile = (nRecords: number): EbdProfile => ({
  dataTier: nRecords ? "A" : "none",
  movement: "resident",
  nRecords,
  firstYear: null,
  lastYear: null,
  nStates: 0,
});
const none = (status: EbdFeatureResult["status"], reason: string): EbdFeatureResult => ({
  status,
  reason,
  modelVersion: "1",
});
const all = (f: EbdFeatureResult) => Object.fromEntries(EBD_SECTIONS.map(([k]) => [k, f]));

describe("missingSections", () => {
  test("a section with a result isn't listed; one without gets its reason", () => {
    const features = {
      ...all({ status: "ok", reason: null, modelVersion: "1", result: {} }),
      phenology: none("not_applicable", "not a migrant (SoIB: resident)"),
      range_season: none(
        "not_applicable",
        "in India in winter only (3 rate-usable outings in May-Aug)",
      ),
    };
    expect(missingSections({ profile: profile(500), features })).toEqual([
      {
        title: "Arrival and departure",
        why: "It isn't a migrant, so it has no arrival or departure.",
      },
      {
        title: "Two homes: winter and summer",
        why: "It is in India in winter only, so there is no summer range to compare.",
      },
    ]);
  });

  test("hill and local movers aren't called non-migrants, and the reason is given once", () => {
    const reason = "not a migrant (SoIB: resident-and-altitudinal-migrant)";
    const ok: EbdFeatureResult = { status: "ok", reason: null, modelVersion: "1", result: {} };
    const got = missingSections({
      profile: profile(500),
      features: {
        ...all(ok),
        phenology: none("not_applicable", reason),
        arrival_shift: none("not_applicable", reason),
      },
    });
    expect(got).toHaveLength(1);
    expect(got[0]?.why).toContain("up and down the hills");
  });

  test("no records at all: one line", () => {
    const got = missingSections({
      profile: profile(0),
      features: all(none("too_few", "no eBird records since 2000")),
    });
    expect(got).toHaveLength(1);
    expect(got[0]?.why).toContain("Nobody has reported");
  });

  test("a sensitive bird is hidden, not unreported", () => {
    const got = missingSections({
      profile: profile(0),
      features: all(none("not_applicable", "sensitive species: its eBird records are withheld")),
    });
    expect(got).toHaveLength(1);
    expect(got[0]?.why).toContain("hides");
  });
});

describe("stampWords", () => {
  test("release and date in words", () => {
    expect(
      stampWords({ release: "ebird-ebd-relOct-2026", builtAt: "2026-12-16T09:15:18.203Z" }),
    ).toBe("October 2026 release, worked out on 16 Dec 2026");
  });
});
