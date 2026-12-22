import { expect, test } from "bun:test";
import { type BirdPlaces, bestStates, districtsFor, findPlaces, noPrediction } from "./places";

const state = (code: string, occurrence: "regular" | "irregular") => ({
  code,
  occurrence,
  share: 0.1,
  years: 9,
  of: 10,
  last: 2025,
});
const places: BirdPlaces = {
  states: [state("IN-KL", "regular"), state("IN-TN", "irregular")],
  districts: [
    ["IN-TN-CH", "Chennai", [1], 0.5, 0],
    ["IN-KL-ER", "Ernakulam", [2], 0.4, 0],
  ],
};

test("districts: all, or a state's", () => {
  const codes = (state: string) => districtsFor(places, state).map((d) => d[0]);
  expect(codes("")).toEqual(["IN-TN-CH", "IN-KL-ER"]);
  expect(codes("IN-TN")).toEqual(["IN-TN-CH"]);
});

test("search: any part of the name, those starting with it first", () => {
  const all = ["West Delhi", "Delhi", "Kerala"].map((name) => ({ name }));
  expect(findPlaces(all, " del").map((p) => p.name)).toEqual(["Delhi", "West Delhi"]);
  expect(findPlaces(all, "xyz")).toEqual([]);
});

test("best states: regular and irregular ones, or whatever there is", () => {
  const rare = { ...state("IN-KA", "regular"), occurrence: "vagrant" as const };
  expect(bestStates([...places.states, rare]).map((s) => s.code)).toEqual(["IN-KL", "IN-TN"]);
  expect(bestStates([rare])).toEqual([rare]);
});

test("no prediction: each reason in its own words", () => {
  const p = { kind: "district", hidden: false, thin: false, seenNear: false, years: null } as const;
  expect(noPrediction(p).title).toBe("No sighting history here");
  expect(noPrediction({ ...p, years: [2016, 2025] }).note).toContain("from 2016 to 2025");
  expect(noPrediction({ ...p, seenNear: true }).title).toContain("Not enough data");
  expect(noPrediction({ ...p, thin: true }).note).toContain("Too few bird trips");
  expect(noPrediction({ ...p, seenNear: null }).note).toBe("Not regularly seen in this district.");
  expect(noPrediction({ ...p, kind: "state" }).note).toContain("since 2000");
  expect(noPrediction({ ...p, hidden: true }).note).toContain("eBird hides");
});
