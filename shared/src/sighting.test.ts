import { describe, expect, test } from "bun:test";
import {
  daysAgo,
  type EbirdObs,
  fromEbird,
  mergeSightings,
  packRecent,
  stateOf,
  unpackRecent,
} from "./sighting.ts";

const obs = (over: Partial<EbirdObs> = {}): EbirdObs => ({
  speciesCode: "indpit1",
  comName: "Indian Pitta",
  sciName: "Pitta brachyura",
  locId: "L1",
  locName: "Thattekad",
  obsDt: "2026-11-20 07:15",
  howMany: 2,
  lat: 10.1234567,
  lng: 76.7,
  obsValid: true,
  obsReviewed: false,
  locationPrivate: false,
  subId: "S1",
  ...over,
});

describe("fromEbird", () => {
  test("maps the API fields", () => {
    const s = fromEbird(obs(), "IN-KL-ER");
    expect(s).toEqual({
      code: "indpit1",
      subId: "S1",
      at: "2026-11-20 07:15",
      n: 2,
      locId: "L1",
      locName: "Thattekad",
      lat: 10.1234567,
      lon: 76.7,
      district: "IN-KL-ER",
      notable: false,
      unconfirmed: false,
    });
  });

  test("hides the name of a private location but keeps the point", () => {
    const s = fromEbird(obs({ locationPrivate: true, locName: "Someone's garden" }), "IN-KL-ER");
    expect(s.locName).toBeNull();
    expect(s.lat).toBeCloseTo(10.12);
  });

  test("reads an uncounted ('X') report as null", () => {
    const { howMany: _, ...noCount } = obs();
    expect(fromEbird(noCount as EbirdObs, "IN-KL-ER").n).toBeNull();
  });

  test("prefers the district in a full-detail record", () => {
    expect(fromEbird(obs({ subnational2Code: "IN-KL-ID" }), "IN-KL-ER").district).toBe("IN-KL-ID");
  });

  test("marks a notable report unconfirmed only when eBird hasn't accepted it", () => {
    expect(fromEbird(obs({ obsValid: false }), "X", true).unconfirmed).toBe(true);
    expect(fromEbird(obs({ obsValid: true }), "X", true).unconfirmed).toBe(false);
    expect(fromEbird(obs({ obsValid: false }), "X", false).unconfirmed).toBe(false);
  });
});

describe("mergeSightings", () => {
  test("keeps one sighting per checklist and species, the notable copy winning, newest first", () => {
    const a = fromEbird(obs({ subId: "S1", obsDt: "2026-11-01" }), "IN-KL-ER");
    const b = fromEbird(obs({ subId: "S2", obsDt: "2026-11-05" }), "IN-KL-ER");
    const aNotable = fromEbird(obs({ subId: "S1", obsDt: "2026-11-01" }), "IN-KL-ER", true);
    const merged = mergeSightings([a, b], [aNotable]);
    expect(merged.map((s) => [s.subId, s.notable])).toEqual([
      ["S2", false],
      ["S1", true],
    ]);
  });
});

describe("packRecent / unpackRecent", () => {
  test("round-trips, sharing one entry per location", () => {
    const list = [
      fromEbird(obs({ obsValid: false }), "IN-KL-ER", true),
      fromEbird(obs({ speciesCode: "grehor1", howMany: undefined }), "IN-KL-ER"),
      fromEbird(obs({ locId: "L2", locationPrivate: true, subId: "S9" }), "IN-KL-ID"),
    ];
    const file = packRecent("IN-KL", "2026-11-22T00:00:00Z", 30, list);
    expect(file.locs).toHaveLength(2);
    expect(file.locs[0]?.[2]).toBe(10.12346); // rounded to 5 decimals
    const back = unpackRecent(file);
    expect(back).toHaveLength(3);
    expect(back[0]).toMatchObject({ notable: true, unconfirmed: true, lat: 10.12346 });
    expect(back[1]).toMatchObject({ code: "grehor1", n: null, locId: "L1" });
    expect(back[2]).toMatchObject({ locName: null, district: "IN-KL-ID", subId: "S9" });
  });
});

test("stateOf", () => {
  expect(stateOf("IN-KL-ER")).toBe("IN-KL");
  expect(stateOf("IN-KL")).toBe("IN-KL");
});

test("daysAgo counts calendar days", () => {
  const now = new Date(2026, 10, 22, 9, 0);
  expect(daysAgo("2026-11-22 06:00", now)).toBe(0);
  expect(daysAgo("2026-11-21 23:59", now)).toBe(1);
  expect(daysAgo("2026-10-23", now)).toBe(30);
});
