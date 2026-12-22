import { describe, expect, test } from "bun:test";
import type { RecentFile } from "@parava/shared";
import { districtCentres, isMigrant, nearestState, rankMigrants, shortStatus } from "./near.ts";

const status: Record<string, string> = {
  blrwar1: "winter-migrant",
  barswa: "within-india-migrant-and-winter-migrant",
  houcro1: "resident",
  gone: "winter-migrant-extirpated",
};

const file: RecentFile = {
  region: "IN-KL",
  fetchedAt: "2026-11-22T08:55:39.454Z",
  back: 30,
  locs: [
    ["L1", "Kole", 10.5, 76.1, "IN-KL-TS"],
    ["L2", null, 9.9, 76.3, "IN-KL-ER"],
    ["L3", "Veli", 8.5, 76.9, "IN-KL-TV"],
  ],
  rows: [
    ["blrwar1", 0, "2026-11-21 07:00", 2, "S1", 0],
    ["blrwar1", 1, "2026-11-20", null, "S2", 0],
    ["barswa", 0, "2026-11-22 08:00", 40, "S3", 0],
    ["barswa", 2, "2026-11-10 08:00", 400, "S4", 0], // outside the 7 days
    ["houcro1", 0, "2026-11-22 08:00", 9, "S3", 0], // resident
    ["gone", 0, "2026-11-22 08:00", 1, "S3", 0], // extirpated
  ],
};
const now = new Date(2026, 10, 22, 14, 0);

describe("isMigrant and shortStatus", () => {
  test("migrants and plain words", () => {
    expect(isMigrant("resident-and-winter-migrant")).toBe(true);
    expect(isMigrant("resident")).toBe(false);
    expect(isMigrant("winter-migrant-extirpated")).toBe(false);
    expect(isMigrant(null)).toBe(false);
    expect(shortStatus("winter-migrant-and-localized-summer-migrant")).toBe("Winter visitor");
    expect(shortStatus("within-india-migrant-and-winter-migrant")).toBe("Migrant within India");
    expect(shortStatus("resident-and-winter-migrant")).toBe("Resident, more in winter");
  });
});

describe("rankMigrants", () => {
  test("counts districts in the window, migrants only, most widespread first", () => {
    const r = rankMigrants(file, (c) => status[c], now);
    expect(r).toEqual([
      { code: "blrwar1", districts: 2, maxCount: 2 },
      { code: "barswa", districts: 1, maxCount: 40 },
    ]);
  });
  test("a longer window takes in older reports", () => {
    const r = rankMigrants(file, (c) => status[c], now, 30);
    expect(r[0]).toEqual({ code: "barswa", districts: 2, maxCount: 400 });
  });
});

describe("nearestState", () => {
  const pts = districtCentres([
    { district: "IN-KL-TV", lat: 8.4, lon: 76.9 },
    { district: "IN-KL-TV", lat: 8.6, lon: 77.1 },
    { district: "IN-TN-KK", lat: 8.2, lon: 77.4 },
  ]);
  test("averages hotspots into district centres", () => {
    expect(pts).toContainEqual(["IN-KL-TV", 8.5, 77]);
  });
  test("picks the state of the closest district", () => {
    expect(nearestState(pts, 8.52, 76.95)).toBe("IN-KL");
    expect(nearestState(pts, 8.18, 77.43)).toBe("IN-TN");
    expect(nearestState([], 8, 77)).toBeNull();
  });
});
