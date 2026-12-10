import { describe, expect, test } from "bun:test";
import { type EbirdObs, fromEbird, type Hotspot, unpackRecent } from "@parava/shared";
import { buildPlaces, type PlacesInput } from "./export-places.ts";

const obs = (over: Partial<EbirdObs>): EbirdObs => ({
  speciesCode: "indpit1",
  comName: "",
  sciName: "",
  locId: "L1",
  locName: "Thattekad",
  obsDt: "2026-11-20 07:15",
  howMany: 1,
  lat: 10.1,
  lng: 76.7,
  obsValid: true,
  obsReviewed: false,
  locationPrivate: false,
  subId: "S1",
  ...over,
});

const hotspot = (id: string, district: string, nSpecies: number, lat = 10, lon = 76): Hotspot => ({
  id,
  name: id,
  lat,
  lon,
  district,
  nSpecies,
  nLists: 10,
});

function input(over: Partial<PlacesInput> = {}): PlacesInput {
  return {
    states: [
      { code: "IN-KL", name: "Kerala" },
      { code: "IN-GA", name: "Goa" },
    ],
    districts: [
      { code: "IN-KL-ER", name: "Ernakulam", state: "IN-KL" },
      { code: "IN-KL-ID", name: "Idukki", state: "IN-KL" },
      { code: "IN-GA-NG", name: "North Goa", state: "IN-GA" },
    ],
    hotspots: [
      hotspot("L1", "IN-KL-ER", 300, 10.1, 76.7),
      hotspot("L2", "IN-KL-ID", 450, 9.8, 77.1),
      hotspot("L3", "IN-KL-ER", 120, 10.0, 76.3),
    ],
    knownSpecies: new Set(["indpit1", "grehor1", "malpar1", "perfal"]),
    reportAs: new Map([
      ["perfal9", "perfal"],
      ["blkkit2", "blkkit9"], // parent not on our list
    ]),
    recent: {
      fetchedAt: "2026-11-22T06:00:00Z",
      back: 30,
      plain: [
        fromEbird(obs({}), "IN-KL-ER"),
        fromEbird(obs({ speciesCode: "grehor1", locId: "L2", subId: "S2" }), "IN-KL-ID"),
        fromEbird(obs({ speciesCode: "indpit1", locId: "L2", subId: "S3" }), "IN-KL-ID"),
        fromEbird(obs({ speciesCode: "gull sp.", subId: "S4" }), "IN-KL-ER"),
        fromEbird(obs({ speciesCode: "malpar1", locId: "L9", subId: "S5" }), "IN-GA-NG"),
        fromEbird(obs({ speciesCode: "perfal9", locId: "L9", subId: "S6" }), "IN-GA-NG"),
        fromEbird(obs({ speciesCode: "blkkit2", locId: "L9", subId: "S7" }), "IN-GA-NG"),
      ],
      notable: [
        fromEbird(obs({ subId: "S1", obsValid: false, subnational2Code: "IN-KL-ER" }), "", true),
      ],
    },
    ...over,
  };
}

describe("buildPlaces", () => {
  test("summarises each state, sorted by name, with a box around its hotspots", () => {
    const out = buildPlaces(input());
    expect(out.index.states.map((s) => s.code)).toEqual(["IN-GA", "IN-KL"]);
    const kl = out.index.states.find((s) => s.code === "IN-KL");
    expect(kl).toMatchObject({ nDistricts: 2, nHotspots: 3, nRecentSpecies: 2, nRecent: 3 });
    expect(kl?.bbox).toEqual([76.3, 9.8, 77.1, 10.1]);
    // Goa has no hotspots: its box falls back to its sightings
    expect(out.index.states.find((s) => s.code === "IN-GA")?.bbox).toEqual([
      76.7, 10.1, 76.7, 10.1,
    ]);
  });

  test("counts hotspots per district and ranks a state's hotspots by species", () => {
    const out = buildPlaces(input());
    expect(out.index.districts.find((d) => d.code === "IN-KL-ER")?.nHotspots).toBe(2);
    const kl = out.details.find((d) => d.state.code === "IN-KL");
    expect(kl?.topHotspots.map((h) => h.id)).toEqual(["L2", "L1", "L3"]);
    expect(out.hotspotFiles.find((f) => f.state === "IN-KL")?.hotspots[0]?.[0]).toBe("L2");
  });

  test("counts a subspecies group as its species; drops and reports other taxa", () => {
    const out = buildPlaces(input());
    expect(out.rolledUp).toBe(1);
    expect(out.unmatched).toEqual(
      new Map([
        ["gull sp.", 1],
        ["blkkit2", 1],
      ]),
    );
    expect(out.recentBySpecies.map((r) => r.code).sort()).toEqual([
      "grehor1",
      "indpit1",
      "malpar1",
      "perfal",
    ]);
  });

  test("merges the notable copy into the state file and the notable file", () => {
    const out = buildPlaces(input());
    const kl = out.recentByState.find((f) => f.region === "IN-KL");
    if (!kl || !out.notable) throw new Error("expected a Kerala file and a notable file");
    const s1 = unpackRecent(kl).find((s) => s.subId === "S1");
    expect(s1).toMatchObject({ notable: true, unconfirmed: true });
    expect(unpackRecent(out.notable).map((s) => s.subId)).toEqual(["S1"]);
    expect(out.details.find((d) => d.state.code === "IN-KL")?.notable).toHaveLength(1);
  });

  test("ranks most-reported species by the number of places", () => {
    const kl = buildPlaces(input()).details.find((d) => d.state.code === "IN-KL");
    expect(kl?.mostReported.map((m) => [m.code, m.nLocs])).toEqual([
      ["indpit1", 2],
      ["grehor1", 1],
    ]);
  });

  test("still exports places and hotspots before any sightings are fetched", () => {
    const out = buildPlaces(input({ recent: null }));
    expect(out.index.recentFetchedAt).toBeNull();
    expect(out.recentByState).toEqual([]);
    expect(out.notable).toBeNull();
    expect(out.hotspotFiles).toHaveLength(2);
    expect(out.index.states.every((s) => s.nRecent === 0)).toBe(true);
  });
});
