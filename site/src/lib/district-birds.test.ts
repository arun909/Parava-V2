import { describe, expect, test } from "bun:test";
import type { DmDistrictSpecies } from "@parava/shared";
import { ALL_BIRDS, districtBirds, filterBirds, poolDistricts } from "./district-birds";
import type { CardRow } from "./species-filter";

const card = (id: string, more: Partial<CardRow> = {}): CardRow => ({
  id,
  s: id,
  n: id,
  f: id,
  t: null,
  k: [],
  e: false,
  th: false,
  hp: false,
  img: null,
  ...more,
});
const inDistrict = (taxonId: string, local: DmDistrictSpecies["local"], jan: number | null) => ({
  taxonId,
  local,
  best: [],
  share: [jan, ...Array(11).fill(0.1)],
});
const birds = districtBirds(
  [
    inDistrict("a", "resident", 0.2),
    inDistrict("b", "visitor", 0.6),
    inDistrict("c", "visitor", 0),
    inDistrict("d", "resident", null),
    inDistrict("gone", "resident", 0.9),
  ],
  [card("d"), card("c", { th: true }), card("b"), card("a", { e: true })],
);
const ids = (f: Partial<typeof ALL_BIRDS>) =>
  filterBirds(birds, { ...ALL_BIRDS, ...f }).map((b) => b.id);

describe("a district's birds", () => {
  test("all of them by default, in the district's order; without a card, left out", () => {
    expect(ids({})).toEqual(["a", "b", "c", "d"]);
  });
  test("filters add up", () => {
    expect(ids({ local: "visitor" })).toEqual(["b", "c"]);
    expect(ids({ local: "visitor", threatened: true })).toEqual(["c"]);
    expect(ids({ endemic: true })).toEqual(["a"]);
  });
  test("a month keeps the birds reported in it, most often first", () => {
    expect(ids({ month: 1 })).toEqual(["b", "a"]);
  });
});

describe("districts pooled into a state", () => {
  const month = (nLists: number | null) =>
    Array.from({ length: 12 }, (_, i) => ({ month: i + 1, nLists: i ? null : nLists })) as never;
  const pooled = poolDistricts([
    {
      months: month(100),
      species: [inDistrict("a", "resident", 0.2), inDistrict("b", "visitor", 0.6)],
    },
    {
      months: month(300),
      species: [inDistrict("a", "visitor", 0.4), inDistrict("h", "visitor", null)],
    },
    { months: month(null), species: [inDistrict("b", "visitor", null)] },
  ]);
  const jan = (id: string) => pooled.species.find((s) => s.taxonId === id)?.share[0];
  test("shares are over all the outings, with unlisted districts counting as none", () => {
    expect(jan("a")).toBe(0.35);
    expect(jan("b")).toBe(0.15);
  });
  test("a district that can't tell is left out, and months without outings are unknown", () => {
    expect(jan("h")).toBe(0);
    expect(pooled.species[0]?.share[1]).toBeNull();
    expect(pooled.months.slice(0, 2).map((m) => m.nLists)).toEqual([400, null]);
  });
  test("resident where half or more of its districts say so; most often reported first", () => {
    expect(pooled.species.map((s) => `${s.taxonId} ${s.local}`)).toEqual([
      "a resident",
      "b visitor",
      "h visitor",
    ]);
  });
});
