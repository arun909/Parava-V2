import { expect, test } from "bun:test";
import {
  chooseRecordings,
  licenceName,
  parseLength,
  placeOf,
  soundType,
  unusable,
  type XcRecording,
} from "./audio-select.ts";

const rec = (o: Partial<XcRecording>): XcRecording => ({
  id: "1",
  gen: "Arborophila",
  sp: "torqueola",
  rec: "A. Recordist",
  cnt: "India",
  loc: "Sikkim",
  type: "call",
  q: "A",
  length: "0:30",
  file: "https://xeno-canto.org/1/download",
  lic: "//creativecommons.org/licenses/by-nc-sa/4.0/",
  date: "2020-04-01",
  also: [],
  ...o,
});

test("parses lengths", () => {
  expect(parseLength("0:30")).toBe(30);
  expect(parseLength("1:02:03")).toBe(3723);
  expect(parseLength("")).toBeNull();
  expect(parseLength("x")).toBeNull();
});

test("names licences", () => {
  expect(licenceName("//creativecommons.org/licenses/by-nc-sa/4.0/")).toBe("CC BY-NC-SA 4.0");
  expect(licenceName("//creativecommons.org/licenses/by-nc-nd/2.5/")).toBe("CC BY-NC-ND 2.5");
  expect(licenceName("//creativecommons.org/publicdomain/zero/1.0/")).toBe("CC0 1.0");
  expect(licenceName("all rights reserved")).toBeNull();
});

test("classifies sound types", () => {
  expect(soundType("song")).toBe("song");
  expect(soundType("call, song")).toBe("song");
  expect(soundType("alarm call")).toBe("call");
  expect(soundType("flight call")).toBe("call");
  expect(soundType("drumming")).toBe("other");
});

test("rejects unusable recordings", () => {
  expect(unusable(rec({ sp: "rufogularis" }), "Arborophila", "torqueola")).toBe("another species");
  expect(unusable(rec({ file: "" }), "Arborophila", "torqueola")).toMatch(/restricted/);
  expect(unusable(rec({ q: "E" }), "Arborophila", "torqueola")).toMatch(/quality/);
  expect(unusable(rec({}), "arborophila", "Torqueola")).toBeNull();
});

test("prefers India, then quality, and picks a song and a call", () => {
  const picks = chooseRecordings(
    [
      rec({ id: "1", type: "call", cnt: "Nepal", q: "A" }),
      rec({ id: "2", type: "call", cnt: "India", q: "B" }),
      rec({ id: "3", type: "song", cnt: "India", q: "C" }),
      rec({ id: "4", type: "song", cnt: "India", q: "A", also: ["Garrulax albogularis"] }),
      rec({ id: "5", type: "song", cnt: "India", q: "A" }),
    ],
    "Arborophila",
    "torqueola",
  );
  expect(picks.map((p) => [p.externalId, p.soundType])).toEqual([
    ["5", "song"],
    ["2", "call"],
  ]);
  expect(picks[0]?.place).toBe("Sikkim, India");
  expect(picks[0]?.licence).toBe("CC BY-NC-SA 4.0");
});

test("falls back to any usable recording when there is no song or call", () => {
  const picks = chooseRecordings([rec({ type: "drumming" })], "Arborophila", "torqueola");
  expect(picks.map((p) => p.soundType)).toEqual(["other"]);
  expect(chooseRecordings([rec({ q: "E" })], "Arborophila", "torqueola")).toEqual([]);
});

test("names the country once", () => {
  expect(placeOf("Kaziranga,  Assam", "India")).toBe("Kaziranga, Assam, India");
  expect(placeOf("Kaziranga, Assam, India", "India")).toBe("Kaziranga, Assam, India");
  expect(placeOf("", "Nepal")).toBe("Nepal");
  expect(placeOf(undefined, undefined)).toBeNull();
});
