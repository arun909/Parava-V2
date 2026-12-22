import { describe, expect, test } from "bun:test";
import {
  type ArrivingBird,
  arrivingNear,
  chanceOf,
  nearestDistrict,
  statesNear,
} from "./arriving.ts";

const bird = (code: string, over: Partial<ArrivingBird>): ArrivingBird => ({
  code,
  name: code,
  kind: "winter",
  photo: null,
  credit: null,
  share: Array(12).fill(0.02),
  season: null,
  seen: null,
  ...over,
});
const codes = (rows: { bird: ArrivingBird }[]) => rows.map((r) => r.bird.code);

describe("arrivingNear", () => {
  test("arrivals from a week ago to four ahead, across the year end, soonest first", () => {
    const birds = [
      bird("ahead4", { season: [0, 3, 12] }),
      bird("ahead5", { season: [0, 4, 12] }),
      bird("ago1", { season: [1, 46, 8] }),
      bird("ago2", { season: [0, 45, 8] }),
    ];
    const { soon, expected } = arrivingNear(birds, 47);
    expect(codes(soon)).toEqual(["ago1", "ahead4"]);
    expect(soon.map((r) => r.rough)).toEqual([true, false]);
    // The others are still expected this month, by their share
    expect(codes(expected)).toEqual(["ahead5", "ago2"]);
  });

  test("a second season's arrival counts", () => {
    const { soon } = arrivingNear([bird("x", { season: [0, 12, 16, 36, 40] })], 35);
    expect(soon[0]?.arriveWeek).toBe(36);
  });

  test("an arrival is judged by its own month and the next, and left out with no reports", () => {
    const share = Array(12).fill(0);
    const { soon, expected } = arrivingNear(
      [
        bird("jan", { season: [0, 48, 8], share: share.with(0, 0.06) }),
        bird("never", { season: [0, 48, 8], share: share.with(6, 0.5) }),
      ],
      47,
    );
    expect(codes(soon)).toEqual(["jan"]);
    expect(soon[0]?.chance).toBe("very-likely");
    expect(expected).toEqual([]);
  });

  test("expected: 1% or more this month, highest first; uncounted months say nothing", () => {
    const share = Array(12).fill(0.5);
    const { expected } = arrivingNear(
      [
        bird("low", { share: share.with(11, 0.009) }),
        bird("mid", { share: share.with(11, 0.01) }),
        bird("top", { share: share.with(11, 0.3) }),
        bird("null", { share: share.with(11, null) }),
      ],
      47,
    );
    expect(codes(expected)).toEqual(["top", "mid"]);
  });

  test("chance bands", () => {
    expect([0.05, 0.049, 0.01, 0.009].map(chanceOf)).toEqual([
      "very-likely",
      "likely",
      "likely",
      "possible",
    ]);
  });
});

describe("finding the district", () => {
  const hotspots = [
    { district: "IN-KL-TV", lat: 8.5, lon: 76.95 },
    { district: "IN-TN-KK", lat: 8.2, lon: 77.4 },
  ];
  test("the closest hotspot's district", () => {
    expect(nearestDistrict(hotspots, 8.52, 76.94)).toBe("IN-KL-TV");
    expect(nearestDistrict(hotspots, 8.25, 77.3)).toBe("IN-TN-KK");
  });
  test("nothing when every hotspot is far", () => {
    expect(nearestDistrict(hotspots, 51.5, -0.1)).toBeNull();
    expect(nearestDistrict([], 8.5, 76.9)).toBeNull();
  });
  test("looks in each state with a close district", () => {
    const points: [string, number, number][] = [
      ["IN-KL-TV", 8.6, 77],
      ["IN-TN-KK", 8.3, 77.3],
      ["IN-KL-KL", 8.9, 76.7],
      ["IN-DL-CE", 28.6, 77.2],
    ];
    expect(statesNear(points, 8.4, 77.1, 3).sort()).toEqual(["IN-KL", "IN-TN"]);
  });
});
